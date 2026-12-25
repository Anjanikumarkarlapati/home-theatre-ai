/**
 * Server-side multi-signal resolver for shared social links (Instagram, X/Twitter, YouTube)
 * and user-uploaded screenshots.
 *
 * Security & Privacy Guarantees:
 * - Strict HTTPS host allowlists for both target pages and CDN thumbnails (zero arbitrary SSRF).
 * - Manual redirect validation (every redirect hop re-checked against the allowlist).
 * - Zero user cookies (`credentials: "omit"`), zero Agent Reach CLI, no scraping with credentials.
 * - Strict timeouts and byte caps (300 KB HTML/JSON, 4 MB images).
 * - Shortcode cache stores ONLY resolved metadata (title/text/vision JSON/source) — NEVER image bytes or CDN URLs.
 * - Graceful degradation when `GEMINI_API_KEY` is absent (returns `tier: "pending"` + clear reason, never HTTP 500).
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  ALLOWED_SHARE_HOSTS,
  classifySourcePlatform,
  type SharePlatform,
  type VisionMovieExtraction,
} from "../shareMatcher";
import {
  GEMINI_TEXT_MODEL,
  hasAnyGeminiKey,
  withGeminiKeyFailover,
} from "./geminiServer";
import { createRateLimiter } from "./rateLimit";

export const MAX_HTML_BYTES = 300 * 1024; // 300 KB
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB
export const FETCH_TIMEOUT_MS = 4500;
export const MAX_REDIRECTS = 3;

export const ALLOWED_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const ALLOWED_THUMBNAIL_EXACT_HOSTS = new Set([
  "i.ytimg.com",
  "img.youtube.com",
  "i9.ytimg.com",
  "i1.ytimg.com",
  "i2.ytimg.com",
  "i3.ytimg.com",
  "i4.ytimg.com",
  "pbs.twimg.com",
  "instagram.com",
  "www.instagram.com",
]);

const ALLOWED_THUMBNAIL_SUFFIXES = [
  ".cdninstagram.com",
  ".fbcdn.net",
  ".threads.net",
  ".twimg.com",
  ".ytimg.com",
  ".tiktokcdn.com",
  ".tiktokcdn-us.com",
];

const ALLOWED_OEMBED_HOSTS = new Set([
  "www.youtube.com",
  "publish.twitter.com",
  "www.tiktok.com",
  "graph.threads.net",
  "graph.facebook.com",
]);

const IP_LITERAL_RE = /^(\d{1,3}\.){3}\d{1,3}$|^\[?[0-9a-f:]+\]?$/i;

const GENERIC_PAGE_TITLES = new Set([
  "instagram",
  "login • instagram",
  "login • instagram.",
  "page not found • instagram",
  "x",
  "twitter",
  "youtube",
  "- youtube",
  "home / x",
]);

export interface ParsedOpenGraph {
  title: string;
  description: string;
  image: string;
  url: string;
  type: string;
  siteName: string;
  pageTitle: string;
}

export interface PlatformOEmbedResult {
  platform: SharePlatform;
  title: string;
  authorName: string;
  text: string;
}

export interface TmdbMovieSuggestion {
  tmdbId: number;
  title: string;
  year: string;
  originalLanguage: string;
}

export interface VisionCallResult {
  ok: boolean;
  missingGeminiKey?: boolean;
  vision?: VisionMovieExtraction;
  reason?: string;
}

export type SharedLinkResolutionMode = "text_signals" | "vision" | "pending";

export interface ResolveSharedLinkResponse {
  ok: boolean;
  mode: SharedLinkResolutionMode;
  tier?: "pending";
  source:
    | "og_and_oembed"
    | "oembed"
    | "og_tags"
    | "gemini_vision_thumbnail"
    | "gemini_vision_screenshot"
    | "og_image_no_key"
    | "screenshot_no_key"
    | "no_public_signals"
    | "cache";
  cached?: boolean;
  missingGeminiKey?: boolean;
  extractedText?: string;
  og?: {
    title: string;
    description: string;
    url: string;
    type: string;
    siteName: string;
    hasImage: boolean;
  };
  oembed?: PlatformOEmbedResult | null;
  vision?: VisionMovieExtraction | null;
  tmdbSuggestions?: TmdbMovieSuggestion[];
  reason?: string;
}

// ---------------------------------------------------------------------------
// Strict URL & SSRF Allowlists
// ---------------------------------------------------------------------------

function parseSafeHttpsUrl(rawUrl: string): URL | null {
  if (!rawUrl || typeof rawUrl !== "string" || rawUrl.length > 2048) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== "443") return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
      return null;
    }
    if (IP_LITERAL_RE.test(host)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isAllowedShareTargetUrl(rawUrl: string): boolean {
  const parsed = parseSafeHttpsUrl(rawUrl);
  if (!parsed) return false;
  return ALLOWED_SHARE_HOSTS.has(parsed.hostname.toLowerCase());
}

export function isAllowedThumbnailUrl(rawUrl: string): boolean {
  const parsed = parseSafeHttpsUrl(rawUrl);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  if (ALLOWED_THUMBNAIL_EXACT_HOSTS.has(host)) return true;
  return ALLOWED_THUMBNAIL_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}

export function isAllowedOEmbedUrl(rawUrl: string): boolean {
  const parsed = parseSafeHttpsUrl(rawUrl);
  if (!parsed) return false;
  return ALLOWED_OEMBED_HOSTS.has(parsed.hostname.toLowerCase());
}

export type DnsLookupLike = (
  hostname: string,
  options: { all: true; verbatim?: boolean }
) => Promise<Array<{ address: string; family: number }>>;

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8 (this-host)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function expandIpv6ToHextets(ip: string): number[] | null {
  const cleaned = ip.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0] || "";
  if (!cleaned) return null;

  // Normalize trailing dotted IPv4 inside IPv6 (e.g. ::ffff:127.0.0.1)
  let ipv6Part = cleaned;
  const lastColon = cleaned.lastIndexOf(":");
  if (lastColon !== -1 && cleaned.includes(".")) {
    const tail = cleaned.slice(lastColon + 1);
    if (isIP(tail) !== 4) return null;
    const octets = tail.split(".").map((n) => Number.parseInt(n, 10));
    const h1 = ((octets[0] << 8) | octets[1]).toString(16);
    const h2 = ((octets[2] << 8) | octets[3]).toString(16);
    ipv6Part = `${cleaned.slice(0, lastColon + 1)}${h1}:${h2}`;
  }

  const halves = ipv6Part.split("::");
  if (halves.length > 2) return null;

  const parseGroups = (seg: string): number[] | null => {
    if (!seg) return [];
    const groups = seg.split(":");
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };

  const left = parseGroups(halves[0]);
  if (!left) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseGroups(halves[1] || "");
  if (!right) return null;
  const fillCount = 8 - left.length - right.length;
  if (fillCount < 1) return null;
  return [...left, ...new Array<number>(fillCount).fill(0), ...right];
}

/**
 * Returns true if the IP address is loopback, private, link-local, metadata,
 * multicast, unspecified, reserved, IPv4-mapped private IPv6, or unparseable (fail-closed).
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = String(rawIp || "").trim().replace(/^\[|\]$/g, "").split("%")[0] || "";
  const version = isIP(ip);
  if (version === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (version === 6) {
    const hextets = expandIpv6ToHextets(ip);
    if (!hextets) return true;

    const allZeroPrefix = hextets.slice(0, 5).every((h) => h === 0);
    // Unspecified (::) or Loopback (::1)
    if (allZeroPrefix && hextets[5] === 0 && hextets[6] === 0 && (hextets[7] === 0 || hextets[7] === 1)) {
      return true;
    }
    // IPv4-mapped IPv6 (::ffff:0:0/96)
    if (allZeroPrefix && hextets[5] === 0xffff) {
      const a = (hextets[6] >> 8) & 0xff;
      const b = hextets[6] & 0xff;
      const c = (hextets[7] >> 8) & 0xff;
      const d = hextets[7] & 0xff;
      return isPrivateOrReservedIpv4(`${a}.${b}.${c}.${d}`);
    }
    // IPv4-compatible IPv6 (::0:0/96)
    if (allZeroPrefix && hextets[5] === 0) {
      return true;
    }
    // NAT64 well-known prefix (64:ff9b::/96)
    if (
      hextets[0] === 0x0064 &&
      hextets[1] === 0xff9b &&
      hextets.slice(2, 6).every((h) => h === 0)
    ) {
      return true;
    }
    // 6to4 (2002::/16)
    if (hextets[0] === 0x2002) {
      return true;
    }
    // Unique local addresses (fc00::/7)
    if ((hextets[0] & 0xfe00) === 0xfc00) {
      return true;
    }
    // Link-local unicast (fe80::/10)
    if ((hextets[0] & 0xffc0) === 0xfe80) {
      return true;
    }
    // Multicast (ff00::/8)
    if ((hextets[0] & 0xff00) === 0xff00) {
      return true;
    }
    return false;
  }
  return true;
}

/**
 * Resolves `hostname` via `dns.promises.lookup({ all: true })` and rejects
 * any private, loopback, link-local, metadata, or reserved IP before outbound fetch.
 */
export async function assertPublicDns(
  hostname: string,
  lookupImpl?: DnsLookupLike
): Promise<void> {
  const cleanHost = hostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (!cleanHost) {
    throw new Error("Blocked empty outbound hostname.");
  }
  if (isIP(cleanHost) !== 0) {
    if (isPrivateOrReservedIp(cleanHost)) {
      throw new Error("Blocked private or reserved IP address.");
    }
    return;
  }
  const resolver = lookupImpl ?? (dnsLookup as unknown as DnsLookupLike);
  const records = await resolver(cleanHost, { all: true, verbatim: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("Could not resolve hostname to a public IP address.");
  }
  for (const record of records) {
    if (!record?.address || isPrivateOrReservedIp(record.address)) {
      throw new Error("Blocked outbound fetch resolving to a private or reserved IP address.");
    }
  }
}

// ---------------------------------------------------------------------------
// Shortcode Cache (Metadata Only — NEVER Stores Images) & Rate Limiter
// ---------------------------------------------------------------------------

export function extractShareShortcode(rawUrl: string): string | null {
  const parsed = parseSafeHttpsUrl(rawUrl);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  if (host.includes("instagram.com")) {
    const m = path.match(/\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]{5,32})/i);
    return m ? `ig:${m[1]}` : null;
  }
  if (host === "youtu.be") {
    const m = path.match(/^\/([A-Za-z0-9_-]{8,16})/);
    return m ? `yt:${m[1]}` : null;
  }
  if (host.includes("youtube.com")) {
    const v = parsed.searchParams.get("v");
    if (v && /^[A-Za-z0-9_-]{8,16}$/.test(v)) return `yt:${v}`;
    const m = path.match(/\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{8,16})/i);
    return m ? `yt:${m[1]}` : null;
  }
  if (host.includes("x.com") || host.includes("twitter.com")) {
    const m = path.match(/\/status\/(\d{6,25})/i);
    return m ? `x:${m[1]}` : null;
  }
  if (host.includes("threads.net") || host.includes("threads.com")) {
    const m = path.match(/\/post\/([A-Za-z0-9_-]{5,32})/i);
    return m ? `threads:${m[1]}` : null;
  }
  if (host.includes("tiktok.com")) {
    const m = path.match(/\/video\/(\d{6,25})/i) || path.match(/^\/([A-Za-z0-9_-]{5,24})\/?$/);
    return m ? `tt:${m[1]}` : null;
  }
  if (host.includes("facebook.com") || host === "fb.watch") {
    const m = path.match(/\/(?:posts|videos|reel|watch)\/?([A-Za-z0-9_.-]{5,32})/i) || path.match(/^\/([A-Za-z0-9_-]{5,24})\/?$/);
    return m ? `fb:${m[1]}` : null;
  }
  return null;
}

interface ShortcodeCacheEntry {
  response: ResolveSharedLinkResponse;
  expiresAt: number;
}

const MAX_CACHE_ENTRIES = 300;
const CACHE_TTL_MS = 30 * 60 * 1000;
const shortcodeCache = new Map<string, ShortcodeCacheEntry>();

export function getCachedShortcodeResolution(shortcode: string): ResolveSharedLinkResponse | null {
  const hit = shortcodeCache.get(shortcode);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    shortcodeCache.delete(shortcode);
    return null;
  }
  return { ...hit.response, cached: true };
}

export function setCachedShortcodeResolution(
  shortcode: string,
  response: ResolveSharedLinkResponse
): void {
  // Never cache transient key-missing failures or empty failures for long
  if (response.missingGeminiKey || response.mode === "pending") return;

  if (shortcodeCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = shortcodeCache.keys().next().value;
    if (oldestKey) shortcodeCache.delete(oldestKey);
  }
  // Explicitly strip any image fields (already absent by type, reinforced defensively)
  const sanitized: ResolveSharedLinkResponse = {
    ok: response.ok,
    mode: response.mode,
    source: response.source,
    extractedText: response.extractedText,
    og: response.og
      ? {
          title: response.og.title,
          description: response.og.description,
          url: response.og.url,
          type: response.og.type,
          siteName: response.og.siteName,
          hasImage: response.og.hasImage,
        }
      : undefined,
    oembed: response.oembed ?? null,
    vision: response.vision ?? null,
    tmdbSuggestions: response.tmdbSuggestions,
    reason: response.reason,
  };
  shortcodeCache.set(shortcode, {
    response: sanitized,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
}

export function clearShortcodeCache(): void {
  shortcodeCache.clear();
}

const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 25;
const MAX_TRACKED_IPS = 500;
const sharedLinkRateLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_WINDOW_MS,
  maxRequests: RATE_LIMIT_MAX_REQUESTS,
  maxTrackedIps: MAX_TRACKED_IPS,
});

export function checkSharedLinkRateLimit(clientKey: string): { allowed: boolean; retryAfterSec: number } {
  return sharedLinkRateLimiter.check(clientKey);
}

export function clearRateLimitBuckets(): void {
  sharedLinkRateLimiter.clear();
}

// ---------------------------------------------------------------------------
// Safe Redirect-Validating Fetch with Byte & Timeout Caps (Zero Cookies)
// ---------------------------------------------------------------------------

export type FetchLike = typeof fetch;

async function readResponseWithCap(res: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLenHeader = res.headers.get("content-length");
  if (contentLenHeader) {
    const declared = Number(contentLenHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Upstream response exceeded max allowed bytes (${maxBytes}).`);
    }
  }

  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(`Upstream response exceeded max allowed bytes (${maxBytes}).`);
    }
    return new Uint8Array(ab);
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Upstream response exceeded max allowed bytes (${maxBytes}).`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export async function fetchWithSafeRedirects(
  initialUrl: string,
  allowlistFn: (url: string) => boolean,
  options?: {
    accept?: string;
    headers?: Record<string, string>;
    maxBytes?: number;
    timeoutMs?: number;
    fetchImpl?: FetchLike;
    dnsLookupImpl?: DnsLookupLike;
  }
): Promise<{ bytes: Uint8Array; contentType: string; finalUrl: string; status: number } | null> {
  if (!allowlistFn(initialUrl)) {
    throw new Error("Blocked non-allowlisted outbound URL.");
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const shouldCheckDns = Boolean(options?.dnsLookupImpl) || !options?.fetchImpl;
  const maxBytes = options?.maxBytes ?? MAX_HTML_BYTES;
  const timeoutMs = options?.timeoutMs ?? FETCH_TIMEOUT_MS;

  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (shouldCheckDns) {
      const targetHost = new URL(currentUrl).hostname;
      await assertPublicDns(targetHost, options?.dnsLookupImpl);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(currentUrl, {
        method: "GET",
        redirect: "manual",
        credentials: "omit",
        signal: controller.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (compatible; HomeTheatreAI/1.0; +https://hometheatre.local) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          Accept: options?.accept || "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5",
          "Accept-Language": "en-US,en;q=0.9",
          ...(options?.headers || {}),
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location || hop === MAX_REDIRECTS) return null;
        const resolvedNext = new URL(location, currentUrl).toString();
        if (!allowlistFn(resolvedNext)) {
          throw new Error("Blocked redirect to non-allowlisted host.");
        }
        currentUrl = resolvedNext;
        continue;
      }

      if (!res.ok) return null;

      const bytes = await readResponseWithCap(res, maxBytes);
      return {
        bytes,
        contentType: (res.headers.get("content-type") || "").toLowerCase(),
        finalUrl: currentUrl,
        status: res.status,
      };
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// OpenGraph & oEmbed Parsing
// ---------------------------------------------------------------------------

export function decodeHtmlEntities(input: string): string {
  if (!input) return "";
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function cleanMetaValue(raw: string): string {
  return decodeHtmlEntities(raw).replace(/\s+/g, " ").trim();
}

function isGenericBoilerplateTitle(title: string): boolean {
  const norm = title.trim().toLowerCase();
  if (!norm) return true;
  if (GENERIC_PAGE_TITLES.has(norm)) return true;
  if (/^instagram\s*(photo|video|reel)?$/i.test(norm)) return true;
  if (/^(watch|see)\s+this\s+instagram\s+(photo|video|reel)/i.test(norm)) return true;
  return false;
}

export function parseOpenGraphTags(html: string): ParsedOpenGraph {
  const result: ParsedOpenGraph = {
    title: "",
    description: "",
    image: "",
    url: "",
    type: "",
    siteName: "",
    pageTitle: "",
  };

  if (!html || typeof html !== "string") return result;

  // Match all <meta ...> tags safely (bounded scan)
  const metaTagRe = /<meta\b[^>]{1,2000}>/gi;
  const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

  const map = new Map<string, string>();
  let match: RegExpExecArray | null;
  let count = 0;
  while ((match = metaTagRe.exec(html)) !== null && count < 250) {
    count += 1;
    const tag = match[0];
    let key = "";
    let content = "";
    attrRe.lastIndex = 0;
    let attr: RegExpExecArray | null;
    while ((attr = attrRe.exec(tag)) !== null) {
      const name = attr[1].toLowerCase();
      const val = attr[2] ?? attr[3] ?? attr[4] ?? "";
      if (name === "property" || name === "name") {
        key = val.trim().toLowerCase();
      } else if (name === "content") {
        content = val;
      }
    }
    if (key && content && !map.has(key)) {
      map.set(key, cleanMetaValue(content));
    }
  }

  const titleTagMatch = html.match(/<title[^>]*>([\s\S]{1,500}?)<\/title>/i);
  const rawPageTitle = titleTagMatch ? cleanMetaValue(titleTagMatch[1]) : "";

  const ogTitle = map.get("og:title") || map.get("twitter:title") || "";
  const ogDesc = map.get("og:description") || map.get("twitter:description") || map.get("description") || "";
  const ogImage = map.get("og:image") || map.get("og:image:secure_url") || map.get("twitter:image") || "";

  result.title = isGenericBoilerplateTitle(ogTitle) ? "" : ogTitle;
  result.description = isGenericBoilerplateTitle(ogDesc) ? "" : ogDesc;
  result.image = ogImage;
  result.url = map.get("og:url") || "";
  result.type = map.get("og:type") || "";
  result.siteName = map.get("og:site_name") || "";
  result.pageTitle = isGenericBoilerplateTitle(rawPageTitle) ? "" : rawPageTitle;

  return result;
}

export function extractTextFromOEmbedHtml(html: string): string {
  if (!html || typeof html !== "string") return "";
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
  // Extract primary <p> content if present (X/Twitter blockquote format)
  const pMatch = withoutScripts.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
  const target = pMatch ? pMatch[1] : withoutScripts;
  const plain = decodeHtmlEntities(target.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/https?:\/\/t\.co\/\S+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.slice(0, 500);
}

export async function fetchPlatformOEmbed(
  targetUrl: string,
  platform: SharePlatform,
  fetchImpl?: FetchLike
): Promise<PlatformOEmbedResult | null> {
  let endpoint = "";
  const extraHeaders: Record<string, string> = {};

  if (platform === "youtube") {
    endpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(targetUrl)}&format=json`;
  } else if (platform === "x") {
    endpoint = `https://publish.twitter.com/oembed?url=${encodeURIComponent(targetUrl)}&omit_script=true`;
  } else if (platform === "tiktok") {
    endpoint = `https://www.tiktok.com/oembed?url=${encodeURIComponent(targetUrl)}`;
  } else if (platform === "threads") {
    endpoint = `https://graph.threads.net/oembed?url=${encodeURIComponent(targetUrl)}`;
  } else if (platform === "instagram" || platform === "facebook") {
    // Only call Meta Graph oEmbed when a server-side META_OEMBED_TOKEN is configured
    // or tokenless public mode is explicitly enabled via META_OEMBED_TOKENLESS=1.
    const metaToken = process.env.META_OEMBED_TOKEN?.trim();
    const allowTokenless = process.env.META_OEMBED_TOKENLESS === "1";
    if (!metaToken && !allowTokenless) return null;
    endpoint =
      platform === "instagram"
        ? `https://graph.facebook.com/v25.0/instagram_oembed?url=${encodeURIComponent(targetUrl)}`
        : `https://graph.facebook.com/v25.0/oembed_post?url=${encodeURIComponent(targetUrl)}`;
    if (metaToken) {
      extraHeaders.Authorization = `Bearer ${metaToken}`;
    }
  } else {
    return null;
  }

  try {
    const fetched = await fetchWithSafeRedirects(endpoint, isAllowedOEmbedUrl, {
      accept: "application/json",
      maxBytes: 120 * 1024,
      timeoutMs: 3500,
      fetchImpl,
      ...(Object.keys(extraHeaders).length > 0 ? { headers: extraHeaders } : {}),
    });
    if (!fetched) return null;
    const jsonText = new TextDecoder("utf-8").decode(fetched.bytes);
    const data = JSON.parse(jsonText) as {
      title?: string;
      author_name?: string;
      html?: string;
    };
    const title = cleanMetaValue(String(data.title || ""));
    const authorName = cleanMetaValue(String(data.author_name || ""));

    if (platform === "youtube" || platform === "tiktok") {
      if (!title) return null;
      return {
        platform,
        title,
        authorName,
        text: title,
      };
    }

    const embedText = extractTextFromOEmbedHtml(String(data.html || ""));
    const resolvedText = title || embedText;
    if (!resolvedText) return null;
    return {
      platform,
      title,
      authorName,
      text: resolvedText,
    };
  } catch {
    return null;
  }
}

/**
 * Determines whether extracted OG/oEmbed text actually contains meaningful movie clue text
 * (versus empty or generic Instagram username-only boilerplate like "user on Instagram").
 */
export function buildMeaningfulTextSignals(
  og: ParsedOpenGraph,
  oembed: PlatformOEmbedResult | null,
  platform: SharePlatform
): string {
  const parts: string[] = [];

  if (oembed?.text) {
    parts.push(oembed.text);
  }

  const candidateTitle = og.title || og.pageTitle;
  const candidateDesc = og.description;

  const isInstagramUsernameOnly = (str: string) =>
    platform === "instagram" &&
    /^[^:"]{1,60}\s+on\s+instagram\s*:?\s*$/i.test(str.trim());

  const isInstagramEngagementOnly = (str: string) =>
    platform === "instagram" &&
    /^[\d.,kKmM]+\s+likes?,?\s*[\d.,kKmM]*\s*comments?\s*-\s*[^:"]+on\s+[A-Za-z]+\s+\d{1,2},?\s*\d{4}:?\s*$/i.test(
      str.trim()
    );

  if (candidateTitle && !isInstagramUsernameOnly(candidateTitle)) {
    // Strip trailing "on Instagram" / "- YouTube" noise
    const cleaned = candidateTitle
      .replace(/\s*[-–|]\s*youtube\s*$/i, "")
      .replace(/\s+on\s+instagram\s*:?\s*/gi, " ")
      .trim();
    if (cleaned && !parts.some((p) => p.toLowerCase().includes(cleaned.toLowerCase()))) {
      parts.push(cleaned);
    }
  }

  if (candidateDesc && !isInstagramEngagementOnly(candidateDesc) && !isInstagramUsernameOnly(candidateDesc)) {
    const cleanedDesc = candidateDesc
      .replace(/^[\d.,kKmM]+\s+likes?,?\s*[\d.,kKmM]*\s*comments?\s*-\s*[^:"]+:\s*/i, "")
      .replace(/^["“]|["”]$/g, "")
      .trim();
    if (
      cleanedDesc.length >= 3 &&
      !parts.some((p) => p.toLowerCase().includes(cleanedDesc.toLowerCase()))
    ) {
      parts.push(cleanedDesc);
    }
  }

  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 600);
}

// ---------------------------------------------------------------------------
// Image Validation & Gemini Vision Movie Identification
// ---------------------------------------------------------------------------

export function normalizeImageMime(rawMime: string): string | null {
  const base = String(rawMime || "").split(";")[0]?.trim().toLowerCase() || "";
  if (base === "image/jpg") return "image/jpeg";
  if (!ALLOWED_IMAGE_MIMES.has(base)) return null;
  return base;
}

export function validateBase64Image(
  rawBase64: string,
  rawMimeType: string
): { ok: true; data: string; mimeType: string; byteLength: number } | { ok: false; error: string } {
  let mimeInput = rawMimeType;
  let cleaned = String(rawBase64 || "").trim();

  const dataUrlMatch = cleaned.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    if (!mimeInput) mimeInput = dataUrlMatch[1];
    cleaned = dataUrlMatch[2];
  }

  const mimeType = normalizeImageMime(mimeInput);
  if (!mimeType) {
    return {
      ok: false,
      error: "Unsupported image type. Please upload a PNG, JPEG, WEBP, or GIF screenshot.",
    };
  }

  cleaned = cleaned.replace(/\s+/g, "");
  if (!cleaned || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
    return { ok: false, error: "Invalid base64 image payload." };
  }

  const byteLength = Buffer.from(cleaned, "base64").byteLength;
  if (byteLength < 100) {
    return { ok: false, error: "Image appears empty or corrupted." };
  }
  if (byteLength > MAX_IMAGE_BYTES) {
    return { ok: false, error: "Screenshot is too large (max 4 MB)." };
  }

  return { ok: true, data: cleaned, mimeType, byteLength };
}

export const VISION_MOVIE_SCHEMA = {
  type: "object",
  properties: {
    movie_title: { type: "string" },
    year: { type: "string" },
    language: { type: "string" },
    actors: { type: "array", items: { type: "string" } },
    confidence: { type: "number" },
    evidence: { type: "string" },
  },
  required: ["movie_title", "year", "language", "actors", "confidence", "evidence"],
};

export interface GeminiInteractionsClientLike {
  interactions: {
    create: (params: Record<string, unknown>) => Promise<{ output_text?: string | null }>;
  };
}

export async function identifyMovieFromImageWithGemini(params: {
  imageBase64: string;
  mimeType: string;
  contextHint?: string;
  aiClient?: GeminiInteractionsClientLike;
}): Promise<VisionCallResult> {
  if (!params.aiClient && !hasAnyGeminiKey()) {
    return {
      ok: false,
      missingGeminiKey: true,
      reason:
        "Image analysis is unavailable because GEMINI_API_KEY is not configured on this deployment. Saved to Pending Share Inbox — add a movie clue or configure GEMINI_API_KEY.",
    };
  }

  try {
    const contextText = params.contextHint?.trim()
      ? `Context hint (URL/host/note): ${params.contextHint.trim().slice(0, 240)}`
      : "No text caption was available; inspect only the visual content.";

    const requestPayload = {
      model: GEMINI_TEXT_MODEL,
      system_instruction: [
        "You identify movies or TV shows shown in social media video thumbnails, posters, or screenshots (Indian cinema including Telugu/Hindi/Malayalam/Tamil/Kannada as well as international/English films).",
        "Read any visible title text, poster typography, subtitle overlays, streaming UI cards, or clearly recognizable film scenes and lead actors.",
        "Return strict JSON matching the schema: movie_title (empty string if unsure or not a movie), year (4-digit string or empty), language (e.g. Telugu, Hindi, English, Malayalam, Tamil, or empty), actors (up to 4 recognized actor names), confidence (0.0 to 1.0), evidence (brief explanation of poster text, overlay caption, or recognizable scene/actor).",
        "Be strictly conservative: if this is a generic lifestyle, food, gym, dance, meme, or non-movie image, return movie_title: \"\", confidence: 0.0, and explain why in evidence. Never guess a random movie title.",
      ].join(" "),
      input: [
        {
          type: "image",
          mime_type: params.mimeType,
          data: params.imageBase64,
        },
        {
          type: "text",
          text: `Identify the movie or series referenced in this image, if any. ${contextText}`,
        },
      ],
      generation_config: {
        thinking_level: "low",
      },
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: VISION_MOVIE_SCHEMA,
      },
      store: false,
    };

    const interaction = params.aiClient
      ? await params.aiClient.interactions.create(requestPayload)
      : await withGeminiKeyFailover("ranking", (ai) =>
          (ai as unknown as GeminiInteractionsClientLike).interactions.create(requestPayload)
        );

    const rawText = (interaction.output_text || "").trim();
    if (!rawText) {
      return { ok: false, reason: "Vision model returned an empty response." };
    }

    const parsed = JSON.parse(rawText) as Partial<VisionMovieExtraction>;
    const confidence = Math.max(
      0,
      Math.min(1, typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence) ? parsed.confidence : 0)
    );
    const cleanYear = typeof parsed.year === "string" && /^\d{4}$/.test(parsed.year.trim()) ? parsed.year.trim() : "";

    const vision: VisionMovieExtraction = {
      movie_title: typeof parsed.movie_title === "string" ? parsed.movie_title.trim().slice(0, 140) : "",
      year: cleanYear,
      language: typeof parsed.language === "string" ? parsed.language.trim().slice(0, 40) : "",
      actors: Array.isArray(parsed.actors)
        ? parsed.actors
            .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
            .map((a) => a.trim().slice(0, 80))
            .slice(0, 4)
        : [],
      confidence: Number(confidence.toFixed(3)),
      evidence: typeof parsed.evidence === "string" ? parsed.evidence.trim().slice(0, 220) : "",
    };

    return { ok: true, vision };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Vision analysis failed";
    return {
      ok: false,
      reason: `Could not analyze image right now (${msg.slice(0, 100)}). Saved to Pending Share Inbox.`,
    };
  }
}

// ---------------------------------------------------------------------------
// Optional Server-side TMDB Lookup (When TMDB_API_KEY Exists)
// ---------------------------------------------------------------------------

export async function searchTmdbMovieSuggestion(
  title: string,
  year?: string,
  fetchImpl?: FetchLike
): Promise<TmdbMovieSuggestion[]> {
  const apiKey = process.env.TMDB_API_KEY?.trim();
  if (!apiKey || !title.trim()) return [];

  const params = new URLSearchParams({
    api_key: apiKey,
    query: title.trim().slice(0, 120),
    include_adult: "false",
  });
  if (year && /^\d{4}$/.test(year.trim())) {
    params.set("year", year.trim());
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await (fetchImpl ?? fetch)(
      `https://api.themoviedb.org/3/search/movie?${params.toString()}`,
      {
        method: "GET",
        credentials: "omit",
        signal: controller.signal,
        headers: { Accept: "application/json" },
      }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{
        id?: number;
        title?: string;
        release_date?: string;
        original_language?: string;
      }>;
    };
    return (data.results || [])
      .filter((r) => typeof r.id === "number" && typeof r.title === "string")
      .slice(0, 3)
      .map((r) => ({
        tmdbId: r.id as number,
        title: String(r.title).trim(),
        year: typeof r.release_date === "string" ? r.release_date.slice(0, 4) : "",
        originalLanguage: typeof r.original_language === "string" ? r.original_language : "",
      }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Top-Level Link & Screenshot Resolvers
// ---------------------------------------------------------------------------

export async function resolveSharedLinkServer(params: {
  url: string;
  note?: string;
  fetchImpl?: FetchLike;
  aiClient?: GeminiInteractionsClientLike;
  bypassCache?: boolean;
}): Promise<ResolveSharedLinkResponse> {
  if (!isAllowedShareTargetUrl(params.url)) {
    return {
      ok: false,
      mode: "pending",
      tier: "pending",
      source: "no_public_signals",
      reason: "Only https:// links from Instagram, Threads, Facebook, X/Twitter, YouTube, and TikTok are supported.",
    };
  }

  const parsedUrl = new URL(params.url);
  const platform = classifySourcePlatform(parsedUrl.hostname);
  if (!platform) {
    return {
      ok: false,
      mode: "pending",
      tier: "pending",
      source: "no_public_signals",
      reason: "Unsupported share domain.",
    };
  }

  const shortcode = extractShareShortcode(params.url);
  if (shortcode && !params.bypassCache) {
    const cached = getCachedShortcodeResolution(shortcode);
    if (cached) return cached;
  }

  // Fetch page HTML (OG tags) and platform oEmbed (YouTube/X only) in parallel
  const [pageFetch, oembed] = await Promise.all([
    fetchWithSafeRedirects(params.url, isAllowedShareTargetUrl, {
      accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
      maxBytes: MAX_HTML_BYTES,
      timeoutMs: FETCH_TIMEOUT_MS,
      fetchImpl: params.fetchImpl,
    }).catch(() => null),
    fetchPlatformOEmbed(params.url, platform, params.fetchImpl),
  ]);

  const html = pageFetch ? new TextDecoder("utf-8").decode(pageFetch.bytes) : "";
  const og = parseOpenGraphTags(html);
  const extractedText = buildMeaningfulTextSignals(og, oembed, platform);

  const safeOgSummary = {
    title: og.title,
    description: og.description,
    url: og.url,
    type: og.type,
    siteName: og.siteName,
    hasImage: Boolean(og.image && isAllowedThumbnailUrl(og.image)),
  };

  // Signal #2: Server-extracted text signals (OG title/desc or YouTube/X oEmbed)
  if (extractedText.length >= 3) {
    const tmdbSuggestions = await searchTmdbMovieSuggestion(
      oembed?.title || og.title || extractedText.slice(0, 80),
      undefined,
      params.fetchImpl
    );
    const source =
      oembed && (og.title || og.description)
        ? "og_and_oembed"
        : oembed
          ? "oembed"
          : "og_tags";
    const result: ResolveSharedLinkResponse = {
      ok: true,
      mode: "text_signals",
      source,
      extractedText,
      og: safeOgSummary,
      oembed,
      tmdbSuggestions,
    };
    if (shortcode) setCachedShortcodeResolution(shortcode, result);
    return result;
  }

  // Signal #3: Thumbnail Vision fallback (Instagram Reel og:image-only case)
  if (og.image && isAllowedThumbnailUrl(og.image)) {
    const apiKeyPresent = Boolean(params.aiClient || hasAnyGeminiKey());
    if (!apiKeyPresent) {
      return {
        ok: true,
        mode: "pending",
        tier: "pending",
        source: "og_image_no_key",
        missingGeminiKey: true,
        og: safeOgSummary,
        oembed,
        reason:
          "This link exposed only a thumbnail image, and GEMINI_API_KEY is not configured on this server. Saved to Pending Share Inbox — add a movie clue or upload a screenshot once GEMINI_API_KEY is set.",
      };
    }

    const thumbFetch = await fetchWithSafeRedirects(og.image, isAllowedThumbnailUrl, {
      accept: "image/jpeg,image/png,image/webp,image/*;q=0.8",
      maxBytes: MAX_IMAGE_BYTES,
      timeoutMs: FETCH_TIMEOUT_MS,
      fetchImpl: params.fetchImpl,
    }).catch(() => null);

    if (thumbFetch && thumbFetch.bytes.byteLength >= 100) {
      const mimeType = normalizeImageMime(thumbFetch.contentType) || "image/jpeg";
      const imageBase64 = Buffer.from(thumbFetch.bytes).toString("base64");
      const visionCall = await identifyMovieFromImageWithGemini({
        imageBase64,
        mimeType,
        contextHint: [og.url || params.url, params.note || ""].filter(Boolean).join(" · "),
        aiClient: params.aiClient,
      });

      if (visionCall.missingGeminiKey) {
        return {
          ok: true,
          mode: "pending",
          tier: "pending",
          source: "og_image_no_key",
          missingGeminiKey: true,
          og: safeOgSummary,
          reason: visionCall.reason,
        };
      }

      if (visionCall.ok && visionCall.vision) {
        const tmdbSuggestions = visionCall.vision.movie_title
          ? await searchTmdbMovieSuggestion(
              visionCall.vision.movie_title,
              visionCall.vision.year,
              params.fetchImpl
            )
          : [];
        const result: ResolveSharedLinkResponse = {
          ok: true,
          mode: "vision",
          source: "gemini_vision_thumbnail",
          og: safeOgSummary,
          oembed,
          vision: visionCall.vision,
          tmdbSuggestions,
        };
        if (shortcode && visionCall.vision.movie_title) {
          setCachedShortcodeResolution(shortcode, result);
        }
        return result;
      }

      return {
        ok: true,
        mode: "pending",
        tier: "pending",
        source: "no_public_signals",
        og: safeOgSummary,
        reason:
          visionCall.reason ||
          "Could not identify a movie from the thumbnail. Saved to Pending Share Inbox — upload a screenshot or type a clue.",
      };
    }
  }

  return {
    ok: true,
    mode: "pending",
    tier: "pending",
    source: "no_public_signals",
    og: safeOgSummary,
    oembed,
    reason:
      "No public caption, title, or readable thumbnail was available for this link. Saved to Pending Share Inbox — upload/paste a screenshot or type a movie clue.",
  };
}

export async function resolveScreenshotServer(params: {
  imageBase64: string;
  mimeType: string;
  url?: string;
  note?: string;
  fetchImpl?: FetchLike;
  aiClient?: GeminiInteractionsClientLike;
}): Promise<ResolveSharedLinkResponse> {
  const validated = validateBase64Image(params.imageBase64, params.mimeType);
  if (!validated.ok) {
    return {
      ok: false,
      mode: "pending",
      tier: "pending",
      source: "no_public_signals",
      reason: validated.error,
    };
  }

  const visionCall = await identifyMovieFromImageWithGemini({
    imageBase64: validated.data,
    mimeType: validated.mimeType,
    contextHint: [params.url || "", params.note || ""].filter(Boolean).join(" · "),
    aiClient: params.aiClient,
  });

  if (visionCall.missingGeminiKey) {
    return {
      ok: true,
      mode: "pending",
      tier: "pending",
      source: "screenshot_no_key",
      missingGeminiKey: true,
      reason:
        "Screenshot identification requires GEMINI_API_KEY on the server, which is currently not configured on this deployment. Type the movie name below to match manually.",
    };
  }

  if (!visionCall.ok || !visionCall.vision) {
    return {
      ok: true,
      mode: "pending",
      tier: "pending",
      source: "no_public_signals",
      reason:
        visionCall.reason ||
        "Could not identify a movie from that screenshot. Try typing the movie name below.",
    };
  }

  const tmdbSuggestions = visionCall.vision.movie_title
    ? await searchTmdbMovieSuggestion(
        visionCall.vision.movie_title,
        visionCall.vision.year,
        params.fetchImpl
      )
    : [];

  return {
    ok: true,
    mode: "vision",
    source: "gemini_vision_screenshot",
    vision: visionCall.vision,
    tmdbSuggestions,
  };
}
