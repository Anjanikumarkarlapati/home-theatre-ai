import { getOriginalLanguage, isDubbedIntoTelugu } from "@/lib/artworkSegregation";
import {
  CATALOG_TIMELINE_TAG_DEFS,
  fastNormalize,
  fastPhonetic,
  getCatalogFastIndex,
  splitPeopleFast,
  type PrecomputedMovieEntry,
  type TonePolarity,
} from "@/lib/catalogIndex";
import { resolveMovieFranchise, type FranchiseResolution } from "@/lib/franchiseGraph";
import type { Movie, TasteModel } from "@/lib/types";

export type SimilarMatchMode =
  | "all"
  | "franchise"
  | "genre"
  | "cast"
  | "director"
  | "vibe"
  | "era"
  | "timeline";

export type SimilarLanguageScope = "same" | "all";

export interface SimilarMovieMatch {
  movie: Movie;
  score: number;
  reason: string;
  /** True when the movie is known to stream on at least one Indian OTT platform. */
  indiaAvailable?: boolean;
  /** Calibrated 60-99% match confidence score for display. */
  matchPct?: number;
  /** True when fetched dynamically from global TMDB expansion outside the static catalog. */
  isGlobalExpansion?: boolean;
}

export interface SimilarRankOptions {
  languageScope?: SimilarLanguageScope;
  activeLang?: "all" | "te" | "hi" | "en";
  tasteModel?: TasteModel | null;
  /** Optional server-side Neon pgvector cosine boosts (tmdb_id -> [0, 1]) */
  semanticBoostById?: Record<number, number> | null;
  /** When true, franchise mode keeps already-watched/rated chapters visible in chronological order */
  includeWatchedInFranchise?: boolean;
  /** Max results per director in "all" mode (default 3) */
  maxPerDirector?: number;
}

export const SIMILAR_MATCH_OPTIONS: Array<{
  key: SimilarMatchMode;
  label: string;
  description: string;
}> = [
  { key: "all", label: "All Similar", description: "Balanced language, franchise, craft & plot match" },
  { key: "genre", label: "Same Genre", description: "Shared genre DNA" },
  { key: "cast", label: "Same Cast", description: "Shared actors" },
  { key: "director", label: "Same Director", description: "Same filmmaker" },
  { key: "vibe", label: "Same Vibe", description: "Tone & mood match" },
  { key: "era", label: "Same Era", description: "Same decade & craft" },
  { key: "timeline", label: "Same Timeline", description: "Close years or story period" },
];

const DARK_TONE_RE =
  /\b(dark|gritty|noir|crime|serial killer|vengeance|corrupt|brooding|shadow|psycholog\w*|mystery|thriller|brutal|assassin|mafia|gangster)\b/i;
const LIGHT_TONE_RE =
  /\b(feel-good|lighthearted|slapstick|rom-?com|breezy|quirky|wholesome|cute|kids|musical|holiday|wedding)\b/i;

const TIMELINE_LABEL_BY_KEY = new Map<string, string>(
  CATALOG_TIMELINE_TAG_DEFS.map((t) => [t.key, t.label])
);

const ANCHOR_TYPO_ALIASES: Array<[RegExp, string]> = [
  [/\bbahuabli\b|\bbahubali\b/gi, "baahubali"],
  [/\bdrishiyam\b|\bdrushyam\b/gi, "drishyam"],
  [/\bprabas\b/gi, "prabhas"],
  [/\brajamoli\b/gi, "rajamouli"],
  [/\bsalar\b/gi, "salaar"],
  [/\bavesham\b/gi, "aavesham"],
  [/\bhi nana\b/gi, "hi nanna"],
  [/\bpremaluu+\b/gi, "premalu"],
  [/\bkantaraa\b/gi, "kantara"],
];

function norm(value: string): string {
  return value.trim().toLowerCase();
}

const POLARITY_CACHE = new WeakMap<Movie, TonePolarity>();
const TIMELINE_CACHE = new WeakMap<Movie, Set<string>>();

function classifyPolarityFallback(
  movie: Movie,
  genres: Set<string>,
  moods: Set<string>,
  blob: string
): TonePolarity {
  const hit = POLARITY_CACHE.get(movie);
  if (hit !== undefined) return hit;
  let result: TonePolarity = "neutral";
  if (
    moods.has("dark") ||
    moods.has("gritty") ||
    (genres.has("crime") && (genres.has("mystery") || genres.has("thriller"))) ||
    (DARK_TONE_RE.test(blob) && !LIGHT_TONE_RE.test(blob))
  ) {
    result = "dark";
  } else if (
    (genres.has("comedy") || genres.has("family") || moods.has("feel-good") || moods.has("light")) &&
    !genres.has("crime") &&
    !genres.has("horror")
  ) {
    result = "light";
  }
  POLARITY_CACHE.set(movie, result);
  return result;
}

function timelineTagsFallback(movie: Movie, blob: string): Set<string> {
  const hit = TIMELINE_CACHE.get(movie);
  if (hit !== undefined) return hit;
  const out = new Set<string>();
  for (let i = 0; i < CATALOG_TIMELINE_TAG_DEFS.length; i++) {
    const tag = CATALOG_TIMELINE_TAG_DEFS[i];
    if (tag.re.test(blob)) out.add(tag.key);
  }
  TIMELINE_CACHE.set(movie, out);
  return out;
}

/**
 * Evaluates language compatibility between anchor movie and candidate movie:
 * - "exact": identical original language (e.g., Telugu <-> Telugu, Hindi <-> Hindi, English <-> English)
 * - "dub": audio-compatible dubbed pair (e.g., Telugu anchor <-> Malayalam/Tamil/Kannada movie dubbed in Telugu)
 * - "other": different language ecosystem
 */
export function assessSimilarLanguageFit(
  anchor: Movie,
  candidate: Movie
): "exact" | "dub" | "other" {
  const anchorOrig = getOriginalLanguage(anchor) || norm(anchor.lang_code || "");
  const candOrig = getOriginalLanguage(candidate) || norm(candidate.lang_code || "");
  if (anchorOrig && candOrig && anchorOrig === candOrig) {
    return "exact";
  }
  const anchorTeluguEcosystem = anchorOrig === "te" || isDubbedIntoTelugu(anchor);
  const candTeluguEcosystem = candOrig === "te" || isDubbedIntoTelugu(candidate);
  if (anchorTeluguEcosystem && candTeluguEcosystem) {
    return "dub";
  }
  return "other";
}

function assessLanguageFitFast(
  anchorOrig: string,
  anchorTeluguEcosystem: boolean,
  candOrig: string,
  candTeluguEcosystem: boolean
): "exact" | "dub" | "other" {
  if (anchorOrig && candOrig && anchorOrig === candOrig) return "exact";
  if (anchorTeluguEcosystem && candTeluguEcosystem) return "dub";
  return "other";
}

/**
 * Sub-millisecond typo-tolerant anchor movie picker powered by CatalogFastIndex.
 * Supports Indian-cinema spelling variants ("bahuabli", "drushyam", "prabas", "rajamoli")
 * and prioritizes the user's currently active language on empty or tied queries.
 */
export function searchAnchorMovies(
  query: string,
  catalog: Movie[],
  limit = 8,
  activeLang?: "all" | "te" | "hi" | "en"
): Movie[] {
  const fastIdx = getCatalogFastIndex(catalog);
  let raw = query.trim();
  for (let i = 0; i < ANCHOR_TYPO_ALIASES.length; i++) {
    raw = raw.replace(ANCHOR_TYPO_ALIASES[i][0], ANCHOR_TYPO_ALIASES[i][1]);
  }
  const q = fastNormalize(raw);
  const qCompact = q.replace(/[\s-]+/g, "");
  const qPhon = fastPhonetic(q);

  if (!q) {
    const scored: Array<{ movie: Movie; rank: number }> = [];
    for (let i = 0; i < fastIdx.entries.length; i++) {
      const entry = fastIdx.entries[i];
      if (!entry.movie.is_released) continue;
      let langBonus = 0;
      if (activeLang && activeLang !== "all") {
        if (entry.origLang === activeLang) langBonus = 2.0;
        else if (activeLang === "te" && entry.isTeluguDub) langBonus = 1.4;
      }
      scored.push({
        movie: entry.movie,
        rank: langBonus + (entry.movie.bayesian_quality || 0),
      });
    }
    return scored
      .sort((a, b) => b.rank - a.rank)
      .slice(0, limit)
      .map((s) => s.movie);
  }

  // Use inverted trigram/token candidate set when catalog is large (> 120) for <0.5ms speed
  const candidateIndices =
    catalog.length > 120 ? fastIdx.queryCandidateIndices(q, qPhon) : null;
  const iterateEntries =
    candidateIndices && candidateIndices.size > 0
      ? Array.from(candidateIndices, (i) => fastIdx.entries[i])
      : fastIdx.entries;

  const scored: Array<{ movie: Movie; rank: number }> = [];
  for (let i = 0; i < iterateEntries.length; i++) {
    const entry = iterateEntries[i];
    if (!entry) continue;
    const movie = entry.movie;
    let rank = 0;
    if (entry.titleNorm === q || (entry.origNorm && entry.origNorm === q)) rank = 110;
    else if (qCompact.length >= 2 && (entry.titleCompact === qCompact || entry.origCompact === qCompact)) rank = 104;
    else if (qPhon.length >= 3 && entry.titlePhonetic === qPhon) rank = 98;
    else if (entry.titleNorm.startsWith(q) || (entry.origNorm && entry.origNorm.startsWith(q))) rank = 86;
    else if (qCompact.length >= 3 && entry.titleCompact.startsWith(qCompact)) rank = 80;
    else if (entry.titleNorm.includes(q) || (entry.origNorm && entry.origNorm.includes(q))) rank = 64;
    else if (qPhon.length >= 3 && entry.titlePhonetic.includes(qPhon)) rank = 56;
    else if (entry.directorNorm.includes(q)) rank = 48;
    else if (entry.castNorms.some((c) => c.norm.includes(q))) rank = 42;

    if (rank > 0) {
      const langTie =
        activeLang && activeLang !== "all"
          ? entry.origLang === activeLang
            ? 3.5
            : activeLang === "te" && entry.isTeluguDub
              ? 2.0
              : 0
          : 0;
      scored.push({
        movie,
        rank: rank + langTie + (movie.bayesian_quality || 0) * 5,
      });
    }
  }
  return scored
    .sort((a, b) => b.rank - a.rank)
    .slice(0, limit)
    .map((item) => item.movie);
}

function computeTasteTieBreak(
  movie: Movie,
  entry: PrecomputedMovieEntry | undefined,
  model?: TasteModel | null
): number {
  if (!model || model.signalCount <= 0) return 0;
  let aff = 0;
  const gList = entry ? entry.genresLower : (movie.genres || []).map(norm);
  for (let i = 0; i < gList.length; i++) aff += (model.genreWeights[gList[i]] || 0) * 0.25;
  const mList = entry ? entry.moodsLower : (movie.moods || []).map(norm);
  for (let i = 0; i < mList.length; i++) aff += (model.moodWeights[mList[i]] || 0) * 0.28;
  if (movie.director) {
    const dirKey = entry ? entry.directorListLower[0] || norm(movie.director) : norm(movie.director);
    aff += (model.directorWeights[dirKey] || 0) * 0.35;
  }
  if (model.actorWeights) {
    const actors = entry ? entry.castListLower : splitPeopleFast(movie.cast).map(norm);
    const maxA = Math.min(3, actors.length);
    for (let i = 0; i < maxA; i++) {
      aff += (model.actorWeights[actors[i]] || 0) * 0.3;
    }
  }
  // Bounded gentle tie-break in [-0.8, +1.2] so anchor similarity stays primary
  return Math.max(-0.8, Math.min(1.2, aff * 0.35));
}

const FRANCHISE_MEMO = new WeakMap<Movie[], Map<number, FranchiseResolution | null>>();

function resolveMovieFranchiseCached(anchor: Movie, catalog: Movie[]): FranchiseResolution | null {
  let byAnchor = FRANCHISE_MEMO.get(catalog);
  if (!byAnchor) {
    byAnchor = new Map();
    FRANCHISE_MEMO.set(catalog, byAnchor);
  }
  if (byAnchor.has(anchor.id)) {
    return byAnchor.get(anchor.id) ?? null;
  }
  const res = resolveMovieFranchise(anchor, catalog);
  byAnchor.set(anchor.id, res);
  return res;
}

/**
 * Bounded per-catalog LRU memo for repeat rankSimilarMovies calls (e.g. modal tab toggles or re-renders).
 * Keyed strictly on catalog reference + anchor/mode/scope/limit/excluded signature when no custom taste/semantic objects vary.
 */
const RANK_MEMO = new WeakMap<Movie[], Map<string, SimilarMovieMatch[]>>();
const RANK_MEMO_MAX = 160;

function buildExcludedSignature(excludedIds?: Set<number>): string {
  if (!excludedIds || excludedIds.size === 0) return "";
  if (excludedIds.size > 48) return `n${excludedIds.size}`;
  return Array.from(excludedIds)
    .sort((a, b) => a - b)
    .join(",");
}

export function rankSimilarMovies(
  anchor: Movie,
  catalog: Movie[],
  mode: SimilarMatchMode,
  excludedIds?: Set<number>,
  limit = 24,
  options?: SimilarRankOptions
): SimilarMovieMatch[] {
  const fastIdx = getCatalogFastIndex(catalog);
  const franchise: FranchiseResolution | null = resolveMovieFranchiseCached(anchor, catalog);

  if (mode === "franchise") {
    if (!franchise) return [];
    const keepWatched = options?.includeWatchedInFranchise ?? false;
    return franchise.movies
      .filter((m) => (keepWatched ? true : !(excludedIds && excludedIds.has(m.id))))
      .slice(0, limit)
      .map((movie, idx) => ({
        movie,
        score: 100 - idx * 0.5,
        reason: `${franchise.franchiseLabel}${movie.year ? ` · ${movie.year}` : ""}`,
        matchPct: Math.max(90, 98 - idx),
        indiaAvailable: (fastIdx.entryById.get(movie.id)?.ott.availableInIndia) ?? (movie.platforms || []).length > 0,
      }));
  }

  const languageScope: SimilarLanguageScope = options?.languageScope ?? "all";
  const maxPerDirector = options?.maxPerDirector ?? 3;
  const tasteModel = options?.tasteModel ?? null;
  const semanticBoostById = options?.semanticBoostById ?? null;

  // Sub-0.05ms memo fast-path when no mutable custom taste/semantic overrides are supplied (or small excluded set)
  const canMemo = !tasteModel && !semanticBoostById && (!excludedIds || excludedIds.size <= 48);
  let memoKey = "";
  let catalogMemo: Map<string, SimilarMovieMatch[]> | undefined;
  if (canMemo) {
    catalogMemo = RANK_MEMO.get(catalog);
    if (!catalogMemo) {
      catalogMemo = new Map();
      RANK_MEMO.set(catalog, catalogMemo);
    }
    memoKey = `${anchor.id}|${mode}|${languageScope}|${options?.activeLang || ""}|${limit}|${maxPerDirector}|${buildExcludedSignature(excludedIds)}`;
    const cached = catalogMemo.get(memoKey);
    if (cached) return cached;
  }

  const anchorEntry = fastIdx.entryById.get(anchor.id);
  const anchorGenresArr = anchorEntry
    ? anchorEntry.genresLower
    : (anchor.genres || []).map(norm).filter(Boolean);
  const anchorGenres = anchorEntry ? anchorEntry.genreSet : new Set(anchorGenresArr);
  const anchorPrimaryGenre = anchorGenresArr[0] || "";
  const anchorIsAnimated = anchorGenres.has("animation");
  const anchorMoods = anchorEntry
    ? anchorEntry.moodSet
    : new Set((anchor.moods || []).map(norm).filter(Boolean));
  const anchorKeywords = anchorEntry
    ? anchorEntry.keywordSet
    : new Set((anchor.keywords || []).map(fastNormalize).filter((k) => k.length >= 3));
  const anchorBlob = anchorEntry
    ? anchorEntry.plotBlob
    : [anchor.title, anchor.overview, anchor.why, ...(anchor.moods || []), ...(anchor.genres || []), ...(anchor.keywords || [])]
        .filter(Boolean)
        .join(" ");
  const anchorPolarity = anchorEntry
    ? anchorEntry.polarity
    : classifyPolarityFallback(anchor, anchorGenres, anchorMoods, anchorBlob);
  const anchorTimeline = anchorEntry
    ? anchorEntry.timelineTags
    : timelineTagsFallback(anchor, anchorBlob);
  const anchorTimelineArr = anchorTimeline.size > 0 ? Array.from(anchorTimeline) : null;

  const anchorCastLower = anchorEntry
    ? anchorEntry.castListLower
    : splitPeopleFast(anchor.cast).map(norm);
  const anchorCastRank = new Map<string, number>();
  for (let i = 0; i < anchorCastLower.length; i++) {
    if (!anchorCastRank.has(anchorCastLower[i])) anchorCastRank.set(anchorCastLower[i], i);
  }
  const anchorDirsLower = anchorEntry
    ? anchorEntry.directorListLower
    : splitPeopleFast(anchor.director).map(norm);
  const anchorDirsSet = new Set(anchorDirsLower);

  const anchorOrigLang = anchorEntry
    ? anchorEntry.origLang
    : getOriginalLanguage(anchor) || norm(anchor.lang_code || "");
  const anchorTeluguEco = anchorEntry
    ? anchorEntry.isTeluguEcosystem
    : anchorOrigLang === "te" || isDubbedIntoTelugu(anchor);
  const anchorYear = anchorEntry ? anchorEntry.yearNum : Number(anchor.year) || 0;
  const anchorDecade = anchorYear > 0 ? Math.floor(anchorYear / 10) : 0;
  const anchorRuntime = typeof anchor.runtime === "number" && anchor.runtime > 40 ? anchor.runtime : 0;
  const franchisePeerIds = new Set((franchise?.movies || []).map((m) => m.id));
  const franchiseLabel = franchise?.franchiseLabel || "Same Franchise";

  // O(k) inverted-index candidate pool for "director" & "cast" modes; pre-resolved canonical-deduped entries otherwise
  const anchorPrefLang = anchorOrigLang || options?.activeLang || null;
  let candidateEntries: PrecomputedMovieEntry[];
  if (mode === "director" && anchorDirsLower.length > 0) {
    const idxSet = new Set<number>();
    for (let i = 0; i < anchorDirsLower.length; i++) {
      const list = fastIdx.directorPostings.get(anchorDirsLower[i]);
      if (list) {
        for (let j = 0; j < list.length; j++) idxSet.add(list[j]);
      }
    }
    const dedupEntries = fastIdx.getDedupedEntries(anchorPrefLang);
    const dedupIds = new Set<number>();
    for (let i = 0; i < dedupEntries.length; i++) dedupIds.add(dedupEntries[i].movie.id);
    candidateEntries = [];
    for (const idx of idxSet) {
      const e = fastIdx.entries[idx];
      if (e && dedupIds.has(e.movie.id)) candidateEntries.push(e);
    }
  } else if (mode === "cast" && anchorCastLower.length > 0) {
    const idxSet = new Set<number>();
    for (let i = 0; i < anchorCastLower.length; i++) {
      const list = fastIdx.castPostings.get(anchorCastLower[i]);
      if (list) {
        for (let j = 0; j < list.length; j++) idxSet.add(list[j]);
      }
    }
    const dedupEntries = fastIdx.getDedupedEntries(anchorPrefLang);
    const dedupIds = new Set<number>();
    for (let i = 0; i < dedupEntries.length; i++) dedupIds.add(dedupEntries[i].movie.id);
    candidateEntries = [];
    for (const idx of idxSet) {
      const e = fastIdx.entries[idx];
      if (e && dedupIds.has(e.movie.id)) candidateEntries.push(e);
    }
  } else {
    candidateEntries = fastIdx.getDedupedEntries(anchorPrefLang);
  }

  const sameLangBucket: SimilarMovieMatch[] = [];
  const crossLangBucket: SimilarMovieMatch[] = [];
  const anchorPlotVec = anchorEntry && anchorEntry.plotVector.size > 0 ? anchorEntry.plotVector : null;
  const hasAnchorKeywords = anchorKeywords.size > 0;
  const hasAnchorCast = anchorCastRank.size > 0;
  const hasAnchorDirs = anchorDirsSet.size > 0;
  const hasFranchisePeers = franchisePeerIds.size > 0;
  const hasExcluded = Boolean(excludedIds && excludedIds.size > 0);
  const hasTaste = Boolean(tasteModel && tasteModel.signalCount > 0);

  for (let cIdx = 0; cIdx < candidateEntries.length; cIdx++) {
    const entry = candidateEntries[cIdx];
    const movie = entry.movie;
    if (movie.id === anchor.id) continue;
    if (hasExcluded && excludedIds!.has(movie.id)) continue;

    const mGenresLower = entry.genresLower;
    const mGenreSet = entry.genreSet;
    const mMoodsLower = entry.moodsLower;

    // Zero-allocation shared genre count & top-2 display labels
    const rawGenres = movie.genres || [];
    let sharedGenreCount = 0;
    let sg0 = "";
    let sg1 = "";
    for (let i = 0; i < mGenresLower.length; i++) {
      if (anchorGenres.has(mGenresLower[i])) {
        if (sharedGenreCount === 0) sg0 = rawGenres[i] || mGenresLower[i];
        else if (sharedGenreCount === 1) sg1 = rawGenres[i] || mGenresLower[i];
        sharedGenreCount++;
      }
    }
    if (mode === "genre" && sharedGenreCount === 0) continue;

    // Zero-allocation shared mood count & top-2 display labels
    const rawMoods = movie.moods || [];
    let sharedMoodCount = 0;
    let sm0 = "";
    let sm1 = "";
    if (anchorMoods.size > 0) {
      for (let i = 0; i < mMoodsLower.length; i++) {
        if (anchorMoods.has(mMoodsLower[i])) {
          if (sharedMoodCount === 0) sm0 = rawMoods[i] || mMoodsLower[i];
          else if (sharedMoodCount === 1) sm1 = rawMoods[i] || mMoodsLower[i];
          sharedMoodCount++;
        }
      }
    }

    // Zero-allocation shared cast count & lead overlap
    let sharedCastCount = 0;
    let sc0 = "";
    let sc1 = "";
    let leadCastOverlap = false;
    if (hasAnchorCast) {
      const mCastLower = entry.castListLower;
      const mCastList = entry.castList;
      for (let i = 0; i < mCastLower.length; i++) {
        const rank = anchorCastRank.get(mCastLower[i]);
        if (rank !== undefined) {
          if (sharedCastCount === 0) sc0 = mCastList[i];
          else if (sharedCastCount === 1) sc1 = mCastList[i];
          sharedCastCount++;
          if (rank <= 1) leadCastOverlap = true;
        }
      }
    }
    if (mode === "cast" && sharedCastCount === 0) continue;

    // Zero-allocation shared director count
    let sharedDirCount = 0;
    let sd0 = "";
    if (hasAnchorDirs) {
      const mDirLower = entry.directorListLower;
      const mDirList = entry.directorList;
      for (let i = 0; i < mDirLower.length; i++) {
        if (anchorDirsSet.has(mDirLower[i])) {
          if (sharedDirCount === 0) sd0 = mDirList[i];
          sharedDirCount++;
        }
      }
    }
    if (mode === "director" && sharedDirCount === 0) continue;

    const langFit = assessLanguageFitFast(anchorOrigLang, anchorTeluguEco, entry.origLang, entry.isTeluguEcosystem);
    const sameLang = langFit === "exact";
    const sameOrDubLang = langFit === "exact" || langFit === "dub";

    const movieYear = entry.yearNum;
    const movieDecade = movieYear > 0 ? Math.floor(movieYear / 10) : 0;
    const yearGap = anchorYear > 0 && movieYear > 0 ? Math.abs(movieYear - anchorYear) : 99;

    if (mode === "era" && (!sameOrDubLang || !anchorDecade || movieDecade !== anchorDecade || yearGap > 4)) {
      continue;
    }

    const mPolarity = entry.polarity;
    const mTimeline = entry.timelineTags;

    let sharedTimelineCount = 0;
    let firstSharedTimelineKey = "";
    if (anchorTimelineArr && mTimeline.size > 0) {
      for (let i = 0; i < anchorTimelineArr.length; i++) {
        if (mTimeline.has(anchorTimelineArr[i])) {
          if (sharedTimelineCount === 0) firstSharedTimelineKey = anchorTimelineArr[i];
          sharedTimelineCount++;
        }
      }
    }
    if (mode === "timeline" && yearGap > 3 && sharedTimelineCount === 0) continue;

    // Zero-allocation flat-array TF-IDF cosine dot product
    let plotSim = 0;
    if (anchorPlotVec) {
      const mKeys = entry.plotTermKeys;
      const mWeights = entry.plotTermWeights;
      let dot = 0;
      for (let k = 0; k < mKeys.length; k++) {
        const aw = anchorPlotVec.get(mKeys[k]);
        if (aw !== undefined) dot += aw * mWeights[k];
      }
      plotSim = dot > 1 ? 1 : dot < 0 ? 0 : dot;
    }

    // Exact keyword overlap precision signal
    let sharedKeywordCount = 0;
    if (hasAnchorKeywords && entry.keywordSet.size > 0) {
      const [smallKw, largeKw] =
        anchorKeywords.size <= entry.keywordSet.size
          ? [anchorKeywords, entry.keywordSet]
          : [entry.keywordSet, anchorKeywords];
      for (const kw of smallKw) {
        if (largeKw.has(kw)) sharedKeywordCount++;
      }
    }
    const keywordPrecisionBoost = sharedKeywordCount > 0 ? Math.min(2.8, sharedKeywordCount * 1.15) : 0;

    const genreUnion = anchorGenres.size + mGenreSet.size - sharedGenreCount;
    const genreJaccard = genreUnion > 0 ? sharedGenreCount / genreUnion : 0;
    const primaryGenreMatch = Boolean(anchorPrimaryGenre) && mGenreSet.has(anchorPrimaryGenre);
    const mIsAnimated = mGenreSet.has("animation");
    const mIsFamily = mGenreSet.has("family");
    const inSameFranchise = hasFranchisePeers && franchisePeerIds.has(movie.id);
    const quality = Number(movie.bayesian_quality) || 0;

    const semanticBoost = semanticBoostById ? Math.max(0, Math.min(1, semanticBoostById[movie.id] || 0)) * 3.0 : 0;
    const ottAvailable = entry.ott.availableInIndia;
    // Never penalize movies unavailable on Indian OTT — global/theatrical picks compete strictly on cinema fit
    const tasteTie = hasTaste ? computeTasteTieBreak(movie, entry, tasteModel) : 0;

    // Subtle runtime pacing affinity (tight thrillers match tight thrillers; epics match epics)
    const movieRuntime = typeof movie.runtime === "number" && movie.runtime > 40 ? movie.runtime : 0;
    const runtimeBonus =
      anchorRuntime > 0 && movieRuntime > 0
        ? Math.abs(anchorRuntime - movieRuntime) <= 20
          ? 0.65
          : Math.abs(anchorRuntime - movieRuntime) <= 40
            ? 0.25
            : 0
        : 0;

    // Language affinity bonus: culturally coherent while letting great cross-language cinema shine in "all"
    const langBonus =
      languageScope === "all"
        ? langFit === "exact"
          ? 2.2
          : langFit === "dub"
            ? 1.5
            : 0
        : langFit === "exact"
          ? 4.2
          : langFit === "dub"
            ? 2.6
            : 0;

    // Live-action vs animated guard (prevents LEGO/animated spin-offs from crowding live-action anchors)
    const liveActionAnimatedPenalty =
      !anchorIsAnimated && mIsAnimated && !inSameFranchise
        ? -9
        : !anchorIsAnimated && mIsAnimated && inSameFranchise && mode === "all"
          ? -6
          : 0;
    const mediumToneMismatchPenalty =
      !anchorIsAnimated && anchorPolarity === "dark" && (mIsAnimated || mIsFamily) && !inSameFranchise
        ? -12
        : liveActionAnimatedPenalty;
    const oppositePolarityPenalty =
      anchorPolarity === "dark" && mPolarity === "light" && !inSameFranchise
        ? -8
        : anchorPolarity === "light" && mPolarity === "dark" && !inSameFranchise
          ? -6
          : 0;

    let score = 0;
    let reason = "";

    switch (mode) {
      case "genre": {
        score =
          sharedGenreCount * 3.2 +
          genreJaccard * 2.4 +
          (primaryGenreMatch ? 2.6 : 0) +
          plotSim * 3.2 +
          keywordPrecisionBoost * 0.7 +
          semanticBoost +
          langBonus * 0.75 +
          quality +
          tasteTie * 0.5 +
          mediumToneMismatchPenalty;
        const gLabel = sg1 ? `${sg0} · ${sg1}` : sg0;
        reason = langFit === "dub" ? `${gLabel} · Telugu Dub` : gLabel;
        break;
      }
      case "cast": {
        score =
          sharedCastCount * 4.6 +
          (leadCastOverlap ? 2.8 : 0) +
          (inSameFranchise ? 3.5 : 0) +
          sharedGenreCount * 0.8 +
          langBonus * 0.5 +
          quality;
        reason = sc1 ? `With ${sc0}, ${sc1}` : `With ${sc0}`;
        break;
      }
      case "director": {
        score =
          sharedDirCount * 7.5 +
          (inSameFranchise ? 3.0 : 0) +
          sharedGenreCount * 0.8 +
          langBonus * 0.4 +
          quality;
        reason = `Dir. ${sd0}`;
        break;
      }
      case "vibe": {
        if (sharedMoodCount === 0 && mPolarity !== anchorPolarity && plotSim < 0.12 && sharedKeywordCount === 0) {
          continue;
        }
        const polarityBonus = mPolarity === anchorPolarity && anchorPolarity !== "neutral" ? 3.5 : 0;
        score =
          sharedMoodCount * 3.2 +
          polarityBonus +
          plotSim * 4.4 +
          keywordPrecisionBoost * 0.8 +
          semanticBoost +
          langBonus * 0.65 +
          quality +
          tasteTie * 0.5 +
          mediumToneMismatchPenalty +
          oppositePolarityPenalty;
        reason =
          sharedMoodCount > 0
            ? sm1
              ? `${sm0} · ${sm1}`
              : sm0
            : plotSim >= 0.16 || sharedKeywordCount >= 2
              ? "Similar story & tone"
              : `${anchorPolarity === "dark" ? "Dark & Gritty" : "Warm & Light"} vibe`;
        break;
      }
      case "era": {
        score =
          (5 - yearGap) * 2.1 +
          sharedGenreCount * 1.6 +
          (sameLang ? 1.2 : 0.4) +
          plotSim * 2.5 +
          keywordPrecisionBoost * 0.4 +
          quality;
        reason = `${(movie.lang_code || "").toUpperCase()} · ${movie.year}`;
        break;
      }
      case "timeline": {
        const closeYears = yearGap <= 3;
        score =
          (closeYears ? (4 - yearGap) * 2.2 : 0) +
          sharedTimelineCount * 3.5 +
          langBonus * 0.65 +
          sharedGenreCount * 1.1 +
          plotSim * 2.2 +
          keywordPrecisionBoost * 0.5 +
          quality;
        reason =
          sharedTimelineCount > 0
            ? TIMELINE_LABEL_BY_KEY.get(firstSharedTimelineKey) || `${movie.year}`
            : `Released ${movie.year}`;
        break;
      }
      case "all":
      default: {
        if (
          !inSameFranchise &&
          sharedDirCount === 0 &&
          sharedCastCount === 0 &&
          sharedGenreCount === 0 &&
          sharedMoodCount === 0 &&
          sharedKeywordCount === 0 &&
          plotSim < 0.14
        ) {
          continue;
        }
        const polarityBonus = mPolarity === anchorPolarity && anchorPolarity !== "neutral" ? 2.8 : 0;
        const franchiseBonus = inSameFranchise
          ? !anchorIsAnimated && mIsAnimated
            ? 3.0
            : 14.0
          : 0;
        // Multi-signal coherence synergy: rewards true narrative/tonal twins over shallow single-signal matches
        const thematicAlignment = plotSim >= 0.14 || sharedKeywordCount >= 2;
        const multiSignalSynergy =
          (thematicAlignment && primaryGenreMatch && mPolarity === anchorPolarity ? 1.6 : 0) +
          (sharedDirCount > 0 && primaryGenreMatch ? 0.9 : 0);

        score =
          franchiseBonus +
          sharedDirCount * 6.5 +
          sharedCastCount * 3.8 +
          (leadCastOverlap ? 2.4 : 0) +
          sharedGenreCount * 2.0 +
          genreJaccard * 2.6 +
          (primaryGenreMatch ? 1.8 : 0) +
          sharedMoodCount * 2.4 +
          polarityBonus +
          plotSim * 5.4 +
          keywordPrecisionBoost +
          multiSignalSynergy +
          semanticBoost +
          langBonus +
          runtimeBonus +
          (yearGap <= 3 ? 0.8 : 0) +
          sharedTimelineCount * 1.2 +
          quality * 1.1 +
          tasteTie +
          mediumToneMismatchPenalty +
          oppositePolarityPenalty;

        if (inSameFranchise) reason = franchiseLabel;
        else if (sharedDirCount > 0) reason = `Dir. ${sd0}`;
        else if (sharedCastCount > 0) reason = `With ${sc0}`;
        else if ((plotSim >= 0.2 || sharedKeywordCount >= 2) && sharedGenreCount > 0) {
          reason = `Similar plot · ${sg0}`;
        } else if (sharedMoodCount > 0) reason = sm1 ? `${sm0} · ${sm1}` : sm0;
        else if (sharedGenreCount > 0) reason = sg1 ? `${sg0} · ${sg1}` : sg0;
        else reason = "Similar story & themes";
        break;
      }
    }

    if (score <= 0 && mode !== "cast" && mode !== "director") continue;
    const item: SimilarMovieMatch = {
      movie,
      score: Math.round(score * 10000) / 10000,
      reason,
      indiaAvailable: ottAvailable,
    };
    if (sameOrDubLang || inSameFranchise) {
      sameLangBucket.push(item);
    } else {
      crossLangBucket.push(item);
    }
  }

  let merged: SimilarMovieMatch[];
  if (languageScope === "same") {
    sameLangBucket.sort((a, b) => b.score - a.score || a.movie.id - b.movie.id);
    // Strictly prioritize same-language & dub-compatible matches; only backfill cross-language if < 6 matches exist
    if (sameLangBucket.length >= Math.min(6, limit)) {
      merged = sameLangBucket;
    } else {
      crossLangBucket.sort((a, b) => b.score - a.score || a.movie.id - b.movie.id);
      merged = [...sameLangBucket, ...crossLangBucket];
    }
  } else {
    // Single sort over combined pool (eliminates 2 redundant O(N log N) sorts)
    for (let i = 0; i < crossLangBucket.length; i++) {
      sameLangBucket.push(crossLangBucket[i]);
    }
    sameLangBucket.sort((a, b) => b.score - a.score || a.movie.id - b.movie.id);
    merged = sameLangBucket;
  }

  // Enforce director fatigue cap in "all" mode so one filmmaker never floods the grid
  // (never cap franchise peers or explicit "director" mode!)
  let finalList: SimilarMovieMatch[];
  if (mode === "all" && maxPerDirector > 0) {
    const picked: SimilarMovieMatch[] = [];
    const dirCounts: Record<string, number> = {};
    for (let i = 0; i < merged.length; i++) {
      if (picked.length >= limit) break;
      const item = merged[i];
      const isFranchise = franchisePeerIds.has(item.movie.id);
      const dir = (item.movie.director || "").trim().toLowerCase();
      if (!isFranchise && dir && (dirCounts[dir] || 0) >= maxPerDirector) {
        continue;
      }
      if (dir) dirCounts[dir] = (dirCounts[dir] || 0) + 1;
      picked.push(item);
    }
    finalList = picked;
  } else {
    finalList = merged.slice(0, limit);
  }

  // Calibrate human-readable matchPct (62..98%) relative to top score
  const topScore = Math.max(finalList[0]?.score || 1, 10);
  const calibrated = finalList.map((item, idx) => {
    const isFranchise = franchisePeerIds.has(item.movie.id);
    const ratio = Math.max(0, Math.min(1, item.score / topScore));
    const computed = isFranchise
      ? 97 - Math.min(5, idx)
      : Math.round(66 + ratio * 28);
    return {
      ...item,
      matchPct: Math.max(62, Math.min(98, computed)),
    };
  });

  if (canMemo && catalogMemo) {
    if (catalogMemo.size >= RANK_MEMO_MAX) {
      const oldest = catalogMemo.keys().next().value;
      if (oldest) catalogMemo.delete(oldest);
    }
    catalogMemo.set(memoKey, calibrated);
  }

  return calibrated;
}
