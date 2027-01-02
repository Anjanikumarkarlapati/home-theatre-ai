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
import { orderInvariantFuzzyScore, resolveEffectiveMinYear } from "@/lib/nlpTokenizer";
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

export interface SimilarMatchBreakdown {
  sharedGenres: string[];
  sharedMoods: string[];
  sharedCast: string[];
  sharedDirector: string | null;
  sharedKeywords: string[];
  plotSimilarityPct: number;
  sameFranchise: boolean;
  sameEra: boolean;
  sameLanguage: boolean;
  tasteAligned: boolean;
  signals: string[];
  /** 4-Axis Similarity Breakdown (0-100): Story/Theme, Craft/Director/Cast, Vibe/Tone, Personal Taste */
  themePct?: number;
  craftPct?: number;
  moodPct?: number;
  tastePct?: number;
  /** True when candidate is an under-the-radar high-craft twin rather than generic mainstream hype */
  antiHypeGem?: boolean;
}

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
  /** Structured explanation of every shared craft, plot, cast, genre, and taste signal. */
  matchBreakdown?: SimilarMatchBreakdown;
}

export interface SimilarPersonaHint {
  id?: string;
  label?: string;
  preferredGenres?: string[];
  preferredMoods?: string[];
  maxRuntimeMin?: number | null;
}

export interface SimilarRankOptions {
  languageScope?: SimilarLanguageScope;
  activeLang?: "all" | "te" | "hi" | "en";
  tasteModel?: TasteModel | null;
  /** Optional active MiroFish user persona for subtle tie-breaking without overriding cinema fit */
  persona?: SimilarPersonaHint | null;
  /** Optional server-side Neon pgvector cosine boosts (tmdb_id -> [0, 1]) */
  semanticBoostById?: Record<number, number> | null;
  /** When true, franchise mode keeps already-watched/rated chapters visible in chronological order */
  includeWatchedInFranchise?: boolean;
  /** Max results per director in "all" mode (default 2 per recsys_contract.json) */
  maxPerDirector?: number;
  /**
   * Pure cinema-fit mode (default true on Similar page): 0% personal taste/persona bias,
   * zero watched/watchlist exclusions, and strict native language matching when languageScope="same".
   */
  pureCinema?: boolean;
  /** When true (or when pureCinema=true), languageScope="same" enforces strict native original_language match. */
  strictNativeLanguage?: boolean;
  /** Explicit pre-2000 opt-in (defaults to false -> year >= 2000 gate). */
  allowPre2000?: boolean;
  /** Optional explicit user toggle to hide already-watched titles even in Pure Cinema mode (default false). */
  hideWatched?: boolean;
  /** Optional set of explicitly disliked IDs to suppress when user opts into personal filtering. */
  suppressDislikedIds?: Set<number> | null;
}

export const SIMILAR_MATCH_OPTIONS: Array<{
  key: SimilarMatchMode;
  label: string;
  description: string;
}> = [
  { key: "all", label: "All Similar", description: "Balanced language, franchise, craft & plot match" },
  { key: "franchise", label: "Same Franchise", description: "Sequels, prequels & cinematic universe" },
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
  [/\bdrishiyam\b/gi, "drishyam"],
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

const MOOD_LABEL_CACHE = new Map<string, string>();
function formatMoodLabel(raw: string): string {
  const cached = MOOD_LABEL_CACHE.get(raw);
  if (cached !== undefined) return cached;
  const cleaned = raw.trim().replace(/[_-]+/g, " ");
  const out = cleaned ? cleaned.replace(/\b\w/g, (ch) => ch.toUpperCase()) : "";
  if (MOOD_LABEL_CACHE.size < 128) MOOD_LABEL_CACHE.set(raw, out);
  return out;
}

const DARK_MOOD_KEYS = new Set(["dark", "gritty", "noir", "edge_of_seat", "edge-of-seat", "intense", "suspense", "tense"]);
const LIGHT_MOOD_KEYS = new Set(["feel-good", "feel_good", "light", "lighthearted", "wholesome", "breezy", "fun", "heartwarming"]);
const EFFECTIVE_POLARITY_CACHE = new WeakMap<PrecomputedMovieEntry, TonePolarity>();

function getEffectivePolarity(entry: PrecomputedMovieEntry): TonePolarity {
  if (entry.polarity !== "neutral") return entry.polarity;
  const hit = EFFECTIVE_POLARITY_CACHE.get(entry);
  if (hit !== undefined) return hit;
  let hasDark = false;
  let hasLight = false;
  const moods = entry.moodsLower;
  for (let i = 0; i < moods.length; i++) {
    const mk = moods[i];
    if (DARK_MOOD_KEYS.has(mk)) hasDark = true;
    else if (LIGHT_MOOD_KEYS.has(mk)) hasLight = true;
  }
  const result: TonePolarity =
    hasDark && !hasLight ? "dark" : hasLight && !hasDark ? "light" : "neutral";
  EFFECTIVE_POLARITY_CACHE.set(entry, result);
  return result;
}

const POLARITY_CACHE = new WeakMap<Movie, TonePolarity>();
const TIMELINE_CACHE = new WeakMap<Movie, Set<string>>();

/**
 * 12-bit precompiled Cinema Narrative Archetypes for O(1) bitwise trope precision.
 * Captures canonical narrative sub-genres that pure bag-of-words TF-IDF misses across synonyms.
 */
const NARRATIVE_ARCHETYPES: ReadonlyArray<{ bit: number; label: string; re: RegExp }> = [
  { bit: 1 << 0, label: "Investigation", re: /\b(detective|serial killer|homicide|murder mystery|forensic|investigat\w*|whodunit|cold case|missing person|cop|police officer)\b/i },
  { bit: 1 << 1, label: "Heist & Con", re: /\b(heist|bank robbery|vault|con artist|scam|mastermind|robbery|counterfeit|smuggl\w*)\b/i },
  { bit: 1 << 2, label: "Espionage", re: /\b(spy|espionage|secret agent|raw agent|intelligence agency|undercover|covert|assassin|hitman|mi6|cia)\b/i },
  { bit: 1 << 3, label: "Mythological Epic", re: /\b(mytholog\w*|kingdom|empire|dynasty|ancient|warrior|throne|prophecy|reincarnation|divine|folklore|devotional)\b/i },
  { bit: 1 << 4, label: "Courtroom & Justice", re: /\b(courtroom|lawyer|attorney|trial|verdict|judge|wrongful\w*|legal battle|justice system)\b/i },
  { bit: 1 << 5, label: "Time & Sci-Fi", re: /\b(time travel|time loop|multiverse|wormhole|parallel universe|artificial intelligence|cyberpunk|dystopi\w*|spacecraft|astronaut|alien)\b/i },
  { bit: 1 << 6, label: "Survival", re: /\b(survival|stranded|wilderness|shipwreck|apocalypse|pandemic|outbreak|trapped|rescue mission|hostage)\b/i },
  { bit: 1 << 7, label: "Sports Drama", re: /\b(cricket|boxing|wrestling|football|championship|tournament|coach|athlete|kabaddi|underdog team|olympic)\b/i },
  { bit: 1 << 8, label: "Gangster Underworld", re: /\b(gangster|mafia|cartel|underworld|crime syndicate|don|mob boss|drug lord|turf war)\b/i },
  { bit: 1 << 9, label: "Family Bonds", re: /\b(father-daughter|father-son|mother-son|joint family|family drama|estranged father|single father|wedding|parenthood)\b/i },
  { bit: 1 << 10, label: "Coming of Age", re: /\b(coming of age|college|campus|friendship|teenage|first love|hostel|school days|growing up|youth)\b/i },
  { bit: 1 << 11, label: "Supernatural Horror", re: /\b(haunted|possession|exorcism|ghost|curse|paranormal|occult|demon|witch|supernatural)\b/i },
];

const ARCHETYPE_MASK_CACHE = new WeakMap<Movie, number>();

function getNarrativeArchetypeMask(movie: Movie, blob: string): number {
  const hit = ARCHETYPE_MASK_CACHE.get(movie);
  if (hit !== undefined) return hit;
  let mask = 0;
  for (let i = 0; i < NARRATIVE_ARCHETYPES.length; i++) {
    if (NARRATIVE_ARCHETYPES[i].re.test(blob)) {
      mask |= NARRATIVE_ARCHETYPES[i].bit;
    }
  }
  ARCHETYPE_MASK_CACHE.set(movie, mask);
  return mask;
}

function countBits12(mask: number): number {
  let n = mask;
  let count = 0;
  while (n !== 0) {
    n &= n - 1;
    count++;
  }
  return count;
}

function firstArchetypeLabel(mask: number): string | null {
  if (mask === 0) return null;
  for (let i = 0; i < NARRATIVE_ARCHETYPES.length; i++) {
    if ((mask & NARRATIVE_ARCHETYPES[i].bit) !== 0) {
      return NARRATIVE_ARCHETYPES[i].label;
    }
  }
  return null;
}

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
    else {
      const oi = Math.max(
        orderInvariantFuzzyScore(q, movie.title),
        movie.original_title ? orderInvariantFuzzyScore(q, movie.original_title) : 0
      );
      if (oi >= 0.68) rank = 58 + oi * 40;
      else if (entry.directorNorm.includes(q)) rank = 48;
      else if (entry.castNorms.some((c) => c.norm.includes(q))) rank = 42;
    }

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
  for (let i = 0; i < gList.length; i++) aff += (model.genreWeights[gList[i]] || 0) * 0.3;
  const mList = entry ? entry.moodsLower : (movie.moods || []).map(norm);
  for (let i = 0; i < mList.length; i++) aff += (model.moodWeights[mList[i]] || 0) * 0.3;
  if (movie.director) {
    const dirKey = entry ? entry.directorListLower[0] || norm(movie.director) : norm(movie.director);
    aff += (model.directorWeights[dirKey] || 0) * 0.4;
  }
  if (model.actorWeights) {
    const actors = entry ? entry.castListLower : splitPeopleFast(movie.cast).map(norm);
    const maxA = Math.min(4, actors.length);
    for (let i = 0; i < maxA; i++) {
      aff += (model.actorWeights[actors[i]] || 0) * 0.32;
    }
  }
  if (model.keywordWeights && entry && entry.keywordSet.size > 0) {
    let checked = 0;
    for (const kw of entry.keywordSet) {
      aff += (model.keywordWeights[kw] || 0) * 0.16;
      checked += 1;
      if (checked >= 6) break;
    }
  }
  // Bounded personalization tie-break in [-1.4, +1.5] so anchor similarity stays primary
  return Math.max(-1.4, Math.min(1.5, aff * 0.42));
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
  const languageScope: SimilarLanguageScope = options?.languageScope ?? "all";
  const maxPerDirector = options?.maxPerDirector ?? 2;
  const pureCinema = options?.pureCinema === true;
  const strictNativeLanguage = options?.strictNativeLanguage ?? pureCinema;
  const effectiveMinYear = resolveEffectiveMinYear({
    allowPre2000Override: options?.allowPre2000,
  }).minYear;
  const tasteModel = pureCinema ? null : (options?.tasteModel ?? null);
  const persona = pureCinema ? null : (options?.persona ?? null);
  const effectiveExcludedIds = (() => {
    if (pureCinema) {
      if (!options?.hideWatched) return undefined;
      const merged = new Set<number>(excludedIds ?? []);
      const modelExcluded = options?.tasteModel?.excludedIds;
      if (modelExcluded) {
        for (const id of modelExcluded) merged.add(id);
      }
      return merged.size > 0 ? merged : undefined;
    }
    if (options?.hideWatched && options?.tasteModel?.excludedIds?.size) {
      const merged = new Set<number>(excludedIds ?? []);
      for (const id of options.tasteModel.excludedIds) merged.add(id);
      return merged;
    }
    return excludedIds;
  })();
  const suppressDislikedIds = options?.suppressDislikedIds ?? null;
  const semanticBoostById = options?.semanticBoostById ?? null;

  // Ultra-fast <0.01ms memo fast-path checked BEFORE index/franchise lookups
  const canMemo =
    mode !== "franchise" &&
    !tasteModel &&
    !persona &&
    !semanticBoostById &&
    !suppressDislikedIds &&
    (!effectiveExcludedIds || effectiveExcludedIds.size <= 48);
  let memoKey = "";
  let catalogMemo: Map<string, SimilarMovieMatch[]> | undefined;
  if (canMemo) {
    catalogMemo = RANK_MEMO.get(catalog);
    if (!catalogMemo) {
      catalogMemo = new Map();
      RANK_MEMO.set(catalog, catalogMemo);
    }
    memoKey = `${anchor.id}|${mode}|${languageScope}|${strictNativeLanguage ? 1 : 0}|${effectiveMinYear}|${options?.activeLang || ""}|${limit}|${maxPerDirector}|${buildExcludedSignature(effectiveExcludedIds)}`;
    const cached = catalogMemo.get(memoKey);
    if (cached) return cached;
  }

  const fastIdx = getCatalogFastIndex(catalog);
  const franchise: FranchiseResolution | null = resolveMovieFranchiseCached(anchor, catalog);

  if (mode === "franchise") {
    if (!franchise) return [];
    const keepWatched = pureCinema || (options?.includeWatchedInFranchise ?? false);
    const minYear = effectiveMinYear;
    const aEntry = fastIdx.entryById.get(anchor.id);
    const aGenres = aEntry ? aEntry.genreSet : new Set((anchor.genres || []).map(norm));
    const aMoods = aEntry ? aEntry.moodSet : new Set((anchor.moods || []).map(norm));
    const aCast = aEntry ? new Set(aEntry.castListLower) : new Set(splitPeopleFast(anchor.cast).map(norm));
    const aDirs = aEntry ? new Set(aEntry.directorListLower) : new Set(splitPeopleFast(anchor.director).map(norm));
    const aKws = aEntry
      ? aEntry.keywordSet
      : new Set((anchor.keywords || []).map(fastNormalize).filter((k) => k.length >= 3));
    const aYear = aEntry ? aEntry.yearNum : Number(anchor.year) || 0;
    const aLang = aEntry ? aEntry.origLang : getOriginalLanguage(anchor) || norm(anchor.lang_code || "");
    return franchise.movies
      .filter((m) => {
        if (m.is_released === false) return false;
        const yr = parseInt(String(m.year || m.release_date || "").slice(0, 4), 10);
        if (Number.isFinite(yr) && yr > 0 && yr < minYear) return false;
        return keepWatched ? true : !(excludedIds && excludedIds.has(m.id));
      })
      .slice(0, limit)
      .map((movie, idx) => {
        const mEntry = fastIdx.entryById.get(movie.id);
        const sharedGenres = (movie.genres || []).filter((g) => aGenres.has(norm(g))).slice(0, 3);
        const sharedMoods = (movie.moods || []).filter((md) => aMoods.has(norm(md))).slice(0, 2);
        const sharedCast = (mEntry ? mEntry.castList : splitPeopleFast(movie.cast))
          .filter((c) => aCast.has(norm(c)))
          .slice(0, 3);
        const mDirs = mEntry ? mEntry.directorList : splitPeopleFast(movie.director);
        const sharedDirector = mDirs.find((d) => aDirs.has(norm(d))) ?? null;
        const sharedKeywords = (movie.keywords || [])
          .filter((kw) => {
            const nk = fastNormalize(kw);
            return nk.length >= 3 && aKws.has(nk);
          })
          .slice(0, 4);
        const mYear = mEntry ? mEntry.yearNum : Number(movie.year) || 0;
        const mLang = mEntry ? mEntry.origLang : getOriginalLanguage(movie) || norm(movie.lang_code || "");
        const signals = [franchise.franchiseLabel];
        if (sharedDirector) signals.push(`Same Director · ${sharedDirector}`);
        if (sharedCast.length > 0) signals.push(`Shared Cast · ${sharedCast[0]}`);
        if (sharedKeywords.length > 0) signals.push(`Themes: ${sharedKeywords.slice(0, 2).join(", ")}`);
        return {
          movie,
          score: 100 - idx * 0.5,
          reason: `${franchise.franchiseLabel}${movie.year ? ` · ${movie.year}` : ""}`,
          matchPct: Math.max(90, 98 - idx),
          indiaAvailable: (mEntry?.ott.availableInIndia) ?? (movie.platforms || []).length > 0,
          matchBreakdown: {
            sharedGenres: sharedGenres.length > 0 ? sharedGenres : (movie.genres || []).slice(0, 3),
            sharedMoods: sharedMoods.map(formatMoodLabel),
            sharedCast,
            sharedDirector,
            sharedKeywords,
            plotSimilarityPct: Math.max(82, Math.round(fastIdx.plotCosine(anchor.id, movie.id) * 185)),
            sameFranchise: true,
            sameEra: aYear > 0 && mYear > 0 && Math.abs(aYear - mYear) <= 4,
            sameLanguage: Boolean(aLang && mLang === aLang),
            tasteAligned: false,
            signals: signals.slice(0, 4),
          },
        };
      });
  }

  const personaGenreSet =
    persona?.preferredGenres && persona.preferredGenres.length > 0
      ? new Set(persona.preferredGenres.map(norm).filter(Boolean))
      : null;
  const personaMoodSet =
    persona?.preferredMoods && persona.preferredMoods.length > 0
      ? new Set(persona.preferredMoods.map(norm).filter(Boolean))
      : null;
  const personaMaxRuntime =
    typeof persona?.maxRuntimeMin === "number" && persona.maxRuntimeMin > 0
      ? persona.maxRuntimeMin
      : null;

  const anchorEntry = fastIdx.entryById.get(anchor.id);
  const anchorGenresArr = anchorEntry
    ? anchorEntry.genresLower
    : (anchor.genres || []).map(norm).filter(Boolean);
  const anchorGenres = anchorEntry ? anchorEntry.genreSet : new Set(anchorGenresArr);
  const anchorPrimaryGenre = anchorGenresArr[0] || "";
  const anchorIsAnimated = anchorGenres.has("animation");
  const anchorIsDocumentary = anchorGenres.has("documentary");
  const anchorIsSeriousSpeculative =
    (anchorGenres.has("crime") ||
      anchorGenres.has("thriller") ||
      anchorGenres.has("mystery") ||
      anchorGenres.has("horror") ||
      anchorGenres.has("sci-fi")) &&
    !anchorGenres.has("comedy") &&
    !anchorGenres.has("romance");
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
  let effAnchorPolarity: TonePolarity = anchorPolarity;
  if (anchorEntry) {
    effAnchorPolarity = getEffectivePolarity(anchorEntry);
  } else if (effAnchorPolarity === "neutral") {
    let hasDark = false;
    let hasLight = false;
    for (const mk of anchorMoods) {
      if (DARK_MOOD_KEYS.has(mk)) hasDark = true;
      else if (LIGHT_MOOD_KEYS.has(mk)) hasLight = true;
    }
    if (hasDark && !hasLight) effAnchorPolarity = "dark";
    else if (hasLight && !hasDark) effAnchorPolarity = "light";
  }
  const anchorTimeline = anchorEntry
    ? anchorEntry.timelineTags
    : timelineTagsFallback(anchor, anchorBlob);
  const anchorTimelineArr = anchorTimeline.size > 0 ? Array.from(anchorTimeline) : null;
  const anchorArchetypeMask = getNarrativeArchetypeMask(anchor, anchorBlob);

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
  const hasExcluded = Boolean(effectiveExcludedIds && effectiveExcludedIds.size > 0);
  const hasTaste = Boolean(tasteModel && tasteModel.signalCount > 0);

  // Populate O(1) typed-array scratch buffers from anchorEntry (always cleaned up in try/finally)
  const plotScratch = fastIdx.plotScratch;
  const keywordScratch = fastIdx.keywordScratch;
  const castRankScratch = fastIdx.castRankScratch;
  const directorScratch = fastIdx.directorScratch;
  const useFastPlot = Boolean(anchorEntry && anchorEntry.plotTermIds.length > 0);
  const useFastKw = Boolean(anchorEntry && anchorEntry.keywordIds.length > 0);
  const useFastCast = Boolean(anchorEntry && anchorEntry.castIds.length > 0);
  const useFastDir = Boolean(anchorEntry && anchorEntry.directorIds.length > 0);

  if (useFastPlot && anchorEntry) {
    const ids = anchorEntry.plotTermIds;
    const wts = anchorEntry.plotTermWeights;
    for (let i = 0; i < ids.length; i++) plotScratch[ids[i]] = wts[i];
  }
  if (useFastKw && anchorEntry) {
    const ids = anchorEntry.keywordIds;
    for (let i = 0; i < ids.length; i++) keywordScratch[ids[i]] = 1;
  }
  if (useFastCast && anchorEntry) {
    const ids = anchorEntry.castIds;
    for (let i = 0; i < ids.length; i++) {
      if (castRankScratch[ids[i]] === -1) castRankScratch[ids[i]] = i;
    }
  }
  if (useFastDir && anchorEntry) {
    const ids = anchorEntry.directorIds;
    for (let i = 0; i < ids.length; i++) directorScratch[ids[i]] = 1;
  }

  try {
  for (let cIdx = 0; cIdx < candidateEntries.length; cIdx++) {
    const entry = candidateEntries[cIdx];
    const movie = entry.movie;
    if (movie.id === anchor.id) continue;
    if (entry.yearNum > 0 && entry.yearNum < effectiveMinYear) continue;
    if (hasExcluded && effectiveExcludedIds!.has(movie.id)) continue;
    if (suppressDislikedIds && suppressDislikedIds.has(movie.id)) continue;
    if (!pureCinema && tasteModel?.negativeIds.has(movie.id)) continue;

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

    // O(1) typed-array shared cast count & lead overlap
    let sharedCastCount = 0;
    let sc0 = "";
    let sc1 = "";
    let leadCastOverlap = false;
    if (useFastCast) {
      const mCastIds = entry.castIds;
      const mCastList = entry.castList;
      for (let i = 0; i < mCastIds.length; i++) {
        const rank = castRankScratch[mCastIds[i]];
        if (rank >= 0) {
          if (sharedCastCount === 0) sc0 = mCastList[i];
          else if (sharedCastCount === 1) sc1 = mCastList[i];
          sharedCastCount++;
          if (rank <= 1) leadCastOverlap = true;
        }
      }
    } else if (hasAnchorCast) {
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

    // O(1) typed-array shared director count
    let sharedDirCount = 0;
    let sd0 = "";
    if (useFastDir) {
      const mDirIds = entry.directorIds;
      const mDirList = entry.directorList;
      for (let i = 0; i < mDirIds.length; i++) {
        if (directorScratch[mDirIds[i]] === 1) {
          if (sharedDirCount === 0) sd0 = mDirList[i];
          sharedDirCount++;
        }
      }
    } else if (hasAnchorDirs) {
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

    const mPolarity = entry.effectivePolarity;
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

    // O(1) typed-array TF-IDF cosine dot product (eliminates Map.get string hashing in hot loop)
    let plotSim = 0;
    if (useFastPlot) {
      const mIds = entry.plotTermIds;
      const mWeights = entry.plotTermWeights;
      let dot = 0;
      for (let k = 0; k < mIds.length; k++) {
        const aw = plotScratch[mIds[k]];
        if (aw !== 0) dot += aw * mWeights[k];
      }
      plotSim = dot > 1 ? 1 : dot < 0 ? 0 : dot;
    } else if (anchorPlotVec) {
      const mKeys = entry.plotTermKeys;
      const mWeights = entry.plotTermWeights;
      let dot = 0;
      for (let k = 0; k < mKeys.length; k++) {
        const aw = anchorPlotVec.get(mKeys[k]);
        if (aw !== undefined) dot += aw * mWeights[k];
      }
      plotSim = dot > 1 ? 1 : dot < 0 ? 0 : dot;
    }

    // O(1) typed-array exact keyword overlap precision signal
    let sharedKeywordCount = 0;
    if (useFastKw) {
      const mKwIds = entry.keywordIds;
      for (let k = 0; k < mKwIds.length; k++) {
        if (keywordScratch[mKwIds[k]] === 1) sharedKeywordCount++;
      }
    } else if (hasAnchorKeywords && entry.keywordSet.size > 0) {
      if (anchorKeywords.size <= entry.keywordSet.size) {
        for (const kw of anchorKeywords) {
          if (entry.keywordSet.has(kw)) sharedKeywordCount++;
        }
      } else {
        for (const kw of entry.keywordSet) {
          if (anchorKeywords.has(kw)) sharedKeywordCount++;
        }
      }
    }
    const keywordPrecisionBoost = sharedKeywordCount > 0 ? Math.min(2.8, sharedKeywordCount * 1.15) : 0;

    const genreUnion = anchorGenres.size + mGenreSet.size - sharedGenreCount;
    const genreJaccard = genreUnion > 0 ? sharedGenreCount / genreUnion : 0;
    const primaryGenreMatch = Boolean(anchorPrimaryGenre) && mGenreSet.has(anchorPrimaryGenre);
    const mIsAnimated = entry.isAnimated;
    const mIsDocumentary = entry.isDocumentary;
    const mIsFamily = entry.isFamily;
    const inSameFranchise = hasFranchisePeers && franchisePeerIds.has(movie.id);
    const quality = Number(movie.bayesian_quality) || 0;

    const sharedArchetypeMask =
      anchorArchetypeMask !== 0
        ? anchorArchetypeMask & getNarrativeArchetypeMask(movie, entry.plotBlob)
        : 0;
    const sharedArchetypeCount = sharedArchetypeMask !== 0 ? countBits12(sharedArchetypeMask) : 0;
    const archetypeBoost = sharedArchetypeCount > 0 ? Math.min(3.3, sharedArchetypeCount * 1.65) : 0;

    // Contrastive semantic embedding scaling: sharpens separation for real 768d cosine similarity ([0.45..0.95])
    // while remaining fully compatible with normalized [0..1] boosts
    let semanticBoost = 0;
    if (semanticBoostById) {
      const rawSem = Math.max(0, Math.min(1, semanticBoostById[movie.id] || 0));
      if (rawSem > 0) {
        const contrastive = rawSem > 0.45 ? ((rawSem - 0.45) / 0.55) * 4.8 : 0;
        const linear = rawSem * 2.4;
        semanticBoost = Math.max(linear, contrastive);
        if (rawSem >= 0.72 && (sharedGenreCount > 0 || sharedArchetypeCount > 0)) {
          semanticBoost += 1.1;
        }
      }
    }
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

    // Live-action vs animated AND documentary vs fiction isolation guards
    const documentaryMismatchPenalty =
      anchorIsDocumentary !== mIsDocumentary && !inSameFranchise ? -10 : 0;
    const liveActionAnimatedPenalty =
      !anchorIsAnimated && mIsAnimated && !inSameFranchise
        ? -9
        : !anchorIsAnimated && mIsAnimated && inSameFranchise && mode === "all"
          ? -6
          : 0;
    const mediumToneMismatchPenalty =
      (!anchorIsAnimated && effAnchorPolarity === "dark" && (mIsAnimated || mIsFamily) && !inSameFranchise
        ? -12
        : liveActionAnimatedPenalty) + documentaryMismatchPenalty;
    const oppositePolarityPenalty =
      effAnchorPolarity === "dark" && mPolarity === "light" && !inSameFranchise
        ? -8
        : effAnchorPolarity === "light" && mPolarity === "dark" && !inSameFranchise
          ? -6
          : 0;

    // Genre-contradiction guard: prevent pure comedy/romance titles from intruding on serious thrillers/sci-fi
    const mIsPureLightRomCom = entry.isPureLightRomCom;
    const genreContradictionPenalty =
      anchorIsSeriousSpeculative &&
      mIsPureLightRomCom &&
      sharedGenreCount === 0 &&
      !inSameFranchise &&
      sharedDirCount === 0
        ? -6.5
        : 0;

    // Gentle MiroFish persona tie-breaker (max +1.35; only applies when candidate has genuine cinema similarity)
    let personaTie = 0;
    if (persona && (sharedGenreCount > 0 || sharedMoodCount > 0 || sharedDirCount > 0 || plotSim >= 0.14)) {
      if (personaGenreSet) {
        for (let i = 0; i < mGenresLower.length; i++) {
          if (personaGenreSet.has(mGenresLower[i])) {
            personaTie += 0.45;
            break;
          }
        }
      }
      if (personaMoodSet) {
        for (let i = 0; i < mMoodsLower.length; i++) {
          if (personaMoodSet.has(mMoodsLower[i])) {
            personaTie += 0.45;
            break;
          }
        }
      }
      if (personaMaxRuntime && movieRuntime > 0 && movieRuntime <= personaMaxRuntime) {
        personaTie += 0.45;
      }
    }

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
          archetypeBoost * 0.5 +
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
        if (
          sharedMoodCount === 0 &&
          mPolarity !== effAnchorPolarity &&
          plotSim < 0.12 &&
          sharedKeywordCount === 0 &&
          sharedArchetypeCount === 0
        ) {
          continue;
        }
        const polarityBonus = mPolarity === effAnchorPolarity && effAnchorPolarity !== "neutral" ? 3.5 : 0;
        score =
          sharedMoodCount * 3.2 +
          polarityBonus +
          plotSim * 4.4 +
          keywordPrecisionBoost * 0.8 +
          archetypeBoost * 0.75 +
          runtimeBonus * 0.6 +
          semanticBoost +
          langBonus * 0.65 +
          quality +
          tasteTie * 0.5 +
          mediumToneMismatchPenalty +
          oppositePolarityPenalty;
        const mLabel0 = formatMoodLabel(sm0);
        const mLabel1 = formatMoodLabel(sm1);
        const archLabel = firstArchetypeLabel(sharedArchetypeMask);
        reason =
          sharedMoodCount > 0
            ? mLabel1
              ? `${mLabel0} · ${mLabel1}`
              : mLabel0
            : archLabel
              ? `${archLabel} tone`
              : plotSim >= 0.16 || sharedKeywordCount >= 2
                ? "Similar story & tone"
                : `${effAnchorPolarity === "dark" ? "Dark & Gritty" : "Warm & Light"} vibe`;
        break;
      }
      case "era": {
        score =
          (5 - yearGap) * 2.1 +
          sharedGenreCount * 1.6 +
          sharedMoodCount * 0.9 +
          runtimeBonus * 0.5 +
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
            : sharedKeywordCount > 0
              ? `Shared themes · ${movie.year}`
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
          sharedArchetypeCount === 0 &&
          plotSim < 0.14
        ) {
          continue;
        }
        const polarityBonus = mPolarity === effAnchorPolarity && effAnchorPolarity !== "neutral" ? 2.8 : 0;
        const franchiseBonus = inSameFranchise
          ? !anchorIsAnimated && mIsAnimated
            ? 3.0
            : 14.0
          : 0;

        // Cast precision: dampen off-genre actor-only matches; reward actor+genre/archetype signature reunions
        const rawCastScore = sharedCastCount * 3.8 + (leadCastOverlap ? 2.4 : 0);
        const isOffGenreCastOnly =
          sharedCastCount > 0 &&
          sharedGenreCount === 0 &&
          sharedDirCount === 0 &&
          !inSameFranchise &&
          plotSim < 0.12 &&
          sharedKeywordCount === 0 &&
          sharedArchetypeCount === 0;
        const effectiveCastScore = isOffGenreCastOnly ? rawCastScore * 0.55 : rawCastScore;
        const castGenreSynergy =
          sharedCastCount > 0 && (primaryGenreMatch || sharedArchetypeCount > 0) ? 1.35 : 0;

        // Multi-signal coherence synergy: rewards true narrative/tonal twins over shallow single-signal matches
        const thematicAlignment = plotSim >= 0.14 || sharedKeywordCount >= 2 || sharedArchetypeCount > 0;
        const multiSignalSynergy =
          (thematicAlignment && primaryGenreMatch && mPolarity === effAnchorPolarity ? 1.7 : 0) +
          (sharedDirCount > 0 && primaryGenreMatch ? 0.95 : 0) +
          (sharedArchetypeCount > 0 && sharedGenreCount >= 2 ? 0.9 : 0);

        // Gentle MACR popularity debiasing: prevents mega-hyped unrelated blockbusters from
        // outranking genuine craft/narrative twins (never penalizes same-franchise, same-director, or high plotSim).
        const candVotes = Number(movie.vote_count) || 0;
        const macrPopPenalty =
          !inSameFranchise && sharedDirCount === 0 && plotSim < 0.22 && sharedArchetypeCount === 0 && candVotes > 3500
            ? -Math.min(0.85, (Math.log1p(candVotes) - Math.log1p(3500)) * 0.28)
            : 0;

        score =
          franchiseBonus +
          sharedDirCount * 6.5 +
          effectiveCastScore +
          castGenreSynergy +
          sharedGenreCount * 2.0 +
          genreJaccard * 2.6 +
          (primaryGenreMatch ? 1.8 : 0) +
          sharedMoodCount * 2.4 +
          polarityBonus +
          plotSim * 5.4 +
          keywordPrecisionBoost +
          archetypeBoost +
          multiSignalSynergy +
          semanticBoost +
          langBonus +
          runtimeBonus +
          (yearGap <= 3 ? 0.8 : 0) +
          sharedTimelineCount * 1.2 +
          quality * 1.1 +
          tasteTie +
          personaTie +
          macrPopPenalty +
          mediumToneMismatchPenalty +
          oppositePolarityPenalty +
          genreContradictionPenalty;

        const archLabel = firstArchetypeLabel(sharedArchetypeMask);
        if (inSameFranchise) reason = franchiseLabel;
        else if (sharedDirCount > 0) reason = `Dir. ${sd0}`;
        else if (sharedCastCount > 0 && !isOffGenreCastOnly) reason = `With ${sc0}`;
        else if (archLabel && sharedGenreCount > 0) reason = `${archLabel} · ${sg0}`;
        else if ((plotSim >= 0.2 || sharedKeywordCount >= 2) && sharedGenreCount > 0) {
          reason = `Similar plot · ${sg0}`;
        } else if (sharedMoodCount > 0) {
          const ml0 = formatMoodLabel(sm0);
          const ml1 = formatMoodLabel(sm1);
          reason = ml1 ? `${ml0} · ${ml1}` : ml0;
        }
        else if (sharedGenreCount > 0) reason = sg1 ? `${sg0} · ${sg1}` : sg0;
        else if (archLabel) reason = `${archLabel} themes`;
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
    if (strictNativeLanguage ? sameLang : (sameOrDubLang || inSameFranchise)) {
      sameLangBucket.push(item);
    } else {
      crossLangBucket.push(item);
    }
  }
  } finally {
    if (useFastPlot && anchorEntry) {
      const ids = anchorEntry.plotTermIds;
      for (let i = 0; i < ids.length; i++) plotScratch[ids[i]] = 0;
    }
    if (useFastKw && anchorEntry) {
      const ids = anchorEntry.keywordIds;
      for (let i = 0; i < ids.length; i++) keywordScratch[ids[i]] = 0;
    }
    if (useFastCast && anchorEntry) {
      const ids = anchorEntry.castIds;
      for (let i = 0; i < ids.length; i++) castRankScratch[ids[i]] = -1;
    }
    if (useFastDir && anchorEntry) {
      const ids = anchorEntry.directorIds;
      for (let i = 0; i < ids.length; i++) directorScratch[ids[i]] = 0;
    }
  }

  let merged: SimilarMovieMatch[];
  if (languageScope === "same") {
    sameLangBucket.sort((a, b) => b.score - a.score || a.movie.id - b.movie.id);
    if (strictNativeLanguage) {
      // Strict native original_language match (zero cross-language contamination)
      merged = sameLangBucket;
    } else if (sameLangBucket.length >= Math.min(6, limit)) {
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

  // Enforce director fatigue cap AND non-anchor same-collection cap (<=1) in "all" mode
  // so one filmmaker or unrelated trilogy never floods the Similar grid
  // (never cap anchor's own franchise peers or explicit "director" mode!)
  let finalList: SimilarMovieMatch[];
  if (mode === "all" && maxPerDirector > 0) {
    const picked: SimilarMovieMatch[] = [];
    const dirCounts: Record<string, number> = {};
    const foreignColCounts: Record<number, number> = {};
    const anchorColId =
      typeof anchor.collection_id === "number" && anchor.collection_id > 0
        ? anchor.collection_id
        : null;
    for (let i = 0; i < merged.length; i++) {
      if (picked.length >= limit) break;
      const item = merged[i];
      const isFranchise = franchisePeerIds.has(item.movie.id);
      const itemEntry = fastIdx.entryById.get(item.movie.id);
      const dirs = itemEntry ? itemEntry.directorListLower : [];
      if (!isFranchise && dirs.length > 0 && dirs.some((d) => (dirCounts[d] || 0) >= maxPerDirector)) {
        continue;
      }
      const mColId =
        typeof item.movie.collection_id === "number" && item.movie.collection_id > 0
          ? item.movie.collection_id
          : null;
      if (!isFranchise && mColId !== null && mColId !== anchorColId && (foreignColCounts[mColId] || 0) >= 1) {
        continue;
      }
      for (let d = 0; d < dirs.length; d++) {
        dirCounts[dirs[d]] = (dirCounts[dirs[d]] || 0) + 1;
      }
      if (mColId !== null && mColId !== anchorColId) {
        foreignColCounts[mColId] = (foreignColCounts[mColId] || 0) + 1;
      }
      picked.push(item);
    }
    finalList = picked;
  } else {
    finalList = merged.slice(0, limit);
  }

  // Calibrate evidence-backed matchPct (62..98%) and build rich matchBreakdown ONLY for the final top-K slice
  // (keeps full-catalog ranking loop zero-allocation and sub-millisecond!)
  const topScore = Math.max(finalList[0]?.score || 1, 10);
  const calibrated = finalList.map((item, idx) => {
    const mv = item.movie;
    const mEntry = fastIdx.entryById.get(mv.id);
    const isFranchise = franchisePeerIds.has(mv.id);

    const sharedGenres: string[] = [];
    const mGenres = mv.genres || [];
    for (let i = 0; i < mGenres.length; i++) {
      if (anchorGenres.has(norm(mGenres[i]))) sharedGenres.push(mGenres[i]);
    }

    const sharedMoods: string[] = [];
    const mMoods = mv.moods || [];
    for (let i = 0; i < mMoods.length; i++) {
      if (anchorMoods.has(norm(mMoods[i]))) sharedMoods.push(formatMoodLabel(mMoods[i]));
    }

    const sharedCast: string[] = [];
    if (hasAnchorCast && mEntry) {
      for (let i = 0; i < mEntry.castListLower.length && sharedCast.length < 3; i++) {
        if (anchorCastRank.has(mEntry.castListLower[i])) {
          sharedCast.push(mEntry.castList[i]);
        }
      }
    }

    let sharedDirector: string | null = null;
    if (hasAnchorDirs && mEntry) {
      for (let i = 0; i < mEntry.directorListLower.length; i++) {
        if (anchorDirsSet.has(mEntry.directorListLower[i])) {
          sharedDirector = mEntry.directorList[i];
          break;
        }
      }
    }

    const sharedKeywords: string[] = [];
    if (hasAnchorKeywords && mv.keywords && mv.keywords.length > 0) {
      for (let i = 0; i < mv.keywords.length && sharedKeywords.length < 4; i++) {
        const nk = fastNormalize(mv.keywords[i]);
        if (nk.length >= 3 && anchorKeywords.has(nk)) {
          sharedKeywords.push(mv.keywords[i]);
        }
      }
    }

    let plotSim = 0;
    if (anchorPlotVec && mEntry) {
      let dot = 0;
      const mKeys = mEntry.plotTermKeys;
      const mWeights = mEntry.plotTermWeights;
      for (let k = 0; k < mKeys.length; k++) {
        const aw = anchorPlotVec.get(mKeys[k]);
        if (aw !== undefined) dot += aw * mWeights[k];
      }
      plotSim = Math.max(0, Math.min(1, dot));
    }
    const plotSimilarityPct = Math.round(Math.min(98, plotSim * 185));

    const mvYear = mEntry ? mEntry.yearNum : Number(mv.year) || 0;
    const sameEra = anchorYear > 0 && mvYear > 0 && Math.abs(anchorYear - mvYear) <= 4;
    const sameLanguage = Boolean(
      anchorOrigLang &&
        (mEntry ? mEntry.origLang : getOriginalLanguage(mv)) === anchorOrigLang
    );
    const tasteScore = hasTaste ? computeTasteTieBreak(mv, mEntry, tasteModel) : 0;
    const tasteAligned = tasteScore >= 0.35;

    const sharedArchMask =
      anchorArchetypeMask !== 0 && mEntry
        ? anchorArchetypeMask & getNarrativeArchetypeMask(mv, mEntry.plotBlob)
        : 0;
    const sharedArchLabel = firstArchetypeLabel(sharedArchMask);

    const signals: string[] = [];
    if (isFranchise) signals.push(franchiseLabel);
    if (sharedDirector) signals.push(`Same Director · ${sharedDirector}`);
    if (sharedCast.length > 0) signals.push(`Shared Cast · ${sharedCast[0]}`);
    if (sharedArchLabel) signals.push(`Theme · ${sharedArchLabel}`);
    if (plotSimilarityPct >= 28) signals.push(`Plot Match ${plotSimilarityPct}%`);
    if (sharedKeywords.length > 0) signals.push(`Themes: ${sharedKeywords.slice(0, 2).join(", ")}`);
    if (sharedGenres.length > 0) signals.push(sharedGenres.slice(0, 2).join(" & "));
    if (sharedMoods.length > 0) signals.push(`Vibe: ${sharedMoods[0]}`);
    if (tasteAligned) signals.push("Matches Your Taste");
    else if (
      persona?.label &&
      personaGenreSet &&
      mEntry &&
      mEntry.genresLower.some((g) => personaGenreSet.has(g))
    ) {
      signals.push(`Tuned for ${persona.label}`);
    }

    const ratio = Math.max(0, Math.min(1, item.score / topScore));
    const evidenceFloor =
      (isFranchise ? 0.35 : 0) +
      (sharedDirector ? 0.25 : 0) +
      (sharedCast.length > 0 ? 0.16 : 0) +
      (sharedArchMask !== 0 ? 0.14 : 0) +
      Math.min(0.24, sharedGenres.length * 0.08 + sharedMoods.length * 0.06) +
      Math.min(0.18, plotSim * 0.45 + sharedKeywords.length * 0.05);
    const calibratedRatio = ratio * 0.72 + Math.min(1, evidenceFloor) * 0.28;
    const computed = isFranchise
      ? 97 - Math.min(5, idx)
      : Math.round(64 + calibratedRatio * 31);

    // 4-Axis Similarity Breakdown for transparent UI bars (Theme, Craft, Vibe, Taste)
    const themePct = Math.max(
      18,
      Math.min(
        98,
        Math.round(
          plotSimilarityPct * 0.56 +
            Math.min(36, sharedKeywords.length * 14) +
            (sharedArchMask !== 0 ? 18 : 0) +
            Math.min(28, sharedGenres.length * 11) +
            (isFranchise ? 24 : 0)
        )
      )
    );
    const craftPct = Math.max(
      15,
      Math.min(
        98,
        Math.round(
          (sharedDirector ? 54 : 0) +
            Math.min(34, sharedCast.length * 18) +
            (sameEra ? 14 : 0) +
            (sameLanguage ? 16 : 6) +
            Math.round((Number(mv.bayesian_quality) || 0.5) * 18)
        )
      )
    );
    const mPol = mEntry ? mEntry.effectivePolarity : "neutral";
    const moodPct = Math.max(
      18,
      Math.min(
        98,
        Math.round(
          Math.min(52, sharedMoods.length * 26) +
            (mPol === effAnchorPolarity && effAnchorPolarity !== "neutral" ? 30 : 12) +
            Math.min(18, sharedGenres.length * 8)
        )
      )
    );
    const tastePct = hasTaste
      ? Math.max(12, Math.min(98, Math.round(52 + tasteScore * 28)))
      : undefined;
    const antiHypeGem =
      !isFranchise &&
      (Number(mv.vote_count) || 0) < 2500 &&
      (Number(mv.bayesian_quality) || 0) >= 0.62 &&
      (themePct >= 52 || craftPct >= 58);

    return {
      ...item,
      matchPct: Math.max(62, Math.min(98, computed)),
      matchBreakdown: {
        sharedGenres,
        sharedMoods,
        sharedCast,
        sharedDirector,
        sharedKeywords,
        plotSimilarityPct,
        sameFranchise: isFranchise,
        sameEra,
        sameLanguage,
        tasteAligned,
        signals: signals.slice(0, 4),
        themePct,
        craftPct,
        moodPct,
        tastePct,
        antiHypeGem,
      },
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

/**
 * Reciprocal Rank Fusion (RRF) + Title/Year Canonical Deduplication for blending
 * Local catalog Similar matches with Live Global TMDB Similar matches.
 *
 * Guarantees:
 * - Zero duplicate titles across synthetic local IDs vs canonical TMDB IDs.
 * - Verified Local + Global consensus matches receive a decisive RRF consensus boost.
 * - Preserves strict continuous ranking order instead of quantized integer matchPct ties.
 */
export function blendLocalAndGlobalSimilarMatches(opts: {
  anchor: Movie;
  localMatches: SimilarMovieMatch[];
  globalMatches: SimilarMovieMatch[];
  languageScope: SimilarLanguageScope;
  allowPre2000?: boolean;
  hideWatched?: boolean;
  excludedIds?: Set<number>;
  negativeIds?: Set<number>;
}): SimilarMovieMatch[] {
  const {
    anchor,
    localMatches,
    globalMatches,
    languageScope,
    allowPre2000 = false,
    hideWatched = false,
    excludedIds,
    negativeIds,
  } = opts;

  const minReleaseYear = allowPre2000 ? 1950 : 2000;
  const anchorNativeLang = (anchor.original_language || anchor.lang_code || "").toLowerCase();

  const isEligible = (m: Movie): boolean => {
    if (m.id === anchor.id) return false;
    if (m.is_released === false) return false;
    const yr = Number(String(m.year || m.release_date || "").slice(0, 4));
    return Number.isFinite(yr) && yr >= minReleaseYear;
  };

  const titleYearKey = (m: Movie): string => {
    const cleanTitle = fastNormalize(m.title || "").replace(/\s+/g, "");
    const yr = String(m.year || m.release_date || "").slice(0, 4);
    return cleanTitle && yr ? `${cleanTitle}:${yr}` : "";
  };

  const RRF_K = 40;
  interface BlendedEntry {
    item: SimilarMovieMatch;
    rrfScore: number;
    hasLocal: boolean;
    hasGlobal: boolean;
    isFranchise: boolean;
  }

  const byId = new Map<number, BlendedEntry>();
  const idByTitleYear = new Map<string, number>();

  localMatches.forEach((lm, idx) => {
    if (!isEligible(lm.movie)) return;
    const rrf = 1.15 / (RRF_K + idx + 1);
    const isFranchise = Boolean(lm.matchBreakdown?.sameFranchise);
    byId.set(lm.movie.id, {
      item: lm,
      rrfScore: rrf + (isFranchise ? 0.08 : 0),
      hasLocal: true,
      hasGlobal: false,
      isFranchise,
    });
    const tyKey = titleYearKey(lm.movie);
    if (tyKey && !idByTitleYear.has(tyKey)) {
      idByTitleYear.set(tyKey, lm.movie.id);
    }
  });

  globalMatches.forEach((gm, idx) => {
    if (!isEligible(gm.movie)) return;
    if (hideWatched && (excludedIds?.has(gm.movie.id) || negativeIds?.has(gm.movie.id))) {
      return;
    }
    if (languageScope === "same" && anchorNativeLang) {
      const gLang = (gm.movie.original_language || gm.movie.lang_code || "").toLowerCase();
      if (gLang && gLang !== anchorNativeLang && !gm.reason.toLowerCase().includes("franchise")) {
        return;
      }
    }

    const rrf = 1.0 / (RRF_K + idx + 1);
    const isFranchise = Boolean(gm.matchBreakdown?.sameFranchise);
    const tyKey = titleYearKey(gm.movie);
    const matchedId = byId.has(gm.movie.id)
      ? gm.movie.id
      : tyKey && idByTitleYear.has(tyKey)
        ? idByTitleYear.get(tyKey)!
        : null;

    if (matchedId !== null) {
      const existing = byId.get(matchedId)!;
      const mergedSignals = Array.from(
        new Set([
          ...(existing.item.matchBreakdown?.signals || []),
          ...(gm.matchBreakdown?.signals || []),
          "Verified Local + Global Match",
        ])
      ).slice(0, 4);

      const mergedItem: SimilarMovieMatch = {
        ...existing.item,
        score: Number((existing.item.score + 3.2).toFixed(4)),
        matchPct: Math.min(99, Math.max(existing.item.matchPct || 80, gm.matchPct || 80) + 3),
        matchBreakdown: existing.item.matchBreakdown
          ? {
              ...existing.item.matchBreakdown,
              sameFranchise: existing.item.matchBreakdown.sameFranchise || isFranchise,
              sharedKeywords: Array.from(
                new Set([
                  ...existing.item.matchBreakdown.sharedKeywords,
                  ...(gm.matchBreakdown?.sharedKeywords || []),
                ])
              ).slice(0, 4),
              signals: mergedSignals,
            }
          : gm.matchBreakdown,
      };
      byId.set(matchedId, {
        item: mergedItem,
        rrfScore: existing.rrfScore + rrf + 0.015 + (isFranchise && !existing.isFranchise ? 0.08 : 0),
        hasLocal: true,
        hasGlobal: true,
        isFranchise: existing.isFranchise || isFranchise,
      });
    } else {
      byId.set(gm.movie.id, {
        item: gm,
        rrfScore: rrf + (isFranchise ? 0.08 : 0),
        hasLocal: false,
        hasGlobal: true,
        isFranchise,
      });
      if (tyKey) idByTitleYear.set(tyKey, gm.movie.id);
    }
  });

  const sorted = Array.from(byId.values()).sort((a, b) => {
    if (a.isFranchise !== b.isFranchise) return a.isFranchise ? -1 : 1;
    if (Math.abs(b.rrfScore - a.rrfScore) > 1e-6) return b.rrfScore - a.rrfScore;
    if (Math.abs(b.item.score - a.item.score) > 1e-4) return b.item.score - a.item.score;
    return (b.item.matchPct ?? 0) - (a.item.matchPct ?? 0);
  });

  // Ensure displayed matchPct never increases as rank decreases (strict monotonicity)
  let ceiling = 99;
  return sorted.map((entry) => {
    const rawPct = entry.item.matchPct ?? 72;
    const monotonicPct = Math.max(62, Math.min(ceiling, rawPct));
    ceiling = monotonicPct;
    return {
      ...entry.item,
      matchPct: monotonicPct,
    };
  });
}
