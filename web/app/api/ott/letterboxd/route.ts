import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import {
  distributedGetJson,
  distributedPutJson,
  enforceDistributedRateLimit,
} from "@/lib/server/distributedStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LETTERBOXD_USER_RE = /^[a-zA-Z0-9_]{1,32}$/;
const MAX_RSS_BYTES = 512 * 1024;
const RSS_CACHE_TTL_MS = 10 * 60 * 1000;

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body || typeof res.body.getReader !== "function") {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        await reader.cancel();
        break;
      }
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder("utf-8").decode(merged);
}

interface LetterboxdEntry {
  title: string;
  year: number | null;
  stars: number | null;
  watchedAt: number | null;
  signal: "watched" | "liked" | "disliked";
  sourceFormat: "letterboxd_csv";
  provider: "letterboxd";
  tmdbId: number | null;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function extractTag(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const m = re.exec(block);
  if (!m) return "";
  return decodeXmlEntities(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim());
}

export function parseLetterboxdRssXml(xml: string): LetterboxdEntry[] {
  const out: LetterboxdEntry[] = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(xml)) !== null) {
    const block = match[1];
    const filmTitle = extractTag(block, "letterboxd:filmTitle");
    if (!filmTitle) continue;
    const yearStr = extractTag(block, "letterboxd:filmYear");
    const yearNum = Number(yearStr);
    const ratingStr = extractTag(block, "letterboxd:memberRating");
    const ratingNum = Number(ratingStr);
    const stars =
      Number.isFinite(ratingNum) && ratingNum > 0
        ? Math.max(1, Math.min(5, Math.round(ratingNum)))
        : null;
    const likedStr = extractTag(block, "letterboxd:memberLike").toLowerCase();
    const watchedDate = extractTag(block, "letterboxd:watchedDate") || extractTag(block, "pubDate");
    const watchedMs = watchedDate ? Date.parse(watchedDate) : NaN;
    const tmdbStr = extractTag(block, "tmdb:movieId");
    const tmdbNum = Number(tmdbStr);

    let signal: "watched" | "liked" | "disliked" = "watched";
    if (likedStr === "yes" || (stars !== null && stars >= 4)) {
      signal = "liked";
    } else if (stars !== null && stars <= 2) {
      signal = "disliked";
    }

    out.push({
      title: filmTitle,
      year: Number.isInteger(yearNum) && yearNum >= 1900 && yearNum <= 2100 ? yearNum : null,
      stars,
      watchedAt: Number.isFinite(watchedMs) && watchedMs > 0 ? watchedMs : null,
      signal,
      sourceFormat: "letterboxd_csv",
      provider: "letterboxd",
      tmdbId: Number.isInteger(tmdbNum) && tmdbNum > 0 ? tmdbNum : null,
    });
    if (out.length >= 200) break;
  }
  return out;
}

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

export async function GET(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = await enforceDistributedRateLimit(request.headers, "letterboxd_rss", 20, 60_000);
  const rlOpts = { rateLimit: { limit: rate.limit, remaining: rate.remaining } };
  if (!rate.allowed) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Rate limit reached. Please retry shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
      ),
      rlOpts
    );
  }

  const url = new URL(request.url);
  const username = (url.searchParams.get("username") || "").trim().replace(/^@+/, "");
  if (!LETTERBOXD_USER_RE.test(username)) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Enter a valid Letterboxd username (letters, numbers, underscores)." },
        { status: 400 }
      ),
      rlOpts
    );
  }

  const cacheKey = `letterboxd_rss_v1:${username.toLowerCase()}`;
  const cachedEntries = await distributedGetJson<LetterboxdEntry[]>(cacheKey);
  if (cachedEntries) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { ok: true, username, entries: cachedEntries, cached: true },
        { status: 200, headers: { "X-Cache": "HIT" } }
      ),
      rlOpts
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const rssRes = await fetch(`https://letterboxd.com/${encodeURIComponent(username)}/rss/`, {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      headers: {
        "User-Agent": "CineQ-TasteSync/1.0",
        Accept: "application/rss+xml, application/xml, text/xml;q=0.9",
      },
      signal: controller.signal,
    });
    if (rssRes.status === 404) {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: `Letterboxd user "${username}" not found.` }, { status: 404 }),
        rlOpts
      );
    }
    if (!rssRes.ok) {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "Could not fetch Letterboxd diary feed." }, { status: 502 }),
        rlOpts
      );
    }
    const contentType = (rssRes.headers.get("content-type") || "").toLowerCase();
    if (contentType && !/(xml|rss|text\/plain)/i.test(contentType)) {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "Unexpected response format from Letterboxd." }, { status: 502 }),
        rlOpts
      );
    }
    const xml = await readBoundedText(rssRes, MAX_RSS_BYTES);
    const entries = parseLetterboxdRssXml(xml);
    void distributedPutJson(cacheKey, entries, RSS_CACHE_TTL_MS);
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { ok: true, username, entries, cached: false },
        { status: 200, headers: { "X-Cache": "MISS" } }
      ),
      rlOpts
    );
  } catch {
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: "Letterboxd sync timed out or failed." }, { status: 504 }),
      rlOpts
    );
  } finally {
    clearTimeout(timeout);
  }
}
