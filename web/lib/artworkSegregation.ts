/**
 * Apple TV 5-Tier Artwork Segregation & Pre-Indexed Catalog Metadata.
 *
 * Artwork Tiers:
 * 1. hero_backdrop   (16:9 widescreen, w1280 desktop/TV, w780 mobile/tablet, focal center 22%)
 * 2. still_frame     (16:9 text-free scene still for Continue Watching; ambient pillarbox fallback)
 * 3. theatrical_poster (2:3 vertical poster for Discovery shelves, w500 desktop/TV, w342 mobile)
 * 4. chart_poster    (2:3 vertical poster paired with editorial rank numeral for Top Charts)
 * 5. identity_tile   (1:1 avatar / 16:9 category tile)
 */

import {
  assessIndianOttAvailability,
  assessMovieQualityAndOutliers,
  computeCatalogQualityStats,
  type MovieQualityAssessment,
} from "./outlierDetector";
import type { Movie } from "./types";

export type ArtworkTier =
  | "hero_backdrop"
  | "still_frame"
  | "theatrical_poster"
  | "chart_poster"
  | "identity_tile";

const ALLOWED_IMAGE_HOSTS = new Set([
  "image.tmdb.org",
  "images.tmdb.org",
  "m.media-amazon.com",
  "img.youtube.com",
  "i.ytimg.com",
]);

export function sanitizeImageUrl(url?: string | null): string | null {
  if (!url || typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (!ALLOWED_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Rewrites TMDB image URLs cleanly to the exact resolution bucket required by the Apple TV
 * artwork tier & device density, preventing mobile over-downloading and TV blurriness.
 */
export function selectTmdbImageWidth(
  url: string | null | undefined,
  tier: ArtworkTier,
  isCompactViewport = false
): string | null {
  const safe = sanitizeImageUrl(url);
  if (!safe) return null;
  if (!safe.includes("image.tmdb.org/t/p/")) return safe;

  const targetWidth =
    tier === "hero_backdrop"
      ? isCompactViewport
        ? "w780"
        : "w1280"
      : tier === "still_frame"
        ? isCompactViewport
          ? "w500"
          : "w780"
        : isCompactViewport
          ? "w342"
          : "w500";

  return safe.replace(/\/t\/p\/(w\d+|original)\//, `/t/p/${targetWidth}/`);
}

export interface SegregatedArtwork {
  src: string | null;
  fallbackSrc: string | null;
  aspectClass: string;
  objectPosition: string;
  needsPillarbox: boolean;
  tier: ArtworkTier;
}

/**
 * Resolves the exact artwork asset, framing, and aspect-mismatch fallback for a given movie & tier.
 * Never stretches a 2:3 vertical poster into a 16:9 Still Frame slot (flags needsPillarbox instead).
 */
export function resolveMovieArtwork(
  movie: Movie,
  tier: ArtworkTier,
  isCompactViewport = false
): SegregatedArtwork {
  const safeBackdrop = sanitizeImageUrl(movie.backdrop_url);
  const safePoster = sanitizeImageUrl(movie.poster_url);

  if (tier === "hero_backdrop") {
    const src = selectTmdbImageWidth(safeBackdrop || safePoster, "hero_backdrop", isCompactViewport);
    return {
      src,
      fallbackSrc: selectTmdbImageWidth(safePoster, "theatrical_poster", isCompactViewport),
      aspectClass: "aspect-video",
      objectPosition: safeBackdrop ? "object-[center_22%]" : "object-[center_18%]",
      needsPillarbox: !safeBackdrop && Boolean(safePoster),
      tier,
    };
  }

  if (tier === "still_frame") {
    if (safeBackdrop) {
      return {
        src: selectTmdbImageWidth(safeBackdrop, "still_frame", isCompactViewport),
        fallbackSrc: selectTmdbImageWidth(safePoster, "theatrical_poster", isCompactViewport),
        aspectClass: "aspect-video",
        objectPosition: "object-[center_24%]",
        needsPillarbox: false,
        tier,
      };
    }
    return {
      src: selectTmdbImageWidth(safePoster, "theatrical_poster", isCompactViewport),
      fallbackSrc: null,
      aspectClass: "aspect-video",
      objectPosition: "object-center",
      needsPillarbox: Boolean(safePoster),
      tier,
    };
  }

  // theatrical_poster & chart_poster (strict 2:3 vertical poster art)
  const posterSrc = selectTmdbImageWidth(safePoster || safeBackdrop, tier, isCompactViewport);
  return {
    src: posterSrc,
    fallbackSrc: selectTmdbImageWidth(safeBackdrop, "still_frame", isCompactViewport),
    aspectClass: "aspect-[2/3]",
    objectPosition: "object-cover object-center",
    needsPillarbox: false,
    tier,
  };
}

export function getOriginalLanguage(movie: Movie): string {
  return String(movie.original_language || movie.lang_code || "").trim().toLowerCase();
}

export function getAudioLanguages(movie: Movie): string[] {
  const orig = getOriginalLanguage(movie);
  const langs = new Set<string>();
  if (orig) langs.add(orig);
  const rawAudio = [
    ...(Array.isArray(movie.audio_languages) ? movie.audio_languages : []),
    ...(Array.isArray(movie.audio_langs) ? movie.audio_langs : []),
  ];
  for (const lang of rawAudio) {
    const clean = String(lang || "").trim().toLowerCase();
    if (clean) langs.add(clean);
  }
  if (movie.dub_lang) {
    const dl = String(movie.dub_lang).trim().toLowerCase();
    if (dl) langs.add(dl);
  }
  if ((movie.is_dub || movie.is_dubbed || (movie.categories || []).includes("telugu_dubbed")) && orig !== "te") {
    langs.add("te");
  }
  return Array.from(langs).sort();
}

export function isDubbedMovie(movie: Movie): boolean {
  const orig = getOriginalLanguage(movie);
  const audio = getAudioLanguages(movie);
  if (typeof movie.is_dubbed === "boolean") {
    if (movie.is_dubbed) return true;
  }
  if (Boolean(movie.is_dub) || (movie.categories || []).includes("telugu_dubbed")) {
    return true;
  }
  return audio.some((lang) => lang !== orig);
}

export function isDubbedIntoTelugu(movie: Movie): boolean {
  const orig = getOriginalLanguage(movie);
  if (!orig || orig === "te") return false;
  const audio = getAudioLanguages(movie);
  return (
    audio.includes("te") ||
    movie.dub_lang === "te" ||
    (movie.categories || []).includes("telugu_dubbed") ||
    (Boolean(movie.is_dub || movie.is_dubbed) && (orig === "ml" || orig === "ta"))
  );
}

export function formatDubbedLabel(movie: Movie): string | null {
  const orig = getOriginalLanguage(movie);
  const isTeluguDub = isDubbedIntoTelugu(movie);

  if (isTeluguDub && orig === "ml") return "Malayalam · Telugu Dub";
  if (isTeluguDub && orig === "ta") return "Tamil · Telugu Dub";
  if (isTeluguDub) return "Telugu Dub";
  return null;
}

export function isMalayalamTeluguDub(movie: Movie): boolean {
  return getOriginalLanguage(movie) === "ml" && isDubbedIntoTelugu(movie);
}

export function isTamilTeluguDub(movie: Movie): boolean {
  return getOriginalLanguage(movie) === "ta" && isDubbedIntoTelugu(movie);
}

export function isAnySouthTeluguDub(movie: Movie): boolean {
  return isMalayalamTeluguDub(movie) || isTamilTeluguDub(movie);
}

/**
 * Telugu view includes original Telugu titles + Malayalam- and Tamil-dubbed-into-Telugu titles.
 */
export function isTeluguCatalogEligible(movie: Movie): boolean {
  const orig = getOriginalLanguage(movie);
  if (orig === "te") return true;
  return isMalayalamTeluguDub(movie) || isTamilTeluguDub(movie) || isDubbedIntoTelugu(movie);
}

/**
 * Hard language scoping rule:
 * - Malayalam movies dubbed in Telugu MUST appear ONLY when Telugu ("te") is selected.
 * - Hindi ("hi") view shows strictly original Hindi movies.
 * - English ("en") view shows strictly original English movies.
 * - Telugu ("te") view shows original Telugu + Malayalam/Tamil dubbed into Telugu.
 */
export function matchesLanguageSelection(
  movie: Movie,
  activeLang: "all" | "te" | "hi" | "en"
): boolean {
  if (activeLang === "te") {
    return isTeluguCatalogEligible(movie);
  }
  if (isMalayalamTeluguDub(movie)) {
    return false;
  }
  if (activeLang === "all") {
    return true;
  }
  const orig = getOriginalLanguage(movie);
  return orig === activeLang && !isDubbedIntoTelugu(movie);
}

export interface MovieDerivedEntry {
  quality: MovieQualityAssessment;
  availableInIndia: boolean;
  primaryOtt: string | null;
  availabilityMessage: string;
  dubLabel: string | null;
  runtimeLabel: string | null;
}

/**
 * Pre-computes quality heuristics, Indian OTT availability, and dubbed captions ONCE per catalog
 * load so sorting, filtering, and 60fps rail scrolling never re-run expensive heuristics per frame.
 */
export function buildMovieDerivedIndex(movies: Movie[]): Map<number, MovieDerivedEntry> {
  const map = new Map<number, MovieDerivedEntry>();
  const stats = computeCatalogQualityStats(movies);
  for (const movie of movies) {
    const quality = assessMovieQualityAndOutliers(movie, stats);
    const ott = assessIndianOttAvailability(movie);
    const runtime = movie.runtime && movie.runtime > 0 ? movie.runtime : null;
    const runtimeLabel = runtime
      ? runtime >= 60
        ? `${Math.floor(runtime / 60)}h ${runtime % 60}m`
        : `${runtime}m`
      : null;

    map.set(movie.id, {
      quality,
      availableInIndia: ott.availableInIndia,
      primaryOtt: ott.primaryShortLabel,
      availabilityMessage: ott.availabilityMessage,
      dubLabel: formatDubbedLabel(movie),
      runtimeLabel,
    });
  }
  return map;
}
