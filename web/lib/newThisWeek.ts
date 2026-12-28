/**
 * Pure, testable selection & IST freshness logic for the #1 top Home page rail:
 * "New This Week · Telugu & Dubbed".
 *
 * Guarantees:
 * - Strictly OTT-verified Indian streaming titles with valid allowlisted HTTPS actions.
 * - Strictly original Telugu movies OR verified Telugu-dubbed releases (never unrelated en/hi).
 * - Excludes movies already watched, rated, disliked, or ignored by the active user.
 * - Never stamps fake "Today" or "This Week" badges onto older fallback catalog titles.
 * - Deduplicates by TMDB ID and normalized (title, year), preferring real TMDB IDs (< 9_000_000).
 */

import { getOriginalLanguage, isDubbedIntoTelugu } from "./artworkSegregation";
import { matchPlatformFilter, resolveMovieOttActions } from "./ottPlatforms";
import { assessIndianOttAvailability } from "./outlierDetector";
import type { CatalogMeta, Movie } from "./types";

export type NewThisWeekFilter = "all" | "today" | "this_week" | "telugu" | "dubbed";
export type NewThisWeekLanguage = "all" | "te" | "hi" | "en";

export interface NewThisWeekOptions {
  /** Active Home language scope. Defaults to "te" (Telugu & Telugu-dubbed). */
  activeLang?: NewThisWeekLanguage;
  watchedIds?: Set<number>;
  ratedIds?: Set<number>;
  dislikedIds?: Set<number>;
  ignoredIds?: Set<number>;
  activePlatform?: string;
  filter?: NewThisWeekFilter;
  /** Override calendar reference date (YYYY-MM-DD in IST) for deterministic tests. */
  todayIso?: string;
  windowDays?: number;
  limit?: number;
}

export interface NewThisWeekResult {
  activeLang: NewThisWeekLanguage;
  movies: Movie[];
  allUnwatched: Movie[];
  badgesById: Record<number, string>;
  todayCount: number;
  thisWeekCount: number;
  teluguCount: number;
  dubbedCount: number;
  fallbackUsed: boolean;
  referenceDate: string;
}

export interface NewThisWeekChipSpec {
  id: NewThisWeekFilter;
  label: string;
  count: number;
}

export interface NewThisWeekRailCopy {
  title: string;
  subtitle: string;
  modalSubtitle: string;
  emptyMessage: string;
  chips: NewThisWeekChipSpec[];
}

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})/;

export function istTodayIso(now = new Date()): string {
  const istMs = now.getTime() + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

function parseIsoDayMs(raw?: string | null): number | null {
  if (!raw) return null;
  const m = String(raw).trim().match(ISO_DAY_RE);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const ms = Date.UTC(y, mo - 1, d);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return ms;
}

function parseReleaseYear(movie: Movie): number | null {
  for (const raw of [movie.release_date, movie.year]) {
    const m = String(raw || "").trim().match(/^(1[89]\d{2}|20\d{2}|2100)(?:\D|$)/);
    if (m) return Number(m[1]);
  }
  return null;
}

function normTitle(title: string): string {
  return String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/**
 * Verified Telugu-dub check aligned strictly with Python `ott_freshness.has_verified_telugu_dub`.
 */
export function isVerifiedTeluguDub(movie: Movie): boolean {
  const orig = getOriginalLanguage(movie);
  if (!orig || orig === "te") return false;
  const dubLang = String(movie.dub_lang || "").trim().toLowerCase();
  const cats = new Set(movie.categories || []);
  const audio = new Set(
    [
      ...(Array.isArray(movie.audio_langs) ? movie.audio_langs : []),
      ...(Array.isArray(movie.audio_languages) ? movie.audio_languages : []),
    ]
      .map((x) => String(x || "").trim().toLowerCase())
      .filter(Boolean)
  );
  const hasTeTag = dubLang === "te" || cats.has("telugu_dubbed") || audio.has("te");
  if (movie.is_dub && (hasTeTag || orig === "ml" || orig === "ta" || orig === "kn")) {
    return true;
  }
  if (movie.is_dubbed && hasTeTag) return true;
  if (cats.has("telugu_dubbed")) return true;
  return isDubbedIntoTelugu(movie) && hasTeTag;
}

export function isOriginalTeluguOrDub(movie: Movie): boolean {
  const orig = getOriginalLanguage(movie);
  if (orig === "te" && !movie.is_dub) return true;
  return isVerifiedTeluguDub(movie);
}

export function hasValidOttActionMapping(movie: Movie, activePlatform = "ALL"): boolean {
  if (!Array.isArray(movie.platforms) || movie.platforms.length === 0) return false;
  const ott = assessIndianOttAvailability(movie, activePlatform !== "ALL" ? activePlatform : undefined);
  if (!ott.availableInIndia) return false;
  if (Array.isArray(movie.actions) && movie.actions.length > 0) {
    const allRawHttps = movie.actions.every(
      (a) => typeof a?.launch_url === "string" && a.launch_url.trim().startsWith("https://")
    );
    if (!allRawHttps) return false;
    const resolved = resolveMovieOttActions(movie);
    return resolved.length > 0;
  }
  return true;
}

function dayDiff(todayMs: number, candidateMs: number | null): number | null {
  if (candidateMs === null || candidateMs > todayMs) return null;
  return Math.round((todayMs - candidateMs) / 86_400_000);
}

interface FreshnessFlags {
  isToday: boolean;
  isThisWeek: boolean;
  bestDateMs: number;
  bestDateIso: string;
  badge?: "Today" | "This Week";
}

function evaluateFreshness(movie: Movie, todayMs: number, windowDays: number): FreshnessFlags {
  const relMs = parseIsoDayMs(movie.release_date);
  const ottMs = parseIsoDayMs(movie.ott_first_seen_at);
  const platMs = parseIsoDayMs(movie.ott_platform_added_at);

  const relAge = dayDiff(todayMs, relMs);
  const ottAge = dayDiff(todayMs, ottMs);
  const platAge = dayDiff(todayMs, platMs);

  const isRelToday = relAge === 0;
  const isOttToday = ottAge === 0 || platAge === 0;
  const isRelWeek = relAge !== null && relAge >= 0 && relAge < windowDays;
  const isOttWeek =
    (ottAge !== null && ottAge >= 0 && ottAge < windowDays) ||
    (platAge !== null && platAge >= 0 && platAge < windowDays);

  const validDates = [relMs, ottMs, platMs].filter((ms): ms is number => ms !== null && ms <= todayMs);
  const bestDateMs = validDates.length > 0 ? Math.max(...validDates) : 0;
  const bestDateIso = bestDateMs > 0 ? new Date(bestDateMs).toISOString().slice(0, 10) : "";

  const isToday = isRelToday || isOttToday;
  const isThisWeek = isToday || isRelWeek || isOttWeek;

  return {
    isToday,
    isThisWeek,
    bestDateMs,
    bestDateIso,
    badge: isToday ? "Today" : isThisWeek ? "This Week" : undefined,
  };
}

function hasDirectAction(movie: Movie): boolean {
  return Array.isArray(movie.actions) && movie.actions.some((a) => Boolean(a?.is_direct));
}

function dedupeMovies(movies: Movie[]): Movie[] {
  const byId = new Map<number, Movie>();
  for (const m of movies) {
    if (!m || !Number.isFinite(m.id) || m.id <= 0) continue;
    if (!byId.has(m.id)) byId.set(m.id, m);
  }
  const ordered = Array.from(byId.values()).sort((a, b) => {
    const aSynth = a.id >= 9_000_000 ? 1 : 0;
    const bSynth = b.id >= 9_000_000 ? 1 : 0;
    return aSynth - bSynth || a.id - b.id;
  });

  const out: Movie[] = [];
  const seenKeys: Array<{ nt: string; yr: number }> = [];
  for (const m of ordered) {
    const nt = normTitle(m.title);
    const yr = parseReleaseYear(m) || 0;
    let isDup = false;
    if (nt && yr) {
      for (const existing of seenKeys) {
        if (existing.yr !== yr) continue;
        if (nt === existing.nt) {
          isDup = true;
          break;
        }
        if (
          m.id >= 9_000_000 &&
          nt.length >= 12 &&
          (existing.nt.startsWith(nt.slice(0, 18)) || nt.startsWith(existing.nt.slice(0, 18)))
        ) {
          isDup = true;
          break;
        }
      }
    }
    if (isDup) continue;
    out.push(m);
    if (nt && yr) seenKeys.push({ nt, yr });
  }
  return out;
}

function matchesNewThisWeekLanguage(movie: Movie, activeLang: NewThisWeekLanguage): boolean {
  if (activeLang === "te") return isOriginalTeluguOrDub(movie);
  if (activeLang === "hi") {
    return getOriginalLanguage(movie) === "hi" && !isVerifiedTeluguDub(movie);
  }
  if (activeLang === "en") {
    return getOriginalLanguage(movie) === "en" && !isVerifiedTeluguDub(movie);
  }
  return true;
}

export function getNewThisWeekRailCopy(
  activeLang: NewThisWeekLanguage,
  result: NewThisWeekResult,
  filter: NewThisWeekFilter = "all"
): NewThisWeekRailCopy {
  const titleByLang: Record<NewThisWeekLanguage, string> = {
    te: "New This Week · Telugu & Dubbed",
    hi: "New This Week · Hindi",
    en: "New This Week · English",
    all: "New This Week · All Languages",
  };
  const labelByLang: Record<NewThisWeekLanguage, string> = {
    te: "Telugu & Dubbed",
    hi: "Hindi",
    en: "English",
    all: "multi-language",
  };

  const title = titleByLang[activeLang];
  const langLabel = labelByLang[activeLang];
  const subtitle =
    result.todayCount > 0
      ? activeLang === "all"
        ? `${result.todayCount} new today · Unwatched releases streaming now`
        : `${result.todayCount} new today · Unwatched ${langLabel} releases streaming now`
      : activeLang === "all"
        ? "Latest unwatched movies streaming now"
        : `Latest unwatched ${langLabel} movies streaming now`;

  const modalSubtitle =
    activeLang === "te"
      ? "Unwatched Telugu originals & Telugu-dubbed releases streaming now"
      : activeLang === "all"
        ? "Unwatched releases streaming now across languages"
        : `Unwatched ${langLabel} releases streaming now`;

  const emptyMessage =
    filter === "today"
      ? `No new ${langLabel} releases landed today yet. Switch to All to browse the latest arrivals.`
      : filter === "dubbed"
        ? "No unwatched Telugu-dubbed releases in this window. Switch to All or Telugu to browse the latest picks."
        : "No unwatched releases match this filter right now. Switch to All to see the latest streaming picks.";

  const baseChips: NewThisWeekChipSpec[] = [
    { id: "all", label: "All", count: result.allUnwatched.length },
    { id: "today", label: "Today", count: result.todayCount },
    { id: "this_week", label: "This Week", count: result.thisWeekCount },
  ];

  const chips: NewThisWeekChipSpec[] =
    activeLang === "te" || activeLang === "all"
      ? [
          ...baseChips,
          { id: "telugu", label: "Telugu", count: result.teluguCount },
          { id: "dubbed", label: "Telugu Dubbed", count: result.dubbedCount },
        ]
      : baseChips;

  return { title, subtitle, modalSubtitle, emptyMessage, chips };
}

export function filterNewThisWeekMovies(
  catalog: Movie[],
  meta: CatalogMeta | null | undefined,
  opts: NewThisWeekOptions = {}
): NewThisWeekResult {
  const activeLang: NewThisWeekLanguage = opts.activeLang || "te";
  const windowDays = opts.windowDays ?? meta?.new_this_week_window?.window_days ?? 7;
  const limit = opts.limit ?? 30;
  const activePlatform = opts.activePlatform || "ALL";
  const rawFilter: NewThisWeekFilter = opts.filter || "all";
  const filter: NewThisWeekFilter =
    activeLang !== "te" && activeLang !== "all" && (rawFilter === "telugu" || rawFilter === "dubbed")
      ? "all"
      : rawFilter;

  const referenceDate =
    opts.todayIso || meta?.new_this_week_window?.today || meta?.build_day || istTodayIso();
  const todayMs = parseIsoDayMs(referenceDate) ?? parseIsoDayMs(istTodayIso())!;

  const excluded = new Set<number>();
  for (const set of [opts.watchedIds, opts.ratedIds, opts.dislikedIds, opts.ignoredIds]) {
    if (!set) continue;
    for (const id of set) excluded.add(id);
  }

  const metaIdOrder = new Map<number, number>();
  (meta?.new_this_week || []).forEach((id, idx) => metaIdOrder.set(id, idx));

  const eligible = dedupeMovies(catalog).filter((m) => {
    if (excluded.has(m.id)) return false;
    if (m.is_released === false) return false;
    const yr = parseReleaseYear(m);
    if (yr === null || yr < 2000) return false;
    const relMs = parseIsoDayMs(m.release_date);
    if (relMs !== null && relMs > todayMs) return false;
    if (!matchesNewThisWeekLanguage(m, activeLang)) return false;
    if (!matchPlatformFilter(m.platforms, activePlatform)) return false;
    if (!hasValidOttActionMapping(m, activePlatform)) return false;
    return true;
  });

  const scored = eligible.map((movie) => ({
    movie,
    flags: evaluateFreshness(movie, todayMs, windowDays),
    isDub: isVerifiedTeluguDub(movie),
    isTeluguOriginal: getOriginalLanguage(movie) === "te" && !isVerifiedTeluguDub(movie),
    metaRank: metaIdOrder.get(movie.id),
    direct: hasDirectAction(movie) ? 1 : 0,
    score: Number(movie.score_num || movie.bayesian_quality * 10 || 0),
    votes: Number(movie.vote_count || 0),
  }));

  scored.sort((a, b) => {
    if (a.flags.isToday !== b.flags.isToday) return a.flags.isToday ? -1 : 1;
    if (a.flags.isThisWeek !== b.flags.isThisWeek) return a.flags.isThisWeek ? -1 : 1;
    if (a.flags.bestDateMs !== b.flags.bestDateMs) return b.flags.bestDateMs - a.flags.bestDateMs;
    const aMeta = a.metaRank ?? Number.POSITIVE_INFINITY;
    const bMeta = b.metaRank ?? Number.POSITIVE_INFINITY;
    if (aMeta !== bMeta) return aMeta - bMeta;
    if (a.direct !== b.direct) return b.direct - a.direct;
    if (Math.abs(a.score - b.score) > 0.01) return b.score - a.score;
    return b.votes - a.votes || a.movie.id - b.movie.id;
  });

  const strictWeek = scored.filter((item) => item.flags.isThisWeek);
  const recent30 = scored.filter((item) => {
    const age = dayDiff(todayMs, item.flags.bestDateMs || null);
    return age !== null && age >= 0 && age < 30;
  });

  let fallbackUsed = false;
  let baseItems = strictWeek;
  if (baseItems.length === 0) {
    fallbackUsed = true;
    const fromMeta = scored.filter((item) => item.metaRank !== undefined);
    baseItems =
      recent30.length >= Math.min(limit, 12)
        ? recent30
        : fromMeta.length >= Math.min(limit, 12)
          ? fromMeta
          : scored.slice(0, Math.min(limit, 12));
  }
  baseItems = baseItems.slice(0, limit);

  const badgesById: Record<number, string> = {};
  let todayCount = 0;
  let thisWeekCount = 0;
  let teluguCount = 0;
  let dubbedCount = 0;

  for (const item of baseItems) {
    if (item.flags.badge) badgesById[item.movie.id] = item.flags.badge;
    if (item.flags.isToday) todayCount += 1;
    if (item.flags.isThisWeek) thisWeekCount += 1;
    if (item.isDub) dubbedCount += 1;
    else if (item.isTeluguOriginal) teluguCount += 1;
  }

  let filteredItems = baseItems;
  if (filter === "today") {
    filteredItems = baseItems.filter((item) => item.flags.isToday);
  } else if (filter === "this_week") {
    filteredItems = baseItems.filter((item) => item.flags.isThisWeek);
  } else if (filter === "telugu") {
    filteredItems = baseItems.filter((item) => item.isTeluguOriginal);
  } else if (filter === "dubbed") {
    filteredItems = baseItems.filter((item) => item.isDub);
  }

  return {
    activeLang,
    movies: filteredItems.map((item) => item.movie),
    allUnwatched: baseItems.map((item) => item.movie),
    badgesById,
    todayCount,
    thisWeekCount,
    teluguCount,
    dubbedCount,
    fallbackUsed,
    referenceDate,
  };
}
