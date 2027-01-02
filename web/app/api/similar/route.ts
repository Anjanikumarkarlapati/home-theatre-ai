import { randomUUID } from "node:crypto";
import { neon } from "@neondatabase/serverless";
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

const API_VERSION = "2026-12";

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
  "X-API-Version": API_VERSION,
  Vary: "Origin",
} as const;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-API-Version": API_VERSION,
  Vary: "Origin",
} as const;

let cachedNeonUrl = "";
let cachedNeonSql: ReturnType<typeof neon> | null = null;

function getOptionalNeonSql(): ReturnType<typeof neon> | null {
  const dbUrl = (process.env.DATABASE_URL || "").trim();
  if (!dbUrl || !/^postgres(?:ql)?:\/\//i.test(dbUrl)) return null;
  if (cachedNeonSql && cachedNeonUrl === dbUrl) return cachedNeonSql;
  cachedNeonUrl = dbUrl;
  cachedNeonSql = neon(dbUrl);
  return cachedNeonSql;
}

/**
 * Fetches optional Neon pgvector cosine neighbors for an anchor movie (tmdb_id -> [0, 1]).
 * Bounded to 800ms and degrades cleanly to empty map if Neon or embeddings are unavailable.
 */
async function fetchOptionalSemanticBoosts(
  anchorTmdbId: number,
  topK: number,
  allowPre2000 = false
): Promise<Record<number, number>> {
  const sql = getOptionalNeonSql();
  if (!sql) return {};
  const minYear = allowPre2000 ? 1950 : 2000;
  try {
    const queryPromise = sql.query(
      `
      WITH anchor AS (
        SELECT embedding FROM public.catalog_embeddings WHERE tmdb_id = $1 LIMIT 1
      )
      SELECT m.tmdb_id, GREATEST(0.0, 1.0 - (e.embedding <=> a.embedding))::float8 AS cos_sim
      FROM public.catalog_embeddings e
      CROSS JOIN anchor a
      JOIN public.catalog_movies m ON m.tmdb_id = e.tmdb_id
      WHERE e.tmdb_id <> $1
        AND m.year >= $3
        AND COALESCE(lower(m.metadata->>'is_released') NOT IN ('false', '0', 'no'), true)
      ORDER BY e.embedding <=> a.embedding ASC
      LIMIT $2
      `,
      [anchorTmdbId, Math.max(12, Math.min(48, topK * 2)), minYear]
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rows = await Promise.race([
      queryPromise,
      new Promise<never[]>((resolve) => {
        timer = setTimeout(() => resolve([]), 800);
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
    const boosts: Record<number, number> = {};
    if (Array.isArray(rows)) {
      for (const row of rows as Array<Record<string, unknown>>) {
        const mid = Number(row.tmdb_id);
        const sim = Number(row.cos_sim);
        if (Number.isInteger(mid) && mid > 0 && Number.isFinite(sim) && sim > 0.15) {
          boosts[mid] = Number(Math.min(1, sim).toFixed(4));
        }
      }
    }
    return boosts;
  } catch {
    return {};
  }
}

function buildTimingHeaders(
  startedAt: number,
  requestId: string,
  cached?: boolean,
  extra?: { totalCount?: number; minReleaseYear?: number }
): Record<string, string> {
  const dur = Math.max(0.1, Number((performance.now() - startedAt).toFixed(2)));
  return {
    ...CACHE_HEADERS,
    "X-Request-Id": requestId,
    "Server-Timing": `total;dur=${dur}`,
    "X-Response-Time-Ms": String(dur),
    "X-Cache": cached ? "HIT" : "MISS",
    ...(typeof extra?.totalCount === "number" ? { "X-Total-Count": String(extra.totalCount) } : {}),
    ...(typeof extra?.minReleaseYear === "number"
      ? { "X-Min-Release-Year": String(extra.minReleaseYear) }
      : {}),
  };
}

function safeCors(req: NextRequest, res: NextResponse): NextResponse {
  try {
    return applyCorsHeaders(req, res);
  } catch {
    return res;
  }
}

export function OPTIONS(req: NextRequest) {
  return handleCorsPreflight(req);
}

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id")?.trim().slice(0, 64) || randomUUID();
  const origin = req.headers.get("origin");
  if (origin && !isAllowedOrigin(req)) {
    return NextResponse.json(
      { ok: false, error: "Origin not allowed." },
      { status: 403, headers: { ...NO_STORE_HEADERS, "X-Request-Id": requestId } }
    );
  }

  try {
    const rl = await enforceDistributedRateLimit(req.headers, "similar", 60, 5 * 60 * 1000);
    if (!rl.allowed) {
      return safeCors(
        req,
        NextResponse.json(
          { ok: false, error: "Too many similar movie requests. Please wait a moment." },
          {
            status: 429,
            headers: {
              ...NO_STORE_HEADERS,
              "X-Request-Id": requestId,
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
        return safeCors(
          req,
          NextResponse.json(
            { ok: false, error: "Search query must be between 2 and 100 characters." },
            { status: 400, headers: { ...NO_STORE_HEADERS, "X-Request-Id": requestId } }
          )
        );
      }
      const result = await searchGlobalTmdbMovies({ query: rawQuery, limit: 8 });
      return safeCors(
        req,
        NextResponse.json(result, {
          status: 200,
          headers: buildTimingHeaders(startedAt, requestId),
        })
      );
    }

    // Mode B: Global similar movie recommendations (?tmdbId=...&mode=...)
    const rawId = (searchParams.get("tmdbId") || "").trim();
    const tmdbId = Number.parseInt(rawId, 10);
    if (!rawId || !/^\d{1,9}$/.test(rawId) || !Number.isInteger(tmdbId) || tmdbId <= 0) {
      return safeCors(
        req,
        NextResponse.json(
          { ok: false, error: "Provide a valid positive numeric tmdbId or search query q." },
          { status: 400, headers: { ...NO_STORE_HEADERS, "X-Request-Id": requestId } }
        )
      );
    }

    const rawMode = (searchParams.get("mode") || "all").trim() as SimilarMatchMode;
    const mode: SimilarMatchMode = ALLOWED_MODES.has(rawMode) ? rawMode : "all";

    const rawLimit = Number.parseInt(searchParams.get("limit") || "16", 10);
    const limit = Number.isInteger(rawLimit) ? Math.max(4, Math.min(24, rawLimit)) : 16;
    const rawPre2000 = (searchParams.get("allowPre2000") || "").trim().toLowerCase();
    const allowPre2000 = rawPre2000 === "1" || rawPre2000 === "true";

    const [result, semanticBoostById] = await Promise.all([
      fetchGlobalSimilarMovies({ tmdbId, mode, limit, allowPre2000 }),
      mode === "franchise"
        ? Promise.resolve<Record<number, number>>({})
        : fetchOptionalSemanticBoosts(tmdbId, limit, allowPre2000),
    ]);

    const payload =
      Object.keys(semanticBoostById).length > 0
        ? { ...result, semanticBoostById }
        : result;

    return safeCors(
      req,
      NextResponse.json(payload, {
        status: 200,
        headers: buildTimingHeaders(startedAt, requestId, result.cached, {
          totalCount: Array.isArray(result.items) ? result.items.length : 0,
          minReleaseYear: allowPre2000 ? 1950 : 2000,
        }),
      })
    );
  } catch {
    return safeCors(
      req,
      NextResponse.json(
        { ok: false, error: "Unable to load similar recommendations right now." },
        { status: 500, headers: { ...NO_STORE_HEADERS, "X-Request-Id": requestId } }
      )
    );
  }
}
