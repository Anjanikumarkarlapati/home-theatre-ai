/**
 * Server-side Global Similar Movies & Global Movie Search service via TMDB.
 *
 * Key product guarantees:
 * - Includes acclaimed global movies EVEN WHEN NOT AVAILABLE ON INDIAN OTT (`indiaAvailable: false`).
 * - Strictly enforces project invariants: `year >= 2000`, `is_released` (IST), non-adult, real TMDB IDs.
 * - Multi-signal ranking: Franchise/Collection membership + TMDB Recommendations + TMDB Similar +
 *   Director/Cast filmography + Genre & Vote Quality calibration.
 * - Safe HTTPS TMDB image URLs only; server-side `TMDB_API_KEY` never exposed to browsers.
 */

import type { Movie } from "../types";
import type { SimilarMatchBreakdown, SimilarMatchMode } from "../similarMovies";
import { distributedGetJson, distributedPutJson } from "./distributedStore";

export type FetchLike = typeof fetch;

const TMDB_API_BASE = "https://api.themoviedb.org/3";
const TMDB_POSTER_BASE = "https://image.tmdb.org/t/p/w500";
const TMDB_BACKDROP_BASE = "https://image.tmdb.org/t/p/w780";
const MIN_RELEASE_YEAR = 2000;
const FETCH_TIMEOUT_MS = 4500;
const PROVIDER_FETCH_TIMEOUT_MS = 1400;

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

const INDIA_PROVIDER_NORMALIZE: Array<[RegExp, string]> = [
  [/netflix/i, "Netflix"],
  [/amazon|prime video/i, "Prime Video"],
  [/hotstar|jiohotstar|jiocinema|disney/i, "JioHotstar"],
  [/zee5/i, "ZEE5"],
  [/sonyliv|sony liv/i, "SonyLIV"],
  [/\baha\b/i, "Aha"],
  [/sun\s*nxt/i, "Sun NXT"],
  [/apple\s*tv/i, "Apple TV+"],
  [/etv\s*win/i, "ETV Win"],
  [/manorama\s*max/i, "ManoramaMAX"],
  [/lionsgate/i, "Lionsgate Play"],
  [/mubi/i, "MUBI"],
  [/youtube/i, "YouTube"],
  [/google\s*play/i, "Google Play"],
];

export interface GlobalAnchorMeta {
  director?: string;
  cast?: string;
  runtime?: number | null;
  release_date?: string;
  vote_count?: number;
  score_num?: number;
  overview?: string;
  genres?: string[];
  keywords?: string[];
  collectionName?: string | null;
}

export interface GlobalSimilarItem {
  movie: Movie;
  score: number;
  matchPct: number;
  reason: string;
  indiaAvailable: boolean;
  isGlobalExpansion: boolean;
  collectionMatch?: boolean;
  matchBreakdown?: SimilarMatchBreakdown;
}

export interface GlobalSimilarResult {
  ok: boolean;
  globalEnabled: boolean;
  collectionName?: string | null;
  anchorMeta?: GlobalAnchorMeta;
  items: GlobalSimilarItem[];
  cached?: boolean;
}

interface TmdbRawMovie {
  id?: number;
  title?: string;
  original_title?: string;
  release_date?: string;
  original_language?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  overview?: string;
  genre_ids?: number[];
  genres?: Array<{ id?: number; name?: string }>;
  vote_average?: number;
  vote_count?: number;
  popularity?: number;
  adult?: boolean;
  runtime?: number | null;
}

interface TmdbDetailResponse extends TmdbRawMovie {
  belongs_to_collection?: { id?: number; name?: string } | null;
  credits?: {
    cast?: Array<{ id?: number; name?: string; order?: number }>;
    crew?: Array<{ id?: number; name?: string; job?: string }>;
  };
  keywords?: {
    keywords?: Array<{ id?: number; name?: string }>;
  };
  recommendations?: { results?: TmdbRawMovie[] };
  similar?: { results?: TmdbRawMovie[] };
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 240;
const MAX_PROVIDER_CACHE_ENTRIES = 600;
const similarCache = new Map<string, CacheEntry<GlobalSimilarResult>>();
const searchCache = new Map<string, CacheEntry<Movie[]>>();
const providerCache = new Map<number, CacheEntry<string[]>>();
const directorCache = new Map<number, CacheEntry<string>>();
const inFlightSimilar = new Map<string, Promise<GlobalSimilarResult>>();
const inFlightSearch = new Map<string, Promise<{ ok: boolean; globalEnabled: boolean; movies: Movie[] }>>();

export function clearGlobalSimilarCaches(): void {
  similarCache.clear();
  searchCache.clear();
  providerCache.clear();
  directorCache.clear();
  candidateEnrichCache.clear();
  inFlightSimilar.clear();
  inFlightSearch.clear();
}

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function titleCaseKeyword(kw: string): string {
  return kw
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function todayIsoInIst(nowMs: number = Date.now()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(nowMs));
  } catch {
    return new Date(nowMs + 330 * 60 * 1000).toISOString().slice(0, 10);
  }
}

function getTmdbKey(): string {
  return (process.env.TMDB_API_KEY || "").trim();
}

function buildTmdbFetchInit(apiKey: string, signal: AbortSignal): {
  queryKey: string | null;
  headers: Record<string, string>;
  signal: AbortSignal;
} {
  // Support both TMDB v4 Read Access Token (JWT) and v3 API Key transparently
  if (apiKey.startsWith("eyJ") || (apiKey.length > 50 && apiKey.includes("."))) {
    return {
      queryKey: null,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      signal,
    };
  }
  return {
    queryKey: apiKey,
    headers: { Accept: "application/json" },
    signal,
  };
}

async function fetchTmdbJson<T>(
  path: string,
  params: Record<string, string>,
  apiKey: string,
  fetchImpl?: FetchLike,
  timeoutMs: number = FETCH_TIMEOUT_MS
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const init = buildTmdbFetchInit(apiKey, controller.signal);
    const qs = new URLSearchParams(params);
    if (init.queryKey) {
      qs.set("api_key", init.queryKey);
    }
    const url = `${TMDB_API_BASE}${path}?${qs.toString()}`;
    const res = await (fetchImpl ?? fetch)(url, {
      method: "GET",
      credentials: "omit",
      redirect: "manual",
      headers: init.headers,
      signal: init.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeProviderName(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  for (const [re, canonical] of INDIA_PROVIDER_NORMALIZE) {
    if (re.test(trimmed)) return canonical;
  }
  return trimmed.slice(0, 28);
}

async function fetchIndiaWatchProviders(
  tmdbId: number,
  apiKey: string,
  fetchImpl?: FetchLike
): Promise<string[]> {
  if (!fetchImpl) {
    const cached = providerCache.get(tmdbId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }
  const data = await fetchTmdbJson<{
    results?: {
      IN?: {
        flatrate?: Array<{ provider_name?: string }>;
        free?: Array<{ provider_name?: string }>;
        ads?: Array<{ provider_name?: string }>;
      };
    };
  }>(`/movie/${tmdbId}/watch/providers`, {}, apiKey, fetchImpl, PROVIDER_FETCH_TIMEOUT_MS);

  const inRegion = data?.results?.IN;
  if (!inRegion) {
    if (!fetchImpl && data) {
      if (providerCache.size >= MAX_PROVIDER_CACHE_ENTRIES) {
        const oldest = providerCache.keys().next().value;
        if (oldest !== undefined) providerCache.delete(oldest);
      }
      providerCache.set(tmdbId, { value: [], expiresAt: Date.now() + CACHE_TTL_MS });
    }
    return [];
  }

  const rawProviders = [
    ...(inRegion.flatrate || []),
    ...(inRegion.free || []),
    ...(inRegion.ads || []),
  ];
  const unique: string[] = [];
  for (const p of rawProviders) {
    const name = normalizeProviderName(String(p.provider_name || ""));
    if (name && !unique.includes(name)) {
      unique.push(name);
    }
  }
  const sliced = unique.slice(0, 4);
  if (!fetchImpl) {
    if (providerCache.size >= MAX_PROVIDER_CACHE_ENTRIES) {
      const oldest = providerCache.keys().next().value;
      if (oldest !== undefined) providerCache.delete(oldest);
    }
    providerCache.set(tmdbId, { value: sliced, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return sliced;
}

async function fetchCandidateDirector(
  tmdbId: number,
  apiKey: string,
  fetchImpl?: FetchLike
): Promise<string> {
  if (!fetchImpl) {
    const cached = directorCache.get(tmdbId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }
  const data = await fetchTmdbJson<{
    crew?: Array<{ name?: string; job?: string }>;
  }>(`/movie/${tmdbId}/credits`, {}, apiKey, fetchImpl, PROVIDER_FETCH_TIMEOUT_MS);
  const dirs = (data?.crew || [])
    .filter((c) => c.job === "Director" && c.name)
    .map((c) => String(c.name || "").trim())
    .filter(Boolean)
    .slice(0, 2);
  const value = dirs.join(", ");
  if (!fetchImpl && data) {
    if (directorCache.size >= MAX_PROVIDER_CACHE_ENTRIES) {
      const oldest = directorCache.keys().next().value;
      if (oldest !== undefined) directorCache.delete(oldest);
    }
    directorCache.set(tmdbId, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return value;
}

function mapGenres(raw: TmdbRawMovie): { genres: string[]; genreIds: number[] } {
  if (Array.isArray(raw.genres) && raw.genres.length > 0) {
    const genres = raw.genres.map((g) => String(g.name || "")).filter(Boolean);
    const genreIds = raw.genres
      .map((g) => Number(g.id))
      .filter((id) => Number.isInteger(id) && id > 0);
    return { genres, genreIds };
  }
  const genreIds = (raw.genre_ids || []).filter((id) => Number.isInteger(id) && id > 0);
  const genres = genreIds.map((id) => TMDB_GENRE_MAP[id]).filter((g): g is string => Boolean(g));
  return { genres, genreIds };
}

function isEligibleTmdbMovie(
  raw: TmdbRawMovie,
  todayIso: string,
  allowLowVotes = false,
  minReleaseYear: number = MIN_RELEASE_YEAR
): boolean {
  if (!raw || raw.adult === true) return false;
  if (!Number.isInteger(raw.id) || (raw.id ?? 0) <= 0) return false;
  const title = String(raw.title || "").trim();
  if (!title) return false;
  const releaseDate = String(raw.release_date || "").trim();
  if (!releaseDate || releaseDate.length < 4) return false;
  const yearNum = Number.parseInt(releaseDate.slice(0, 4), 10);
  if (!Number.isFinite(yearNum) || yearNum < minReleaseYear) return false;
  if (releaseDate > todayIso) return false;
  const voteCount = Number(raw.vote_count ?? 0);
  if (!allowLowVotes && voteCount < 20) return false;
  return true;
}

interface CandidateEnrichment {
  platforms: string[];
  director: string;
  cast: string;
  runtime: number | null;
  keywords: string[];
}

const candidateEnrichCache = new Map<number, CacheEntry<CandidateEnrichment>>();

async function fetchCandidateEnrichment(
  tmdbId: number,
  apiKey: string,
  fetchImpl?: FetchLike,
  needCredits = true
): Promise<CandidateEnrichment> {
  if (!fetchImpl) {
    const cached = candidateEnrichCache.get(tmdbId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  // Single combined TMDB request cuts 2x calls (watch/providers + credits) down to 1x and also hydrates runtime, cast & keywords
  const append = needCredits ? "credits,watch/providers,keywords" : "watch/providers,keywords";
  const detail = await fetchTmdbJson<{
    runtime?: number | null;
    credits?: {
      cast?: Array<{ name?: string; order?: number }>;
      crew?: Array<{ name?: string; job?: string }>;
    };
    keywords?: { keywords?: Array<{ name?: string }> };
    "watch/providers"?: {
      results?: {
        IN?: {
          flatrate?: Array<{ provider_name?: string }>;
          free?: Array<{ provider_name?: string }>;
          ads?: Array<{ provider_name?: string }>;
        };
      };
    };
  }>(
    `/movie/${tmdbId}`,
    { append_to_response: append, language: "en-US" },
    apiKey,
    fetchImpl,
    PROVIDER_FETCH_TIMEOUT_MS
  );

  let platforms: string[] = [];
  let director = "";
  let cast = "";
  let runtime: number | null = null;
  let keywords: string[] = [];

  if (detail && "watch/providers" in detail) {
    const inRegion = detail["watch/providers"]?.results?.IN;
    if (inRegion) {
      const rawProviders = [
        ...(inRegion.flatrate || []),
        ...(inRegion.free || []),
        ...(inRegion.ads || []),
      ];
      for (const p of rawProviders) {
        const name = normalizeProviderName(String(p.provider_name || ""));
        if (name && !platforms.includes(name)) platforms.push(name);
      }
      platforms = platforms.slice(0, 4);
    }
  } else {
    platforms = await fetchIndiaWatchProviders(tmdbId, apiKey, fetchImpl);
  }

  if (detail && ("credits" in detail || typeof detail.runtime === "number" || "keywords" in detail)) {
    if (needCredits && detail.credits) {
      director = (detail.credits.crew || [])
        .filter((c) => c.job === "Director" && c.name)
        .map((c) => String(c.name || "").trim())
        .filter(Boolean)
        .slice(0, 2)
        .join(", ");
      cast = (detail.credits.cast || [])
        .slice(0, 5)
        .map((c) => String(c.name || "").trim())
        .filter(Boolean)
        .join(", ");
    }
    if (typeof detail.runtime === "number" && detail.runtime > 0) {
      runtime = detail.runtime;
    }
    if (detail.keywords?.keywords) {
      keywords = detail.keywords.keywords
        .map((k) => String(k.name || "").trim())
        .filter((k) => k.length >= 3)
        .slice(0, 8);
    }
  } else if (needCredits) {
    director = await fetchCandidateDirector(tmdbId, apiKey, fetchImpl);
  }

  const enriched: CandidateEnrichment = { platforms, director, cast, runtime, keywords };
  if (!fetchImpl && detail) {
    if (candidateEnrichCache.size >= MAX_PROVIDER_CACHE_ENTRIES) {
      const oldest = candidateEnrichCache.keys().next().value;
      if (oldest !== undefined) candidateEnrichCache.delete(oldest);
    }
    candidateEnrichCache.set(tmdbId, { value: enriched, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return enriched;
}

export function normalizeTmdbRawToMovie(
  raw: TmdbRawMovie,
  options?: {
    platforms?: string[];
    collectionId?: number | null;
    collectionName?: string | null;
    director?: string;
    cast?: string;
    why?: string;
  }
): Movie {
  const { genres, genreIds } = mapGenres(raw);
  const releaseDate = String(raw.release_date || "").trim();
  const year = releaseDate.slice(0, 4);
  const voteAvg = Number(raw.vote_average ?? 0);
  const voteCount = Number(raw.vote_count ?? 0);
  const scoreNum = voteAvg > 0 ? Number(voteAvg.toFixed(1)) : 0;
  // Bayesian quality shrunk toward 6.6 prior with m=200 votes
  const bayesian =
    voteAvg > 0
      ? Number((((voteCount / (voteCount + 200)) * voteAvg + (200 / (voteCount + 200)) * 6.6) / 10).toFixed(3))
      : 0.6;
  const langCode = String(raw.original_language || "en").trim().toLowerCase().slice(0, 5) || "en";
  const platforms = options?.platforms ?? [];
  const posterPath =
    typeof raw.poster_path === "string" && raw.poster_path.startsWith("/")
      ? `${TMDB_POSTER_BASE}${raw.poster_path}`
      : undefined;
  const backdropPath =
    typeof raw.backdrop_path === "string" && raw.backdrop_path.startsWith("/")
      ? `${TMDB_BACKDROP_BASE}${raw.backdrop_path}`
      : undefined;

  return {
    id: Number(raw.id),
    title: String(raw.title || "").trim(),
    original_title: raw.original_title ? String(raw.original_title).trim() : undefined,
    release_date: releaseDate || undefined,
    year,
    is_released: true,
    score: scoreNum > 0 ? scoreNum.toFixed(1) : "",
    score_num: scoreNum > 0 ? scoreNum : undefined,
    bayesian_quality: bayesian,
    vote_count: voteCount,
    runtime: typeof raw.runtime === "number" && raw.runtime > 0 ? raw.runtime : null,
    lang_code: langCode,
    original_language: langCode,
    media_type: "movie",
    genres,
    genre_ids: genreIds,
    moods: [],
    categories: platforms.length > 0 ? ["Global Recommendations"] : ["Global Pick · Not on Indian OTT"],
    platforms,
    is_ott_available: platforms.length > 0,
    collection_id: options?.collectionId ?? null,
    collection_name: options?.collectionName ?? null,
    director: options?.director || "",
    cast: options?.cast || "",
    overview: String(raw.overview || "").trim(),
    why:
      options?.why ||
      (platforms.length > 0
        ? `Streaming in India on ${platforms[0]}`
        : "Global pick · Not currently on Indian OTT"),
    poster_url: posterPath,
    backdrop_url: backdropPath,
    actions: [],
    social: {},
    classifier: {},
  };
}

export async function fetchGlobalSimilarMovies(params: {
  tmdbId: number;
  mode?: SimilarMatchMode;
  limit?: number;
  allowPre2000?: boolean;
  fetchImpl?: FetchLike;
}): Promise<GlobalSimilarResult> {
  const apiKey = getTmdbKey();
  if (!apiKey) {
    return { ok: true, globalEnabled: false, items: [] };
  }

  const mode: SimilarMatchMode = params.mode || "all";
  const limit = Math.max(4, Math.min(24, params.limit ?? 16));
  const minReleaseYear = params.allowPre2000 ? 1950 : MIN_RELEASE_YEAR;
  const cacheKey = `${params.tmdbId}:${mode}:${limit}:${minReleaseYear}`;
  const cached = similarCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.value, cached: true };
  }

  // Distributed L2 cache check (Upstash Redis / Neon) on serverless cold starts
  if (!params.fetchImpl) {
    const remoteCached = await distributedGetJson<GlobalSimilarResult>(`gsim:${cacheKey}`).catch(() => null);
    if (remoteCached && remoteCached.ok && Array.isArray(remoteCached.items)) {
      similarCache.set(cacheKey, { value: remoteCached, expiresAt: Date.now() + CACHE_TTL_MS });
      return { ...remoteCached, cached: true };
    }
  }

  // Coalesce concurrent requests for the same anchor+mode+limit so TMDB is only queried once
  const existingInFlight = inFlightSimilar.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const work = (async (): Promise<GlobalSimilarResult> => {
  const todayIso = todayIsoInIst();
  const detail = await fetchTmdbJson<TmdbDetailResponse>(
    `/movie/${params.tmdbId}`,
    { append_to_response: "credits,keywords,recommendations,similar", language: "en-US" },
    apiKey,
    params.fetchImpl
  );

  if (!detail || !Number.isInteger(detail.id)) {
    return { ok: false, globalEnabled: true, items: [] };
  }

  const anchorGenres = new Set(mapGenres(detail).genreIds);
  const anchorYear = Number.parseInt(String(detail.release_date || "").slice(0, 4), 10) || 2020;
  const anchorLang = String(detail.original_language || "en").toLowerCase();
  const collectionId = detail.belongs_to_collection?.id ?? null;
  const collectionName = detail.belongs_to_collection?.name ?? null;
  const directorCrew = (detail.credits?.crew || []).find((c) => c.job === "Director");
  const leadCast = (detail.credits?.cast || []).slice(0, 2);
  // Precompile word-boundary keyword matchers from TMDB detail.keywords for precision thematic scoring
  const anchorKeywordMatchers: Array<{ label: string; re: RegExp }> = [];
  const rawKeywords = detail.keywords?.keywords || [];
  for (let i = 0; i < rawKeywords.length && anchorKeywordMatchers.length < 14; i++) {
    const kw = String(rawKeywords[i]?.name || "").trim().toLowerCase();
    if (kw.length >= 4 && kw.length <= 36) {
      anchorKeywordMatchers.push({
        label: titleCaseKeyword(kw),
        re: new RegExp(`(?<!\\w)${escapeRegexLiteral(kw)}(?!\\w)`, "i"),
      });
    }
  }

  // Parallel enrichment: collection peers + director/cast filmography when relevant
  const [collectionRes, directorCredits, leadActorCredits] = await Promise.all([
    collectionId
      ? fetchTmdbJson<{ parts?: TmdbRawMovie[] }>(
          `/collection/${collectionId}`,
          { language: "en-US" },
          apiKey,
          params.fetchImpl
        )
      : Promise.resolve(null),
    directorCrew?.id && (mode === "all" || mode === "director" || mode === "vibe")
      ? fetchTmdbJson<{ crew?: Array<TmdbRawMovie & { job?: string }> }>(
          `/person/${directorCrew.id}/movie_credits`,
          { language: "en-US" },
          apiKey,
          params.fetchImpl
        )
      : Promise.resolve(null),
    leadCast[0]?.id && (mode === "all" || mode === "cast")
      ? fetchTmdbJson<{ cast?: TmdbRawMovie[] }>(
          `/person/${leadCast[0].id}/movie_credits`,
          { language: "en-US" },
          apiKey,
          params.fetchImpl
        )
      : Promise.resolve(null),
  ]);

  interface ScoredCandidate {
    raw: TmdbRawMovie;
    score: number;
    fromCollection: boolean;
    fromRecs: boolean;
    fromSimilar: boolean;
    fromDirector: boolean;
    fromLeadCast: boolean;
    sharedGenreCount: number;
  }

  const candidates = new Map<number, ScoredCandidate>();
  const upsert = (
    raw: TmdbRawMovie,
    source: "collection" | "recs" | "similar" | "director" | "cast",
    rankIdx: number
  ) => {
    const id = Number(raw.id);
    if (!Number.isInteger(id) || id <= 0 || id === params.tmdbId) return;
    if (!isEligibleTmdbMovie(raw, todayIso, source === "collection", minReleaseYear)) return;

    const existing = candidates.get(id);
    const { genreIds } = mapGenres(raw);
    const sharedGenreCount = genreIds.filter((g) => anchorGenres.has(g)).length;
    const rankWeight = Math.max(0.2, 1 - rankIdx * 0.03);

    const entry: ScoredCandidate = existing || {
      raw,
      score: 0,
      fromCollection: false,
      fromRecs: false,
      fromSimilar: false,
      fromDirector: false,
      fromLeadCast: false,
      sharedGenreCount,
    };

    if (source === "collection") {
      entry.fromCollection = true;
      entry.score += mode === "franchise" ? 20 : 12;
    } else if (source === "recs") {
      entry.fromRecs = true;
      entry.score += 6.2 * rankWeight;
    } else if (source === "similar") {
      entry.fromSimilar = true;
      entry.score += 4.5 * rankWeight;
    } else if (source === "director") {
      entry.fromDirector = true;
      entry.score += mode === "director" ? 15 * rankWeight : 4.2 * rankWeight;
    } else if (source === "cast") {
      entry.fromLeadCast = true;
      entry.score += mode === "cast" ? 13 * rankWeight : 3.2 * rankWeight;
    }

    candidates.set(id, entry);
  };

  (collectionRes?.parts || []).forEach((m, i) => upsert(m, "collection", i));
  (detail.recommendations?.results || []).slice(0, 20).forEach((m, i) => upsert(m, "recs", i));
  (detail.similar?.results || []).slice(0, 20).forEach((m, i) => upsert(m, "similar", i));
  (directorCredits?.crew || [])
    .filter((c) => c.job === "Director")
    .sort((a, b) => Number(b.popularity ?? 0) - Number(a.popularity ?? 0))
    .slice(0, 12)
    .forEach((m, i) => upsert(m, "director", i));
  (leadActorCredits?.cast || [])
    .sort((a, b) => Number(b.popularity ?? 0) - Number(a.popularity ?? 0))
    .slice(0, 12)
    .forEach((m, i) => upsert(m, "cast", i));

  // Filter & finalize multi-signal scores (NO penalty for non-India-OTT availability!)
  const ranked: Array<{
    cand: ScoredCandidate;
    finalScore: number;
    reason: string;
    matchedKeywords: string[];
    sharedGenreNames: string[];
    sameEra: boolean;
    sameLanguage: boolean;
  }> = [];
  for (const cand of candidates.values()) {
    const yearNum = Number.parseInt(String(cand.raw.release_date || "").slice(0, 4), 10) || 2020;
    const yearGap = Math.abs(yearNum - anchorYear);
    const candLang = String(cand.raw.original_language || "en").toLowerCase();
    const voteAvg = Number(cand.raw.vote_average ?? 0);
    const voteCount = Number(cand.raw.vote_count ?? 0);

    // Mode-specific filters so every tab stays accurate
    if (mode === "franchise" && !cand.fromCollection) continue;
    if (mode === "director" && !cand.fromDirector) continue;
    if (mode === "cast" && !cand.fromLeadCast) continue;
    if (mode === "timeline" && yearGap > 3) continue;
    if (mode === "era" && (yearGap > 4 || candLang !== anchorLang)) continue;
    if (mode === "genre" && cand.sharedGenreCount === 0) continue;

    // Consensus bonus when TMDB Recommendations AND Similar both agree
    const consensusBoost = cand.fromRecs && cand.fromSimilar ? 3.5 : 0;
    const genreBoost = Math.min(4.2, cand.sharedGenreCount * 1.4);
    // Thematic keyword match against candidate title/overview using precompiled word-boundary regexes
    let matchedKeywordLabel = "";
    const matchedKeywords: string[] = [];
    if (anchorKeywordMatchers.length > 0) {
      const candText = `${cand.raw.title || ""} ${cand.raw.overview || ""}`;
      for (let k = 0; k < anchorKeywordMatchers.length; k++) {
        if (anchorKeywordMatchers[k].re.test(candText)) {
          if (!matchedKeywordLabel) matchedKeywordLabel = anchorKeywordMatchers[k].label;
          matchedKeywords.push(anchorKeywordMatchers[k].label);
          if (matchedKeywords.length >= 4) break;
        }
      }
    }
    const keywordBoost = matchedKeywords.length > 0 ? Math.min(2.6, matchedKeywords.length * 1.15) : 0;
    const qualityBoost =
      voteAvg >= 7.5 && voteCount >= 200
        ? 2.2
        : voteAvg >= 6.8 && voteCount >= 80
          ? 1.3
          : voteAvg >= 6.0
            ? 0.5
            : -0.6;
    const eraBoost = yearGap <= 3 ? 1.1 : yearGap <= 7 ? 0.45 : 0;
    // Slight preference for same language only when not explicitly exploring globally, but never penalize international cinema
    const langBoost = candLang === anchorLang ? 0.5 : 0.25;

    const finalScore = Number(
      (cand.score + consensusBoost + genreBoost + keywordBoost + qualityBoost + eraBoost + langBoost).toFixed(3)
    );

    const { genres, genreIds } = mapGenres(cand.raw);
    const sharedGenreNames = genreIds
      .filter((gid) => anchorGenres.has(gid))
      .map((gid) => TMDB_GENRE_MAP[gid])
      .filter((name): name is string => Boolean(name));

    let reason = "";
    if (cand.fromCollection) {
      reason = collectionName ? `Same Franchise · ${collectionName}` : "Same Franchise";
    } else if (cand.fromDirector && directorCrew?.name) {
      reason = `Same Director · ${directorCrew.name}`;
    } else if (cand.fromLeadCast && leadCast[0]?.name) {
      reason = `Starring ${leadCast[0].name}`;
    } else if (matchedKeywordLabel && genres.length > 0) {
      reason = `${matchedKeywordLabel} · ${genres[0]} Match`;
    } else if (cand.fromRecs && cand.fromSimilar && genres.length > 0) {
      reason = `Strong Match · ${genres.slice(0, 2).join(" & ")}`;
    } else if (genres.length > 0) {
      reason = `${genres.slice(0, 2).join(" · ")} Match`;
    } else {
      reason = "Global Cinema Match";
    }

    ranked.push({
      cand,
      finalScore,
      reason,
      matchedKeywords,
      sharedGenreNames,
      sameEra: yearGap <= 4,
      sameLanguage: candLang === anchorLang,
    });
  }

  ranked.sort((a, b) => b.finalScore - a.finalScore);
  const topSlice = ranked.slice(0, limit);

  // Hydrate Indian watch providers + director + cast + runtime + keywords in 1 combined TMDB call per candidate
  const enrichments = await Promise.all(
    topSlice.map((entry, idx) =>
      fetchCandidateEnrichment(
        Number(entry.cand.raw.id),
        apiKey,
        params.fetchImpl,
        idx < 12 && !entry.cand.fromDirector
      )
    )
  );

  const maxScore = topSlice[0]?.finalScore || 1;
  const items: GlobalSimilarItem[] = topSlice.map((entry, idx) => {
    const enrich = enrichments[idx];
    const platforms = enrich?.platforms || [];
    const candidateDirector =
      enrich?.director || (entry.cand.fromDirector ? directorCrew?.name || "" : "");
    const candidateCast =
      enrich?.cast || (entry.cand.fromLeadCast ? leadCast[0]?.name || "" : "");
    const indiaAvailable = platforms.length > 0;
    const rawPct = entry.cand.fromCollection
      ? 96 - Math.min(6, idx)
      : Math.round(70 + Math.min(1, entry.finalScore / Math.max(maxScore, 12)) * 25);
    const matchPct = Math.max(62, Math.min(98, rawPct));
    const rawWithRuntime =
      enrich?.runtime && !entry.cand.raw.runtime
        ? { ...entry.cand.raw, runtime: enrich.runtime }
        : entry.cand.raw;
    const movie = normalizeTmdbRawToMovie(rawWithRuntime, {
      platforms,
      collectionId: entry.cand.fromCollection ? collectionId : null,
      collectionName: entry.cand.fromCollection ? collectionName : null,
      director: candidateDirector,
      cast: candidateCast,
      why: entry.reason,
    });
    const mergedKeywords = Array.from(
      new Set([...(entry.matchedKeywords || []), ...(enrich?.keywords || [])])
    ).slice(0, 8);
    if (mergedKeywords.length > 0 && (!movie.keywords || movie.keywords.length === 0)) {
      movie.keywords = mergedKeywords;
    }

    const signals: string[] = [];
    if (entry.cand.fromCollection) signals.push(collectionName || "Same Franchise");
    if (entry.cand.fromDirector && directorCrew?.name) signals.push(`Same Director · ${directorCrew.name}`);
    if (entry.cand.fromLeadCast && leadCast[0]?.name) signals.push(`Shared Cast · ${leadCast[0].name}`);
    if (entry.cand.fromRecs && entry.cand.fromSimilar) signals.push("TMDB Dual Consensus");
    if (entry.matchedKeywords.length > 0) signals.push(`Themes: ${entry.matchedKeywords.slice(0, 2).join(", ")}`);
    if (entry.sharedGenreNames.length > 0) signals.push(entry.sharedGenreNames.slice(0, 2).join(" & "));

    const matchBreakdown: SimilarMatchBreakdown = {
      sharedGenres: entry.sharedGenreNames,
      sharedMoods: [],
      sharedCast: entry.cand.fromLeadCast && leadCast[0]?.name ? [leadCast[0].name] : [],
      sharedDirector: entry.cand.fromDirector && directorCrew?.name ? directorCrew.name : null,
      sharedKeywords: entry.matchedKeywords,
      plotSimilarityPct: entry.cand.fromRecs && entry.cand.fromSimilar ? 84 : entry.matchedKeywords.length > 0 ? 74 : 58,
      sameFranchise: entry.cand.fromCollection,
      sameEra: entry.sameEra,
      sameLanguage: entry.sameLanguage,
      tasteAligned: false,
      signals: signals.slice(0, 4),
    };

    return {
      movie,
      score: entry.finalScore,
      matchPct,
      reason: entry.reason,
      indiaAvailable,
      isGlobalExpansion: true,
      collectionMatch: entry.cand.fromCollection,
      matchBreakdown,
    };
  });

  const anchorGenresList = mapGenres(detail).genres;
  const anchorMeta: GlobalAnchorMeta = {
    director: directorCrew?.name || "",
    cast: (detail.credits?.cast || [])
      .slice(0, 6)
      .map((c) => c.name)
      .filter((n): n is string => Boolean(n))
      .join(", "),
    runtime: typeof detail.runtime === "number" && detail.runtime > 0 ? detail.runtime : null,
    release_date: detail.release_date || "",
    vote_count: Number(detail.vote_count ?? 0) || 0,
    score_num: Number(detail.vote_average ?? 0) || 0,
    overview: detail.overview || "",
    genres: anchorGenresList,
    keywords: anchorKeywordMatchers.map((k) => k.label).slice(0, 8),
    collectionName,
  };

  const result: GlobalSimilarResult = {
    ok: true,
    globalEnabled: true,
    collectionName,
    anchorMeta,
    items,
  };

  if (similarCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = similarCache.keys().next().value;
    if (oldest) similarCache.delete(oldest);
  }
  similarCache.set(cacheKey, { value: result, expiresAt: Date.now() + CACHE_TTL_MS });
  if (!params.fetchImpl) {
    void distributedPutJson(`gsim:${cacheKey}`, result, CACHE_TTL_MS).catch(() => {});
  }
  return result;
  })();

  inFlightSimilar.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inFlightSimilar.delete(cacheKey);
  }
}

export async function searchGlobalTmdbMovies(params: {
  query: string;
  limit?: number;
  fetchImpl?: FetchLike;
}): Promise<{ ok: boolean; globalEnabled: boolean; movies: Movie[] }> {
  const apiKey = getTmdbKey();
  if (!apiKey) {
    return { ok: true, globalEnabled: false, movies: [] };
  }
  const cleanQuery = params.query.trim().slice(0, 100);
  if (cleanQuery.length < 2) {
    return { ok: true, globalEnabled: true, movies: [] };
  }

  const limit = Math.max(2, Math.min(12, params.limit ?? 8));
  const cacheKey = `${cleanQuery.toLowerCase()}:${limit}`;
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ok: true, globalEnabled: true, movies: cached.value };
  }

  const existingInFlight = inFlightSearch.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const work = (async () => {
    const todayIso = todayIsoInIst();
    const data = await fetchTmdbJson<{ results?: TmdbRawMovie[] }>(
      "/search/movie",
      { query: cleanQuery, include_adult: "false", language: "en-US", page: "1" },
      apiKey,
      params.fetchImpl
    );

    const eligible = (data?.results || [])
      .filter((m) => isEligibleTmdbMovie(m, todayIso, false))
      .slice(0, limit);

    const providerLists = await Promise.all(
      eligible.map((m) => fetchIndiaWatchProviders(Number(m.id), apiKey, params.fetchImpl))
    );

    const movies = eligible.map((m, idx) =>
      normalizeTmdbRawToMovie(m, { platforms: providerLists[idx] || [] })
    );

    if (searchCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = searchCache.keys().next().value;
      if (oldest) searchCache.delete(oldest);
    }
    searchCache.set(cacheKey, { value: movies, expiresAt: Date.now() + CACHE_TTL_MS });

    return { ok: true, globalEnabled: true, movies };
  })();

  inFlightSearch.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inFlightSearch.delete(cacheKey);
  }
}
