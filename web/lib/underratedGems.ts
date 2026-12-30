/**
 * Language-adaptive "Underrated Gems You Haven't Seen" Home rail.
 *
 * Guarantees:
 * - Excludes every movie the user has already watched, rated, disliked, or ignored.
 * - Includes both original Telugu and verified Telugu-dubbed hidden gems on default "te" scope.
 * - Dynamically adapts titles, subtitles, filters, and candidate pools for "te", "hi", "en", and "all".
 * - Enforces year >= 2000, released-only, zero hallucinated IDs, and Indian OTT prioritization.
 * - Ranks using Empirical-Bayes quality + under-discovery band + personal TasteModel affinity.
 */

import { getOriginalLanguage, matchesLanguageSelection } from "./artworkSegregation";
import { getCatalogFastIndex, splitPeopleFast, type PrecomputedMovieEntry } from "./catalogIndex";
import { isOriginalTeluguOrDub, isVerifiedTeluguDub } from "./newThisWeek";
import { matchPlatformFilter } from "./ottPlatforms";
import { assessIndianOttAvailability } from "./outlierDetector";
import { RECSYS_CONTRACT } from "./recsysContract";
import type { CatalogMeta, Movie, TasteModel } from "./types";

export type UnderratedLanguage = "all" | "te" | "hi" | "en";
export type UnderratedGemFilter = "all" | "telugu" | "dubbed";

export interface UnderratedGemsOptions {
  activeLang?: UnderratedLanguage;
  activePlatform?: string;
  filter?: UnderratedGemFilter;
  watchedIds?: Set<number>;
  ratedIds?: Set<number>;
  dislikedIds?: Set<number>;
  ignoredIds?: Set<number>;
  excludeIds?: Set<number>;
  dailyKey?: string;
  limit?: number;
}

export interface UnderratedGemsResult {
  activeLang: UnderratedLanguage;
  movies: Movie[];
  allUnseen: Movie[];
  title: string;
  subtitle: string;
  emptyMessage: string;
  subtitlesById: Record<number, string>;
  badgesById: Record<number, string>;
  teluguCount: number;
  dubbedCount: number;
  showDubChips: boolean;
}

function parseYear(movie: Movie): number {
  const raw = String(movie.year || movie.release_date || "").trim();
  const m = raw.match(/^(1[89]\d{2}|20\d{2})/);
  return m ? Number(m[1]) : 0;
}

function deterministicHash(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function computeUnderDiscoveryScore(movie: Movie, isCuratedGem: boolean): number {
  const votes = Math.max(0, Number(movie.vote_count || 0));
  const orig = getOriginalLanguage(movie);

  // Mainstream saturation threshold differs by market size (English global vs Indian regional)
  const mainstreamCap = orig === "en" ? 4500 : orig === "hi" ? 1200 : 420;
  const sweetLow = orig === "en" ? 35 : 8;

  if (votes <= 0) return isCuratedGem ? 0.72 : 0.35;
  if (votes < sweetLow) return isCuratedGem ? 0.8 : 0.48;
  if (votes <= mainstreamCap) {
    // Smooth peak for genuinely under-discovered quality films
    const norm = (votes - sweetLow) / Math.max(1, mainstreamCap - sweetLow);
    return Math.max(0.52, 1.0 - norm * 0.45);
  }
  // Mega-blockbusters get penalized so true hidden gems surface first
  const excess = Math.min(1, Math.log10(votes / mainstreamCap) / 1.5);
  return isCuratedGem ? Math.max(0.45, 0.7 - excess * 0.25) : Math.max(0.08, 0.4 - excess * 0.32);
}

function computeTasteAffinity(
  movie: Movie,
  tasteModel?: TasteModel | null,
  entry?: PrecomputedMovieEntry,
  ottIndianKeys?: string[]
): number {
  if (!tasteModel || tasteModel.signalCount <= 0) return 0;
  let score = 0;

  const genres = entry ? entry.genresLower : (Array.isArray(movie.genres) ? movie.genres.map((g) => String(g || "").trim().toLowerCase()) : []);
  for (const key of genres) {
    if (!key) continue;
    const w = tasteModel.genreWeights?.[key] ?? 0;
    if (w > 0) score += Math.min(0.22, w * 0.16);
    else if (w < 0) score += Math.max(-0.26, w * 0.18);
  }

  const dirs = entry ? entry.directorListLower : splitPeopleFast(movie.director).map((d) => d.toLowerCase());
  for (const key of dirs) {
    if (!key) continue;
    const w = tasteModel.directorWeights?.[key] ?? 0;
    if (w > 0) score += Math.min(0.26, w * 0.2);
    else if (w < 0) score += Math.max(-0.24, w * 0.18);
  }

  const moods = entry ? entry.moodsLower : (Array.isArray(movie.moods) ? movie.moods.map((m) => String(m || "").trim().toLowerCase()) : []);
  for (const key of moods) {
    if (!key) continue;
    const w = tasteModel.moodWeights?.[key] ?? 0;
    if (w > 0) score += Math.min(0.16, w * 0.14);
    else if (w < 0) score += Math.max(-0.18, w * 0.15);
  }

  if (tasteModel.actorWeights) {
    const actors = entry ? entry.castListLower.slice(0, 5) : splitPeopleFast(movie.cast).slice(0, 5).map((c) => c.toLowerCase());
    let actorBoost = 0;
    for (const key of actors) {
      if (!key) continue;
      const w = tasteModel.actorWeights[key] ?? 0;
      if (w > 0) actorBoost += Math.min(0.14, w * 0.12);
      else if (w < 0) actorBoost += Math.max(-0.14, w * 0.12);
    }
    score += Math.max(-0.18, Math.min(0.22, actorBoost));
  }

  const keywords = Array.isArray(movie.keywords) ? movie.keywords : [];
  if (keywords.length > 0 && tasteModel.keywordWeights) {
    let kwBoost = 0;
    for (const kw of keywords) {
      const key = String(kw || "").trim().toLowerCase();
      if (!key) continue;
      const w = tasteModel.keywordWeights[key] ?? 0;
      if (w > 0) kwBoost += Math.min(0.08, w * 0.08);
      else if (w < 0) kwBoost += Math.max(-0.08, w * 0.08);
    }
    score += Math.max(-0.14, Math.min(0.16, kwBoost));
  }

  // Match normalized Indian OTT keys stored by tasteEngine.buildTasteModel (e.g., "prime", "netflix", "hotstar")
  if (tasteModel.platformWeights) {
    let platBest = 0;
    const keysToCheck = ottIndianKeys && ottIndianKeys.length > 0 ? ottIndianKeys : [];
    for (const key of keysToCheck) {
      const w = tasteModel.platformWeights[key] ?? 0;
      if (w > platBest) platBest = w;
    }
    const platforms = Array.isArray(movie.platforms) ? movie.platforms : [];
    for (const plat of platforms) {
      const key = String(plat || "").trim().toLowerCase();
      if (!key) continue;
      const w = tasteModel.platformWeights[key] ?? 0;
      if (w > platBest) platBest = w;
    }
    if (platBest > 0) score += Math.min(0.08, platBest * 0.06);
  }

  return Math.max(-0.45, Math.min(0.55, score));
}

function matchesUnderratedLang(movie: Movie, activeLang: UnderratedLanguage): boolean {
  if (activeLang === "te") return isOriginalTeluguOrDub(movie);
  if (activeLang === "hi") {
    return getOriginalLanguage(movie) === "hi" && !isVerifiedTeluguDub(movie);
  }
  if (activeLang === "en") {
    return getOriginalLanguage(movie) === "en" && !isVerifiedTeluguDub(movie);
  }
  return matchesLanguageSelection(movie, "all");
}

function gemReasonLabel(movie: Movie, isCuratedGem: boolean, isDub: boolean): string {
  const score = Number(movie.score_num || 0);
  const votes = Number(movie.vote_count || 0);
  if (isDub) {
    return score >= 7.6 ? "Acclaimed Telugu-dubbed gem" : "Hidden Telugu-dubbed pick";
  }
  if (isCuratedGem && score >= 7.5) return "Critically loved hidden gem";
  if (score >= 7.8 && votes > 0 && votes < 350) return "High-rated under-the-radar pick";
  const firstMood = Array.isArray(movie.moods) && movie.moods.length > 0 ? movie.moods[0] : "";
  if (firstMood) return `Overlooked ${firstMood.toLowerCase()} gem`;
  return "Underrated pick you may have missed";
}

export function getUnderratedRailHeading(activeLang: UnderratedLanguage): {
  title: string;
  subtitle: string;
  emptyMessage: string;
} {
  if (activeLang === "te") {
    return {
      title: "Underrated Telugu & Dubbed Gems",
      subtitle: "High-rated Telugu originals & Telugu-dubbed hidden gems you haven't seen yet",
      emptyMessage:
        "No unseen Telugu or Telugu-dubbed hidden gems match this filter right now. Tap All to browse every underrated pick.",
    };
  }
  if (activeLang === "hi") {
    return {
      title: "Underrated Hindi Gems",
      subtitle: "Acclaimed, under-the-radar Hindi movies you may have missed",
      emptyMessage:
        "No unseen Hindi hidden gems match this platform right now. Switch OTT Platforms to All Apps to see more.",
    };
  }
  if (activeLang === "en") {
    return {
      title: "Underrated English Gems",
      subtitle: "Critically acclaimed English films off the beaten path that you haven't watched",
      emptyMessage:
        "No unseen English hidden gems match this platform right now. Switch OTT Platforms to All Apps to see more.",
    };
  }
  return {
    title: "Underrated Gems You Might Have Missed",
    subtitle: "Hidden Telugu, Telugu-dubbed, Hindi & English standouts you haven't seen yet",
    emptyMessage:
      "No unseen underrated gems match this filter right now. Tap All to browse every hidden gem.",
  };
}

export function buildUnderratedGemsRail(
  catalog: Movie[],
  meta: CatalogMeta | null | undefined,
  tasteModel?: TasteModel | null,
  opts: UnderratedGemsOptions = {}
): UnderratedGemsResult {
  const activeLang: UnderratedLanguage = opts.activeLang || "te";
  const activePlatform = opts.activePlatform || "ALL";
  const filter: UnderratedGemFilter = opts.filter || "all";
  const limit = opts.limit ?? 20;
  const dailyKey = opts.dailyKey || "default";

  const excluded = new Set<number>();
  for (const set of [
    opts.watchedIds,
    opts.ratedIds,
    opts.dislikedIds,
    opts.ignoredIds,
    opts.excludeIds,
    tasteModel?.negativeIds,
    tasteModel?.excludedIds,
  ]) {
    if (!set) continue;
    for (const id of set) excluded.add(id);
  }

  const curatedGemIds = new Set<number>(meta?.underrated_gems || []);

  const fastIdx = getCatalogFastIndex(catalog);
  const defaultPlat = activePlatform === "ALL";
  const dedupedById = fastIdx.byId;

  const scored: Array<{
    movie: Movie;
    isDub: boolean;
    isCurated: boolean;
    rankScore: number;
    reason: string;
    dirs: string[];
  }> = [];

  for (const movie of dedupedById.values()) {
    if (excluded.has(movie.id)) continue;
    if (movie.is_released === false) continue;
    const entry = fastIdx.entryById.get(movie.id);
    const year = entry && entry.yearNum > 0 ? entry.yearNum : parseYear(movie);
    if (year < 2000) continue;
    if (!matchesUnderratedLang(movie, activeLang)) continue;
    if (!defaultPlat && !matchPlatformFilter(movie.platforms, activePlatform)) {
      continue;
    }

    const isCurated = curatedGemIds.has(movie.id);
    const scoreNum = Number(movie.score_num || 0);
    const bayes = Number(movie.bayesian_quality || (scoreNum > 0 ? scoreNum / 10 : 0));

    // Must be genuinely high quality (or explicitly curated in meta.underrated_gems)
    if (!isCurated && scoreNum < 6.8 && bayes < 0.65) continue;

    const underDiscovery = computeUnderDiscoveryScore(movie, isCurated);
    // Avoid over-exposed blockbusters unless curated
    if (!isCurated && underDiscovery < 0.34) continue;

    const ott =
      entry && defaultPlat
        ? entry.ott
        : assessIndianOttAvailability(movie, defaultPlat ? undefined : activePlatform);
    const qualityNorm = Math.min(1, Math.max(0, (scoreNum > 0 ? scoreNum / 10 : bayes)));
    const tasteBoost = computeTasteAffinity(movie, tasteModel, entry, ott.indianKeys);
    const jitter = deterministicHash(`${dailyKey}:${activeLang}:${movie.id}`) * 0.04;
    const isDub = isVerifiedTeluguDub(movie);

    const rankScore =
      qualityNorm * 0.42 +
      underDiscovery * 0.32 +
      (isCurated ? 0.24 : 0) +
      (ott.availableInIndia ? 0.14 : -0.18) +
      tasteBoost +
      jitter;

    scored.push({
      movie,
      isDub,
      isCurated,
      rankScore,
      reason: gemReasonLabel(movie, isCurated, isDub),
      dirs: entry ? entry.directorListLower : splitPeopleFast(movie.director).map((d) => d.toLowerCase()),
    });
  }

  scored.sort((a, b) => b.rankScore - a.rankScore || a.movie.id - b.movie.id);

  // Enforce director fatigue cap (maxPerDirector <= 2) while balancing Telugu originals & Telugu-dubbed gems
  const maxPerDirector = RECSYS_CONTRACT.director_fatigue_cap_per_rail || 2;
  const dirCounts: Record<string, number> = {};
  const canTakeDir = (dirs: string[]): boolean =>
    dirs.length === 0 || !dirs.some((d) => (dirCounts[d] || 0) >= maxPerDirector);
  const recordDir = (dirs: string[]): void => {
    for (let i = 0; i < dirs.length; i += 1) {
      dirCounts[dirs[i]] = (dirCounts[dirs[i]] || 0) + 1;
    }
  };

  let baseItems: typeof scored = [];
  if (activeLang === "te" && scored.length > 4) {
    const teOriginals = scored.filter((item) => !item.isDub);
    const teDubs = scored.filter((item) => item.isDub);
    if (teOriginals.length > 0 && teDubs.length > 0) {
      const merged: typeof scored = [];
      const seen = new Set<number>();
      let oi = 0;
      let di = 0;
      // Interleave 2 Telugu originals : 1 Telugu-dubbed gem so both are immediately visible
      while (merged.length < limit && (oi < teOriginals.length || di < teDubs.length)) {
        let takenOrig = 0;
        while (takenOrig < 2 && oi < teOriginals.length && merged.length < limit) {
          const item = teOriginals[oi++];
          if (!seen.has(item.movie.id) && canTakeDir(item.dirs)) {
            seen.add(item.movie.id);
            recordDir(item.dirs);
            merged.push(item);
            takenOrig += 1;
          }
        }
        while (di < teDubs.length && merged.length < limit) {
          const item = teDubs[di++];
          if (!seen.has(item.movie.id) && canTakeDir(item.dirs)) {
            seen.add(item.movie.id);
            recordDir(item.dirs);
            merged.push(item);
            break;
          }
        }
      }
      baseItems = merged;
    }
  }
  if (baseItems.length === 0) {
    for (const item of scored) {
      if (baseItems.length >= limit) break;
      if (!canTakeDir(item.dirs)) continue;
      recordDir(item.dirs);
      baseItems.push(item);
    }
  }

  let teluguCount = 0;
  let dubbedCount = 0;
  const subtitlesById: Record<number, string> = {};
  const badgesById: Record<number, string> = {};

  for (const item of baseItems) {
    if (item.isDub) {
      dubbedCount += 1;
      badgesById[item.movie.id] = "Telugu Dub";
    } else if (getOriginalLanguage(item.movie) === "te") {
      teluguCount += 1;
    }
    subtitlesById[item.movie.id] = item.reason;
  }

  const effectiveFilter = activeLang === "te" || activeLang === "all" ? filter : "all";
  const filteredItems =
    effectiveFilter === "telugu"
      ? baseItems.filter((item) => !item.isDub && getOriginalLanguage(item.movie) === "te")
      : effectiveFilter === "dubbed"
        ? baseItems.filter((item) => item.isDub)
        : baseItems;

  const heading = getUnderratedRailHeading(activeLang);

  return {
    activeLang,
    movies: filteredItems.map((i) => i.movie),
    allUnseen: baseItems.map((i) => i.movie),
    title: heading.title,
    subtitle: heading.subtitle,
    emptyMessage: heading.emptyMessage,
    subtitlesById,
    badgesById,
    teluguCount,
    dubbedCount,
    showDubChips: (activeLang === "te" || activeLang === "all") && dubbedCount > 0,
  };
}
