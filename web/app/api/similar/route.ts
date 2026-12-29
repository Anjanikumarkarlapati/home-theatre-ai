import { NextRequest, NextResponse } from "next/server";
import { applyCorsHeaders, handleCorsPreflight, isAllowedOrigin } from "@/lib/server/cors";
import { enforceDistributedRateLimit } from "@/lib/server/distributedStore";
import {
  fetchGlobalSimilarMovies,
  searchGlobalTmdbMovies,
} from "@/lib/server/globalSimilarService";
import type { SimilarMatchMode } from "@/lib/similarMovies";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_MODES = new Set<SimilarMatchMode>([
  "all",
  "franchise",
  "genre",
  "cast",
  "director",
  "vibe",
  "era",
  "timeline",
]);

const CACHE_HEADERS = {
  "Cache-Control": "public, max-age=300, stale-while-revalidate=1800",
  "X-Content-Type-Options": "nosniff",
  "Vary": "Origin",
} as const;

function buildTimingHeaders(startedAt: number, cached?: boolean): Record<string, string> {
  const dur = Math.max(0.1, Number((performance.now() - startedAt).toFixed(2)));
  return {
    ...CACHE_HEADERS,
    "Server-Timing": `total;dur=${dur}`,
    "X-Response-Time-Ms": String(dur),
    "X-Cache": cached ? "HIT" : "MISS",
  };
}

export function OPTIONS(req: NextRequest) {
  return handleCorsPreflight(req);
}

export async function GET(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (origin && !isAllowedOrigin(req)) {
    return NextResponse.json(
      { ok: false, error: "Origin not allowed." },
      { status: 403, headers: CACHE_HEADERS }
    );
  }
  const rl = await enforceDistributedRateLimit(req.headers, "similar", 60, 5 * 60 * 1000);
  if (!rl.allowed) {
    return applyCorsHeaders(
      req,
      NextResponse.json(
        { ok: false, error: "Too many similar movie requests. Please wait a moment." },
        {
          status: 429,
          headers: {
            ...CACHE_HEADERS,
            "Cache-Control": "no-store",
            "Retry-After": String(rl.retryAfterSec),
          },
        }
      )
    );
  }

  const startedAt = performance.now();
  const { searchParams } = req.nextUrl;
  const rawQuery = (searchParams.get("q") || "").trim();

  // Mode A: Global movie search (?q=...) for anchor picker & unmatched Reel matching
  if (rawQuery) {
    if (rawQuery.length < 2 || rawQuery.length > 100) {
      return applyCorsHeaders(
        req,
        NextResponse.json(
          { ok: false, error: "Search query must be between 2 and 100 characters." },
          { status: 400, headers: CACHE_HEADERS }
        )
      );
    }
    const result = await searchGlobalTmdbMovies({ query: rawQuery, limit: 8 });
    return applyCorsHeaders(
      req,
      NextResponse.json(result, { status: 200, headers: buildTimingHeaders(startedAt) })
    );
  }

  // Mode B: Global similar movie recommendations (?tmdbId=...&mode=...)
  const rawId = (searchParams.get("tmdbId") || "").trim();
  const tmdbId = Number.parseInt(rawId, 10);
  if (!rawId || !/^\d{1,9}$/.test(rawId) || !Number.isInteger(tmdbId) || tmdbId <= 0) {
    return applyCorsHeaders(
      req,
      NextResponse.json(
        { ok: false, error: "Provide a valid positive numeric tmdbId or search query q." },
        { status: 400, headers: CACHE_HEADERS }
      )
    );
  }

  const rawMode = (searchParams.get("mode") || "all").trim() as SimilarMatchMode;
  const mode: SimilarMatchMode = ALLOWED_MODES.has(rawMode) ? rawMode : "all";

  const rawLimit = Number.parseInt(searchParams.get("limit") || "16", 10);
  const limit = Number.isInteger(rawLimit) ? Math.max(4, Math.min(24, rawLimit)) : 16;

  const result = await fetchGlobalSimilarMovies({ tmdbId, mode, limit });
  return applyCorsHeaders(
    req,
    NextResponse.json(result, {
      status: 200,
      headers: buildTimingHeaders(startedAt, result.cached),
    })
  );
}
