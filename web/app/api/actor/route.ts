import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { applyCorsHeaders, handleCorsPreflight, isAllowedOrigin } from "@/lib/server/cors";
import {
  distributedGetJson,
  distributedPutJson,
  enforceDistributedRateLimit,
} from "@/lib/server/distributedStore";
import { resolveEffectiveMinYear } from "@/lib/nlpTokenizer";
import type { Movie } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TMDB_API_BASE = "https://api.themoviedb.org/3";
const TMDB_POSTER_BASE = "https://image.tmdb.org/t/p/w500";
const TMDB_BACKDROP_BASE = "https://image.tmdb.org/t/p/w780";
const CACHE_TTL_MS = 30 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4500;

const TMDB_GENRE_MAP: Record<number, string> = {
  12: "Adventure",
  14: "Fantasy",
  16: "Animation",
  18: "Drama",
  27: "Horror",
  28: "Action",
  35: "Comedy",
  36: "History",
  37: "Western",
  53: "Thriller",
  80: "Crime",
  99: "Documentary",
  878: "Sci-Fi",
  9648: "Mystery",
  10402: "Music",
  10749: "Romance",
  10751: "Family",
  10752: "War",
  10770: "TV Movie",
};

interface CachedActorCredits {
  actorId: number;
  actorName: string;
  profilePath: string | null;
  movies: Movie[];
}

const MAX_LOCAL_ACTOR_CACHE = 256;
const localActorCache = new Map<string, { value: CachedActorCredits; expiresAt: number }>();

function setLocalActorCache(key: string, value: CachedActorCredits): void {
  const now = Date.now();
  if (localActorCache.size >= MAX_LOCAL_ACTOR_CACHE) {
    for (const [k, v] of localActorCache) {
      if (v.expiresAt <= now) localActorCache.delete(k);
    }
    while (localActorCache.size >= MAX_LOCAL_ACTOR_CACHE) {
      const oldest = localActorCache.keys().next().value;
      if (oldest === undefined) break;
      localActorCache.delete(oldest);
    }
  }
  localActorCache.set(key, { value, expiresAt: now + CACHE_TTL_MS });
}

function safeCors(req: NextRequest, res: NextResponse): NextResponse {
  try {
    return applyCorsHeaders(req, res);
  } catch {
    return res;
  }
}

function buildTmdbRequest(
  path: string,
  params: Record<string, string>,
  apiKey: string,
  signal: AbortSignal
): { url: string; init: RequestInit } {
  const qs = new URLSearchParams(params);
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey.startsWith("eyJ") || (apiKey.length > 50 && apiKey.includes("."))) {
    headers.Authorization = `Bearer ${apiKey}`;
  } else {
    qs.set("api_key", apiKey);
  }
  return {
    url: `${TMDB_API_BASE}${path}?${qs.toString()}`,
    init: {
      method: "GET",
      credentials: "omit",
      redirect: "manual",
      headers,
      signal,
    },
  };
}

async function fetchTmdbJson<T>(
  path: string,
  params: Record<string, string>,
  apiKey: string
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const req = buildTmdbRequest(path, params, apiKey, controller.signal);
    const res = await fetch(req.url, req.init);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function todayIsoIst(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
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
      { status: 403, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } }
    );
  }

  const rl = await enforceDistributedRateLimit(req.headers, "actor_filmography", 45, 5 * 60 * 1000);
  if (!rl.allowed) {
    return safeCors(
      req,
      NextResponse.json(
        { ok: false, error: "Too many actor requests. Please wait a moment." },
        {
          status: 429,
          headers: {
            "Cache-Control": "no-store",
            "Retry-After": String(rl.retryAfterSec),
            "X-Request-Id": requestId,
          },
        }
      )
    );
  }

  const { searchParams } = req.nextUrl;
  const rawName = (searchParams.get("name") || "").trim();
  if (rawName.length < 2 || rawName.length > 100) {
    return safeCors(
      req,
      NextResponse.json(
        { ok: false, error: "Provide an actor name between 2 and 100 characters." },
        { status: 400, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } }
      )
    );
  }

  const allowPre2000 = searchParams.get("allowPre2000") === "1" || searchParams.get("allowPre2000") === "true";
  const effectiveMinYear = resolveEffectiveMinYear({
    query: rawName,
    allowPre2000Override: allowPre2000,
  }).minYear;

  const apiKey = (process.env.TMDB_API_KEY || "").trim();
  if (!apiKey) {
    return safeCors(
      req,
      NextResponse.json(
        {
          ok: true,
          tmdbEnabled: false,
          actorName: rawName,
          minYear: effectiveMinYear,
          totalCount: 0,
          movies: [],
        },
        {
          status: 200,
          headers: {
            "Cache-Control": "public, max-age=300",
            "X-Request-Id": requestId,
            "X-Total-Count": "0",
            "X-Min-Release-Year": String(effectiveMinYear),
            Vary: "Origin",
          },
        }
      )
    );
  }

  const cacheKey = `actor_credits_v1:${rawName.toLowerCase()}`;
  let cached: CachedActorCredits | null = null;
  const memHit = localActorCache.get(cacheKey);
  if (memHit && memHit.expiresAt > Date.now()) {
    cached = memHit.value;
  } else {
    const distHit = await distributedGetJson<CachedActorCredits>(cacheKey);
    if (distHit) {
      cached = distHit;
      setLocalActorCache(cacheKey, distHit);
    }
  }

  if (!cached) {
    const personSearch = await fetchTmdbJson<{
      results?: Array<{ id?: number; name?: string; profile_path?: string | null; known_for_department?: string }>;
    }>("/search/person", { query: rawName, include_adult: "false", page: "1" }, apiKey);

    const bestPerson =
      personSearch?.results?.find((p) => p.known_for_department === "Acting" && p.id) ||
      personSearch?.results?.[0];

    if (!bestPerson?.id) {
      return safeCors(
        req,
        NextResponse.json(
          {
            ok: true,
            tmdbEnabled: true,
            actorName: rawName,
            minYear: effectiveMinYear,
            totalCount: 0,
            movies: [],
          },
          {
            status: 200,
            headers: {
              "Cache-Control": "public, max-age=300",
              "X-Request-Id": requestId,
              "X-Total-Count": "0",
              "X-Min-Release-Year": String(effectiveMinYear),
              Vary: "Origin",
            },
          }
        )
      );
    }

    const credits = await fetchTmdbJson<{
      cast?: Array<{
        id?: number;
        title?: string;
        original_title?: string;
        release_date?: string;
        original_language?: string;
        poster_path?: string | null;
        backdrop_path?: string | null;
        overview?: string;
        genre_ids?: number[];
        vote_average?: number;
        vote_count?: number;
        adult?: boolean;
      }>;
    }>(`/person/${bestPerson.id}/movie_credits`, { language: "en-US" }, apiKey);

    const today = todayIsoIst();
    const seen = new Set<number>();
    const allCreditMovies: Movie[] = [];
    for (const row of credits?.cast || []) {
      const id = Number(row.id);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id) || row.adult) continue;
      const rel = String(row.release_date || "").trim();
      if (!rel || rel.length < 4 || (rel.length >= 10 && rel.slice(0, 10) > today)) continue;
      const yearNum = Number(rel.slice(0, 4));
      if (!Number.isInteger(yearNum) || yearNum < 1920) continue;
      seen.add(id);

      const genres = (row.genre_ids || [])
        .map((gid) => TMDB_GENRE_MAP[gid])
        .filter((g): g is string => Boolean(g));
      const lang = (row.original_language || "en").toLowerCase();
      const scoreNum = typeof row.vote_average === "number" ? Number(row.vote_average.toFixed(1)) : 0;
      const posterPath =
        row.poster_path && /^\/[a-zA-Z0-9._-]+$/.test(row.poster_path)
          ? `${TMDB_POSTER_BASE}${row.poster_path}`
          : "";
      const backdropPath =
        row.backdrop_path && /^\/[a-zA-Z0-9._-]+$/.test(row.backdrop_path)
          ? `${TMDB_BACKDROP_BASE}${row.backdrop_path}`
          : "";

      allCreditMovies.push({
        id,
        title: String(row.title || row.original_title || "Untitled").slice(0, 200),
        original_title: row.original_title ? String(row.original_title).slice(0, 200) : undefined,
        year: String(yearNum),
        release_date: rel.slice(0, 10),
        is_released: true,
        score: scoreNum > 0 ? scoreNum.toFixed(1) : "—",
        score_num: scoreNum,
        vote_count: Number(row.vote_count || 0),
        bayesian_quality: Math.max(0, Math.min(1, scoreNum / 10)),
        lang_code: lang,
        original_language: lang,
        genres: genres.length > 0 ? genres : ["Drama"],
        moods: [],
        categories: [],
        cast: bestPerson.name || rawName,
        overview: String(row.overview || "").slice(0, 800),
        poster_url: posterPath,
        backdrop_url: backdropPath,
        platforms: [],
        actions: [],
        social: {},
        classifier: {},
      });
    }

    cached = {
      actorId: bestPerson.id,
      actorName: bestPerson.name || rawName,
      profilePath: bestPerson.profile_path || null,
      movies: allCreditMovies,
    };
    setLocalActorCache(cacheKey, cached);
    void distributedPutJson(cacheKey, cached, CACHE_TTL_MS);
  }

  const filtered = cached.movies.filter((mv) => {
    const yr = Number(mv.year);
    return !Number.isFinite(yr) || yr <= 0 || yr >= effectiveMinYear;
  });

  return safeCors(
    req,
    NextResponse.json(
      {
        ok: true,
        tmdbEnabled: true,
        actorId: cached.actorId,
        actorName: cached.actorName,
        minYear: effectiveMinYear,
        totalCount: filtered.length,
        movies: filtered,
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "public, max-age=300, stale-while-revalidate=1800",
          "X-Request-Id": requestId,
          "X-Total-Count": String(filtered.length),
          "X-Min-Release-Year": String(effectiveMinYear),
          Vary: "Origin",
        },
      }
    )
  );
}
