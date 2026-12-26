/**
 * Builds Movie / CustomMovieItem records for movies identified via TMDB that are not
 * present in the local catalog. Stored in profile.customItems (source: "social_share_tmdb")
 * so My List can render them across reloads and cloud sync.
 */

import type { CanonicalTmdbMatch } from "./shareMatcher";
import type { CustomMovieItem, Movie } from "./types";

const TMDB_GENRE_NAMES: Record<number, string> = {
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

const LANGUAGE_NAME_TO_CODE: Record<string, string> = {
  telugu: "te",
  hindi: "hi",
  english: "en",
  malayalam: "ml",
  tamil: "ta",
  kannada: "kn",
  marathi: "mr",
  bengali: "bn",
  punjabi: "pa",
  spanish: "es",
  french: "fr",
  korean: "ko",
  japanese: "ja",
  chinese: "zh",
};

export function normalizeLanguageCode(language?: string): string {
  const raw = String(language || "").trim().toLowerCase();
  if (!raw) return "en";
  if (LANGUAGE_NAME_TO_CODE[raw]) return LANGUAGE_NAME_TO_CODE[raw];
  if (/^[a-z]{2}$/.test(raw)) return raw;
  return "en";
}

export function isExternalSocialItem(item: CustomMovieItem): boolean {
  return item.source === "social_share_tmdb";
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

export function externalMovieFromCanonical(
  canonical: CanonicalTmdbMatch,
  sourceUrl?: string,
  nowMs: number = Date.now()
): { item: CustomMovieItem; movie: Movie } {
  const genres = (canonical.genreIds || [])
    .map((id) => TMDB_GENRE_NAMES[id])
    .filter((g): g is string => Boolean(g));
  const releaseDate = canonical.releaseDate || "";
  const year = canonical.year || releaseDate.slice(0, 4) || "";
  const voteAvg =
    typeof canonical.voteAverage === "number" && canonical.voteAverage > 0
      ? canonical.voteAverage
      : 0;
  const scoreNum = voteAvg > 0 ? Number(voteAvg.toFixed(1)) : undefined;
  const posterUrl = canonical.posterPath
    ? `https://image.tmdb.org/t/p/w500${canonical.posterPath}`
    : undefined;
  const today = todayIsoInIst(nowMs);

  const item: CustomMovieItem = {
    id: canonical.tmdbId,
    title: canonical.title,
    original_title: canonical.originalTitle,
    original_language: canonical.originalLanguage,
    year,
    genres,
    lang_code: normalizeLanguageCode(canonical.originalLanguage),
    added_at: nowMs,
    overview: canonical.overview,
    poster_url: posterUrl,
    score: scoreNum !== undefined ? String(scoreNum) : undefined,
    score_num: scoreNum,
    vote_count: canonical.voteCount,
    release_date: releaseDate || undefined,
    is_released: releaseDate ? releaseDate <= today : undefined,
    source: "social_share_tmdb",
    added_from_url: sourceUrl,
  };

  return { item, movie: customItemToMovie(item) };
}

export function customItemToMovie(item: CustomMovieItem): Movie {
  const langCode = item.lang_code || item.original_language || "en";
  const scoreNum = item.score_num;
  return {
    id: item.id,
    title: item.title,
    original_title: item.original_title,
    release_date: item.release_date,
    year: item.year || (item.release_date || "").slice(0, 4),
    is_released: item.release_date
      ? item.release_date <= todayIsoInIst()
      : (item.is_released ?? true),
    score: item.score || (scoreNum !== undefined ? String(scoreNum) : ""),
    score_num: scoreNum,
    bayesian_quality: scoreNum !== undefined ? Math.max(0, Math.min(1, scoreNum / 10)) : 0.5,
    vote_count: item.vote_count,
    lang_code: langCode,
    original_language: item.original_language || langCode,
    audio_languages: [langCode],
    is_dubbed: false,
    genres: Array.isArray(item.genres) ? item.genres : [],
    genre_ids: [],
    moods: [],
    categories: ["From shares"],
    taste_categories: [],
    platforms: [],
    overview: item.overview || "",
    director: "",
    cast: "",
    poster_url: item.poster_url,
    actions: [],
    social: {},
    classifier: {},
    media_type: "movie",
  };
}
