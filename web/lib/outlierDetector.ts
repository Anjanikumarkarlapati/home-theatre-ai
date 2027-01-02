/**
 * Statistical outlier detection (Empirical Bayes credibility shrinkage + MAD Z-score)
 * and Indian OTT platform availability / recommendation engine.
 *
 * Designed to keep recommendations accurate in both offline/developer mode and production
 * without requiring a live database connection.
 */

import { getOttMeta, matchPlatformFilter, normalizeOttKey, type KnownOttKey } from "./ottPlatforms";
import type { Movie, TasteModel } from "./types";

/**
 * Exact user-facing notice required whenever a recommended movie has no Indian OTT availability.
 */
export const INDIAN_OTT_UNAVAILABLE_MSG =
  "It is not available on any Indian OTT platforms right now.";

/**
 * Verified streaming platforms operating in India.
 */
export const INDIAN_OTT_KEYS = new Set<KnownOttKey>([
  "netflix",
  "prime",
  "jiohotstar",
  "aha",
  "zee5",
  "sonyliv",
  "sunnxt",
  "appletv",
  "lionsgate",
  "mubi",
  "vimovies",
  "etvwin",
  "youtube",
]);

/**
 * Per-language minimum vote prior (m) for Empirical Bayes shrinkage.
 * Prevents 1–3 vote movies with 9.0/10 from outranking widely acclaimed hits.
 */
const BAYESIAN_PRIOR_VOTES: Record<string, number> = {
  en: 65,
  hi: 30,
  te: 20,
  ta: 20,
  ml: 20,
  kn: 20,
};

const DEFAULT_PRIOR_RATING = 6.5;

export interface IndianOttAvailability {
  availableInIndia: boolean;
  indianPlatforms: string[];
  indianKeys: KnownOttKey[];
  primaryPlatform: string | null;
  primaryShortLabel: string | null;
  availabilityMessage: string;
}

export interface CatalogQualityStats {
  medianBayesianByLang: Record<string, number>;
  madBayesianByLang: Record<string, number>;
  globalMedianBayesian: number;
  globalMadBayesian: number;
}

export interface MovieQualityAssessment {
  calibratedQuality: number;
  voteCredibility: number;
  isLowVoteOutlier: boolean;
  isRatingSpikeOutlier: boolean;
  isMetadataOutlier: boolean;
  outlierPenalty: number;
  flags: string[];
}

export interface RecommendedOttPlatform {
  key: KnownOttKey;
  platform: string;
  shortLabel: string;
  filterValue: string;
  score: number;
  movieCount: number;
  topTitles: string[];
  reason: string;
}

function median(values: number[]): number {
  if (values.length === 0) return 0.65;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function mad(values: number[], med: number): number {
  if (values.length === 0) return 0.08;
  const devs = values.map((v) => Math.abs(v - med));
  return Math.max(0.02, median(devs));
}

export function parseScoreTen(movie: Movie): number {
  if (typeof movie.score_num === "number" && Number.isFinite(movie.score_num) && movie.score_num > 0) {
    return Math.max(0, Math.min(10, movie.score_num));
  }
  const m = String(movie.score || "").match(/(\d+(?:\.\d+)?)/);
  if (m) {
    const parsed = Number(m[1]);
    if (Number.isFinite(parsed) && parsed > 0) return Math.max(0, Math.min(10, parsed));
  }
  return Math.max(0, Math.min(10, (movie.bayesian_quality || 0.65) * 10));
}

/**
 * Assesses whether a movie is streaming on any verified Indian OTT platform,
 * preferring the active/filtered platform when a movie streams on multiple OTTs.
 */
export function assessIndianOttAvailability(
  movie: Movie,
  preferredPlatform?: string | null
): IndianOttAvailability {
  const seenKeys = new Set<KnownOttKey>();
  const indianPlatforms: string[] = [];
  const indianKeys: KnownOttKey[] = [];

  const register = (raw: string | undefined) => {
    if (!raw) return;
    const key = normalizeOttKey(raw);
    if (key === "other" || !INDIAN_OTT_KEYS.has(key) || seenKeys.has(key)) return;
    seenKeys.add(key);
    const meta = getOttMeta(key);
    indianKeys.push(key);
    indianPlatforms.push(meta?.displayName || raw.trim());
  };

  // Prefer direct verified actions first, then platforms list
  for (const act of movie.actions || []) {
    if (act?.platform) register(act.platform);
  }
  for (const plat of movie.platforms || []) {
    register(plat);
  }

  if (indianKeys.length === 0) {
    return {
      availableInIndia: false,
      indianPlatforms: [],
      indianKeys: [],
      primaryPlatform: null,
      primaryShortLabel: null,
      availabilityMessage: INDIAN_OTT_UNAVAILABLE_MSG,
    };
  }

  let primaryKey = indianKeys[0];
  if (preferredPlatform && preferredPlatform !== "ALL") {
    const prefKey = normalizeOttKey(preferredPlatform);
    if (prefKey !== "other" && seenKeys.has(prefKey)) {
      primaryKey = prefKey;
    }
  }

  const primaryMeta = getOttMeta(primaryKey);
  const primaryPlatform = primaryMeta?.displayName || indianPlatforms[0];
  const primaryShortLabel = primaryMeta?.shortLabel || primaryPlatform;

  return {
    availableInIndia: true,
    indianPlatforms,
    indianKeys,
    primaryPlatform,
    primaryShortLabel,
    availabilityMessage: `Available on ${primaryShortLabel}`,
  };
}

/**
 * Computes per-language median and MAD quality baselines across the loaded catalog
 * for robust statistical outlier detection.
 */
export function computeCatalogQualityStats(catalog: Movie[]): CatalogQualityStats {
  const byLang: Record<string, number[]> = {};
  const allVals: number[] = [];

  for (const mv of catalog) {
    const q = Math.max(0, Math.min(1, mv.bayesian_quality || 0.6));
    const lg = (mv.lang_code || "unknown").toLowerCase();
    if (!byLang[lg]) byLang[lg] = [];
    byLang[lg].push(q);
    allVals.push(q);
  }

  const globalMedianBayesian = median(allVals);
  const globalMadBayesian = mad(allVals, globalMedianBayesian);
  const medianBayesianByLang: Record<string, number> = {};
  const madBayesianByLang: Record<string, number> = {};

  for (const [lg, vals] of Object.entries(byLang)) {
    const med = median(vals);
    medianBayesianByLang[lg] = med;
    madBayesianByLang[lg] = mad(vals, med);
  }

  return {
    medianBayesianByLang,
    madBayesianByLang,
    globalMedianBayesian,
    globalMadBayesian,
  };
}

/**
 * Evaluates a movie for statistical outliers and computes a credibility-damped quality score:
 * 1. Empirical Bayes vote-count shrinkage so 0–5 vote movies with 9.0/10 do not beat acclaimed hits.
 * 2. Robust MAD modified Z-score check for suspicious low-support rating spikes.
 * 3. Metadata completeness checks (missing poster, missing overview, zero votes).
 */
export function assessMovieQualityAndOutliers(
  movie: Movie,
  stats?: CatalogQualityStats
): MovieQualityAssessment {
  const lg = (movie.lang_code || "en").toLowerCase();
  const hasExplicitVotes = typeof movie.vote_count === "number" && Number.isFinite(movie.vote_count);
  const votes = hasExplicitVotes ? Math.max(0, movie.vote_count!) : 50;
  const score10 = parseScoreTen(movie);
  const rawBayesian = Math.max(0, Math.min(1, movie.bayesian_quality || score10 / 10));
  const priorM = BAYESIAN_PRIOR_VOTES[lg] ?? 30;

  // Empirical Bayes credibility weight in [0, 1)
  const voteCredibility = votes / (votes + priorM);

  // Shrink raw rating toward language-safe neutral prior (6.5 / 10)
  const shrunkRating10 =
    (votes / (votes + priorM)) * score10 + (priorM / (votes + priorM)) * DEFAULT_PRIOR_RATING;
  const shrunkNorm = Math.max(0, Math.min(1, shrunkRating10 / 10));

  // Blend catalog bayesian_quality with vote-shrunk rating so zero-vote entries are damped properly
  let calibratedQuality = hasExplicitVotes
    ? rawBayesian * 0.45 + shrunkNorm * 0.55
    : rawBayesian;

  const flags: string[] = [];
  let outlierPenalty = 0;

  // 1. Zero-vote / ultra-low-vote inflated score outlier
  const isLowVoteOutlier = hasExplicitVotes && (votes === 0 || (votes < 8 && score10 >= 8.0));
  if (hasExplicitVotes && votes === 0) {
    flags.push("zero_votes");
    outlierPenalty += 0.18;
  } else if (hasExplicitVotes && votes < 8 && score10 >= 8.0) {
    flags.push("low_vote_inflated_score");
    outlierPenalty += 0.14;
  } else if (hasExplicitVotes && votes < 5) {
    flags.push("sparse_votes");
    outlierPenalty += 0.09;
  }

  // 2. Two-sided robust MAD modified Z-score spike/drop check (0.6745 * (x - median) / MAD)
  let isRatingSpikeOutlier = false;
  if (stats && hasExplicitVotes) {
    const med = stats.medianBayesianByLang[lg] ?? stats.globalMedianBayesian;
    const scale = stats.madBayesianByLang[lg] ?? stats.globalMadBayesian;
    const modZ = (0.6745 * (rawBayesian - med)) / scale;
    if (modZ > 3.5 && votes < 25) {
      isRatingSpikeOutlier = true;
      flags.push("mad_score_spike");
      outlierPenalty += 0.1;
    } else if (modZ < -3.5 && votes < 25) {
      isRatingSpikeOutlier = true;
      flags.push("mad_score_collapse");
      outlierPenalty += 0.08;
    }
  }

  // 2b. Runtime outlier (< 55m short/featurette or > 260m marathon mis-entry)
  if (typeof movie.runtime === "number" && Number.isFinite(movie.runtime) && movie.runtime > 0) {
    if (movie.runtime < 55) {
      flags.push("short_runtime_outlier");
      outlierPenalty += 0.12;
    } else if (movie.runtime > 260) {
      flags.push("extreme_runtime_outlier");
      outlierPenalty += 0.08;
    }
  }

  // 2c. Bleak/horror/gore synopsis contradicting feel-good/comedy label
  const synopsisLower = `${movie.overview || ""} ${movie.why || ""}`.toLowerCase();
  const hasLightTag =
    (movie.moods || []).some((m) => /feel[-_ ]?good|wholesome|cozy|light/i.test(m)) ||
    ((movie.genres || []).some((g) => /^comedy$/i.test(g)) &&
      !(movie.genres || []).some((g) => /^(horror|crime|thriller)$/i.test(g)));
  if (
    hasLightTag &&
    /\b(serial killer|brutal murder|dismember\w*|torture|gore|massacre|rape|suicide pact|cannibal\w*)\b/i.test(
      synopsisLower
    )
  ) {
    flags.push("plot_mood_contradiction");
    outlierPenalty += 0.12;
  }

  // 3. Metadata completeness outlier (only penalize when explicit catalog metadata is empty)
  const hasPoster = Boolean(movie.poster_url || movie.backdrop_url);
  const hasSynopsis = Boolean((movie.overview || movie.why || "").trim().length >= 16);
  const isMetadataOutlier =
    (hasExplicitVotes && ((!hasPoster && !hasSynopsis) || (!hasPoster && votes < 15))) ||
    flags.includes("short_runtime_outlier") ||
    flags.includes("plot_mood_contradiction");
  if (hasExplicitVotes && !hasPoster) {
    flags.push("missing_artwork");
    outlierPenalty += 0.08;
  }
  if (hasExplicitVotes && !hasSynopsis) {
    flags.push("missing_synopsis");
    outlierPenalty += 0.04;
  }

  calibratedQuality = Math.max(0.05, Math.min(1, calibratedQuality - outlierPenalty));

  return {
    calibratedQuality: Number(calibratedQuality.toFixed(4)),
    voteCredibility: Number(voteCredibility.toFixed(4)),
    isLowVoteOutlier,
    isRatingSpikeOutlier,
    isMetadataOutlier,
    outlierPenalty: Number(outlierPenalty.toFixed(4)),
    flags,
  };
}

/**
 * Recommends the best Indian OTT platforms for the active viewer based on:
 * - Their learned taste weights (genres, moods, languages, prior OTT launches/watchlist)
 * - Verified high-credibility catalog coverage on each Indian OTT platform
 */
export function recommendOttPlatforms(
  catalog: Movie[],
  model: TasteModel,
  opts: { activeLang?: "all" | "te" | "hi" | "en"; limit?: number } = {}
): RecommendedOttPlatform[] {
  const limit = opts.limit ?? 5;
  const activeLang = opts.activeLang ?? "all";
  const stats = computeCatalogQualityStats(catalog);

  const buckets = new Map<
    KnownOttKey,
    { scoreSum: number; count: number; titles: Array<{ title: string; score: number }> }
  >();

  for (const mv of catalog) {
    if (!mv.is_released || Number(mv.year) < 2000) continue;
    if (model.excludedIds.has(mv.id) || model.negativeIds.has(mv.id)) continue;
    if (activeLang !== "all" && (mv.lang_code || "").toLowerCase() !== activeLang) continue;

    const ott = assessIndianOttAvailability(mv);
    if (!ott.availableInIndia) continue;

    const qa = assessMovieQualityAndOutliers(mv, stats);
    let tasteMatch = 0;
    for (const g of mv.genres) tasteMatch += model.genreWeights[g.toLowerCase()] || 0;
    for (const m of mv.moods) tasteMatch += (model.moodWeights[m.toLowerCase()] || 0) * 1.1;
    if (mv.lang_code) tasteMatch += (model.langWeights[mv.lang_code.toLowerCase()] || 0) * 0.5;

    const normTaste = 1 / (1 + Math.exp(-tasteMatch * 0.5));
    const itemScore = qa.calibratedQuality * 0.55 + normTaste * 0.45;

    for (const key of ott.indianKeys) {
      const entry = buckets.get(key) || { scoreSum: 0, count: 0, titles: [] };
      entry.scoreSum += itemScore;
      entry.count += 1;
      entry.titles.push({ title: mv.title, score: itemScore });
      buckets.set(key, entry);
    }
  }

  const results: RecommendedOttPlatform[] = [];
  for (const [key, entry] of buckets.entries()) {
    const meta = getOttMeta(key);
    if (!meta || entry.count === 0) continue;

    const avgQuality = entry.scoreSum / entry.count;
    const depthScore = Math.min(1, Math.log1p(entry.count) / Math.log1p(80));
    const userPlatWeight = model.platformWeights?.[key] || 0;
    const platAffinity = userPlatWeight > 0 ? Math.min(0.25, userPlatWeight * 0.08) : 0;

    const total = avgQuality * 0.52 + depthScore * 0.35 + platAffinity;
    const topTitles = entry.titles
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((t) => t.title);

    const filterValue =
      meta.key === "prime" ? "Prime Video" : meta.shortLabel;

    const reason =
      userPlatWeight > 0
        ? `Matches your watched apps · ${entry.count} picks`
        : `${entry.count} top-rated picks for your taste`;

    results.push({
      key,
      platform: meta.displayName,
      shortLabel: meta.shortLabel,
      filterValue,
      score: Number(total.toFixed(4)),
      movieCount: entry.count,
      topTitles,
      reason,
    });
  }

  return results
    .sort((a, b) => b.score - a.score || b.movieCount - a.movieCount)
    .slice(0, limit);
}

/**
 * Convenience helper to filter any movie list strictly by Indian OTT platform selection.
 */
export function filterByIndianOtt(movies: Movie[], activePlatform: string): Movie[] {
  if (!activePlatform || activePlatform === "ALL") return movies;
  return movies.filter((mv) => matchPlatformFilter(mv.platforms, activePlatform));
}
