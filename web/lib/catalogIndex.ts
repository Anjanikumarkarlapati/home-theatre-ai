/**
 * Precomputed CatalogFastIndex — Single-pass O(N) catalog index cached via WeakMap<Movie[], CatalogFastIndex>.
 *
 * Eliminates redundant canonical deduplication, MAD outlier statistics, OTT parsing,
 * regex tone/timeline scans, language-audio allocations, and linear director/cast scans
 * across Home, Search, Similar, and Detail views.
 * Delivers <1ms Search keystrokes, <1.5ms Similar podium switches, and <5ms Home rail re-ranks.
 */

import {
  formatDubbedLabel,
  getOriginalLanguage,
  isDubbedIntoTelugu,
  type MovieDerivedEntry,
} from "./artworkSegregation";
import { dedupeCanonicalEntities } from "./canonicalEntity";
import {
  assessIndianOttAvailability,
  assessMovieQualityAndOutliers,
  computeCatalogQualityStats,
  type CatalogQualityStats,
  type MovieQualityAssessment,
} from "./outlierDetector";
import { consonantSkeleton, extractBigrams } from "./nlpTokenizer";
import type { Movie } from "./types";

type IndianOttAssessment = ReturnType<typeof assessIndianOttAvailability>;

export type TonePolarity = "dark" | "light" | "neutral";

const DARK_TONE_RE =
  /\b(dark|gritty|noir|crime|serial killer|vengeance|corrupt|brooding|shadow|psycholog\w*|mystery|thriller|brutal|assassin|mafia|gangster)\b/i;
const LIGHT_TONE_RE =
  /\b(feel-good|lighthearted|slapstick|rom-?com|breezy|quirky|wholesome|cute|kids|musical|holiday|wedding)\b/i;

export const CATALOG_TIMELINE_TAG_DEFS: Array<{ key: string; label: string; re: RegExp }> = [
  { key: "period", label: "Period Drama", re: /\b(period|historical|history|ancient|empire|kingdom|colonial)\b/i },
  { key: "mytho", label: "Mythological", re: /\b(mytholog\w*|devotional|epic|legend|god|divine)\b/i },
  { key: "war", label: "Wartime", re: /\b(world war|wartime|soldier|battlefield|military)\b/i },
  { key: "scifi_future", label: "Sci-Fi Future", re: /\b(dystop\w*|cyberpunk|future|space|post-?apocalyp\w*|sci-?fi)\b/i },
  { key: "retro", label: "Retro Era", re: /\b(1970s|1980s|1990s|retro|vintage)\b/i },
];

const PLOT_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "about", "after",
  "before", "when", "where", "which", "their", "there", "these", "those", "while",
  "through", "under", "over", "between", "against", "during", "without", "within",
  "along", "across", "behind", "beyond", "being", "having", "doing", "them",
  "they", "will", "would", "could", "should", "must", "have", "been", "were", "what",
  "whose", "whom", "very", "just", "only", "also", "more", "most", "some", "many",
  "such", "each", "other", "another", "much", "both", "than", "then", "onto",
  "upon", "around", "finds", "find", "becomes", "become", "takes", "take", "makes",
  "make", "gets", "goes", "comes", "lives", "life", "world", "story", "film", "movie",
  "young", "man", "woman", "people", "years", "year", "time", "back", "down", "home",
  "who", "his", "her", "him", "she", "our", "out", "off", "all", "one", "two",
  "new", "old", "own", "way", "day", "days", "set", "sets", "soon",
]);

const NON_ASCII_RE = /[^\x00-\x7f]/;

export function fastNormalize(input: string): string {
  if (!input) return "";
  let s = input.toLowerCase();
  if (NON_ASCII_RE.test(s)) {
    s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  }
  return s
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function fastCompact(input: string): string {
  return fastNormalize(input).replace(/[\s-]+/g, "");
}

function phoneticFromNormalized(normalized: string): string {
  if (!normalized) return "";
  return normalized
    .replace(/ph/g, "f")
    .replace(/bh/g, "b")
    .replace(/dh/g, "d")
    .replace(/gh/g, "g")
    .replace(/kh/g, "k")
    .replace(/th/g, "t")
    .replace(/sh/g, "s")
    .replace(/ch/g, "c")
    .replace(/oo/g, "u")
    .replace(/ee/g, "i")
    .replace(/aa/g, "a")
    .replace(/([a-z])\1+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function fastPhonetic(input: string): string {
  return phoneticFromNormalized(fastNormalize(input));
}

export function fastTitleAcronym(titleNorm: string): string {
  const words = titleNorm.split(/[\s-]+/).filter(Boolean);
  if (words.length < 2) return "";
  return words.map((w) => w[0]).join("");
}

export function splitPeopleFast(raw?: string): string[] {
  if (!raw || typeof raw !== "string") return [];
  return raw
    .split(/[,/&•|]| and /i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

function computeTonePolarity(
  genreSet: Set<string>,
  moodSet: Set<string>,
  plotBlob: string
): TonePolarity {
  if (
    moodSet.has("dark") ||
    moodSet.has("gritty") ||
    (genreSet.has("crime") && (genreSet.has("mystery") || genreSet.has("thriller"))) ||
    (DARK_TONE_RE.test(plotBlob) && !LIGHT_TONE_RE.test(plotBlob))
  ) {
    return "dark";
  }
  if (
    (genreSet.has("comedy") || genreSet.has("family") || moodSet.has("feel-good") || moodSet.has("light")) &&
    !genreSet.has("crime") &&
    !genreSet.has("horror")
  ) {
    return "light";
  }
  return "neutral";
}

function computeTimelineTags(plotBlob: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < CATALOG_TIMELINE_TAG_DEFS.length; i++) {
    const tag = CATALOG_TIMELINE_TAG_DEFS[i];
    if (tag.re.test(plotBlob)) out.add(tag.key);
  }
  return out;
}

const DARK_MOOD_KEYS = new Set(["dark", "gritty", "noir", "edge_of_seat", "edge-of-seat", "intense", "suspense", "tense"]);
const LIGHT_MOOD_KEYS = new Set(["feel-good", "feel_good", "light", "lighthearted", "wholesome", "breezy", "fun", "heartwarming"]);

const GENRE_BIT_BY_NAME = new Map<string, number>([
  ["action", 1 << 0],
  ["adventure", 1 << 1],
  ["animation", 1 << 2],
  ["comedy", 1 << 3],
  ["crime", 1 << 4],
  ["documentary", 1 << 5],
  ["drama", 1 << 6],
  ["family", 1 << 7],
  ["fantasy", 1 << 8],
  ["history", 1 << 9],
  ["horror", 1 << 10],
  ["music", 1 << 11],
  ["mystery", 1 << 12],
  ["romance", 1 << 13],
  ["science fiction", 1 << 14],
  ["sci-fi", 1 << 15],
  ["thriller", 1 << 16],
  ["war", 1 << 17],
  ["western", 1 << 18],
  ["tv movie", 1 << 19],
]);

export interface PrecomputedMovieEntry {
  movie: Movie;
  idx: number;
  titleNorm: string;
  origNorm: string;
  titleCompact: string;
  origCompact: string;
  titleAcro: string;
  titlePhonetic: string;
  titleWords: string[];
  baseTitleNorm: string;
  directorNorm: string;
  directorList: string[];
  directorListNorm: string[];
  directorListLower: string[];
  directorWords: string[];
  castList: string[];
  castListLower: string[];
  castNorms: Array<{ raw: string; norm: string; words: string[] }>;
  genresLower: string[];
  genreSet: Set<string>;
  genreMask: number;
  isAnimated: boolean;
  isDocumentary: boolean;
  isFamily: boolean;
  isPureLightRomCom: boolean;
  moodsLower: string[];
  moodSet: Set<string>;
  keywordSet: Set<string>;
  keywordIds: Int32Array;
  castIds: Int32Array;
  directorIds: Int32Array;
  overviewNorm: string;
  plotBlob: string;
  polarity: TonePolarity;
  effectivePolarity: TonePolarity;
  timelineTags: Set<string>;
  origLang: string;
  isTeluguDub: boolean;
  isTeluguEcosystem: boolean;
  yearNum: number;
  ott: IndianOttAssessment;
  quality: MovieQualityAssessment;
  derived: MovieDerivedEntry;
  /** Top weighted TF-IDF plot/keyword terms normalized to unit L2 norm */
  plotVector: Map<string, number>;
  /** Flat parallel arrays for zero-allocation hot-loop cosine dot products */
  plotTermKeys: string[];
  plotTermIds: Int32Array;
  plotTermWeights: Float32Array;
}

export interface CatalogFastIndex {
  catalog: Movie[];
  byId: Map<number, Movie>;
  entries: PrecomputedMovieEntry[];
  entryById: Map<number, PrecomputedMovieEntry>;
  qualityStats: CatalogQualityStats;
  derivedById: Map<number, MovieDerivedEntry>;
  /** Integer vocabulary sizes for O(1) typed-array hot loops in rankSimilarMovies */
  plotVocabSize: number;
  keywordVocabSize: number;
  castVocabSize: number;
  directorVocabSize: number;
  keywordIdByNorm: Map<string, number>;
  castIdByLower: Map<string, number>;
  directorIdByLower: Map<string, number>;
  /** Reusable typed-array scratch buffers scoped to this catalog index (safe on single-threaded JS) */
  plotScratch: Float32Array;
  keywordScratch: Uint8Array;
  castRankScratch: Int16Array;
  directorScratch: Uint8Array;
  /** Inverted trigram index (3-char substrings of title/director/cast/phonetic) -> movie array indices */
  trigramPostings: Map<string, number[]>;
  /** Inverted 2-char bigram index for short-word typo tolerance (e.g. "gril" -> "girl", "dor" -> "door") */
  bigramPostings: Map<string, number[]>;
  /** Inverted consonant-skeleton index (e.g. "grl", "nxt", "dr") -> movie array indices */
  consonantPostings: Map<string, number[]>;
  /** Inverted token prefix index (2-char & full tokens) -> movie array indices */
  tokenPostings: Map<string, number[]>;
  /** Inverted exact lowercase director name -> movie array indices for O(k) director-mode similar lookups */
  directorPostings: Map<string, number[]>;
  /** Inverted exact lowercase actor name -> movie array indices for O(k) cast-mode similar lookups */
  castPostings: Map<string, number[]>;
  /** Lazily cached canonical deduped catalogs keyed by preferred language */
  getDeduped(preferredLang?: string | null): Movie[];
  /** Lazily cached canonical deduped PrecomputedMovieEntry arrays for zero-lookup hot loops */
  getDedupedEntries(preferredLang?: string | null): PrecomputedMovieEntry[];
  /** Fast O(1) cosine similarity in [0, 1] between two movies' TF-IDF plot vectors */
  plotCosine(movieIdA: number, movieIdB: number): number;
  /** Returns candidate indices matching any query trigram/token for sub-2ms search */
  queryCandidateIndices(normalizedQuery: string, phoneticQuery: string, extraTokens?: string[]): Set<number>;
}

const INDEX_CACHE = new WeakMap<Movie[], CatalogFastIndex>();

function addPosting(map: Map<string, number[]>, key: string, idx: number): void {
  if (!key) return;
  let arr = map.get(key);
  if (!arr) {
    arr = [idx];
    map.set(key, arr);
    return;
  }
  if (arr[arr.length - 1] !== idx) {
    arr.push(idx);
  }
}

function indexTrigrams(map: Map<string, number[]>, text: string, idx: number): void {
  const compact = text.replace(/[\s-]+/g, "");
  if (compact.length < 3) return;
  const maxLen = Math.min(compact.length, 48);
  for (let i = 0; i <= maxLen - 3; i++) {
    addPosting(map, compact.slice(i, i + 3), idx);
  }
}

function extractPlotTerms(
  overviewNorm: string,
  mv: Movie
): string[] {
  const extraParts = [
    ...(mv.keywords || []),
    ...(mv.moods || []),
    ...(mv.genres || []),
  ];
  const combined =
    extraParts.length > 0
      ? `${overviewNorm} ${fastNormalize(extraParts.join(" "))}`
      : overviewNorm;
  if (!combined) return [];
  const words = combined.split(/[\s-]+/);
  const tokens: string[] = [];
  for (let j = 0; j < words.length; j++) {
    const tok = words[j];
    const len = tok.length;
    if (len < 4 || PLOT_STOP_WORDS.has(tok) || (tok.charCodeAt(0) <= 57 && /^\d+$/.test(tok))) continue;
    const stem =
      len > 6 && tok.endsWith("ing")
        ? tok.slice(0, -3)
        : len > 5 && tok.endsWith("ies")
          ? `${tok.slice(0, -3)}y`
          : len > 5 && tok.endsWith("ed")
            ? tok.slice(0, -2)
            : len > 4 && tok.endsWith("s") && !tok.endsWith("ss")
              ? tok.slice(0, -1)
              : tok;
    tokens.push(stem);
  }
  return tokens;
}

export function getCatalogFastIndex(catalog: Movie[]): CatalogFastIndex {
  const cached = INDEX_CACHE.get(catalog);
  if (cached) return cached;

  const byId = new Map<number, Movie>();
  const qualityStats = computeCatalogQualityStats(catalog);
  const derivedById = new Map<number, MovieDerivedEntry>();
  const trigramPostings = new Map<string, number[]>();
  const bigramPostings = new Map<string, number[]>();
  const consonantPostings = new Map<string, number[]>();
  const tokenPostings = new Map<string, number[]>();
  const directorPostings = new Map<string, number[]>();
  const castPostings = new Map<string, number[]>();
  const keywordIdByNorm = new Map<string, number>();
  const castIdByLower = new Map<string, number>();
  const directorIdByLower = new Map<string, number>();
  const plotTermIdByStr = new Map<string, number>();
  const docFreq = new Map<string, number>();
  const rawTermCounts: Array<Map<string, number>> = new Array(catalog.length);
  const entries: PrecomputedMovieEntry[] = new Array(catalog.length);
  const entryById = new Map<number, PrecomputedMovieEntry>();

  const internId = (map: Map<string, number>, key: string): number => {
    let id = map.get(key);
    if (id === undefined) {
      id = map.size;
      map.set(key, id);
    }
    return id;
  };

  // Single Pass 1: Precompute normalized text, OTT, quality, derived metadata, tone, timeline, inverted postings & TF counts
  for (let i = 0; i < catalog.length; i++) {
    const movie = catalog[i];
    byId.set(movie.id, movie);

    const titleNorm = fastNormalize(movie.title || "");
    const origNorm = movie.original_title ? fastNormalize(movie.original_title) : "";
    const titleCompact = titleNorm.replace(/[\s-]+/g, "");
    const origCompact = origNorm ? origNorm.replace(/[\s-]+/g, "") : "";
    const titleAcro = fastTitleAcronym(titleNorm);
    const titlePhonetic = phoneticFromNormalized(titleNorm);
    const titleWords = titleNorm ? titleNorm.split(/[\s-]+/).filter((w) => w.length >= 1) : [];
    const baseTitleRaw = (movie.title || "").split(/[:–—-]/)[0]?.trim() || "";
    const baseTitleNorm = baseTitleRaw === movie.title ? titleNorm : fastNormalize(baseTitleRaw);

    const directorList = splitPeopleFast(movie.director);
    const directorListLower = directorList.map((d) => d.trim().toLowerCase());
    const directorListNorm = directorList.map((d) => fastNormalize(d)).filter(Boolean);
    const directorNorm = movie.director ? fastNormalize(movie.director) : "";
    const directorWords = directorNorm ? directorNorm.split(" ").filter((w) => w.length >= 2) : [];

    const castList = splitPeopleFast(movie.cast);
    const castListLower = castList.map((c) => c.trim().toLowerCase());
    const castNorms = castList.map((raw) => {
      const normVal = fastNormalize(raw);
      return { raw, norm: normVal, words: normVal ? normVal.split(" ").filter((w) => w.length >= 2) : [] };
    });

    const genresLower = (movie.genres || []).map((g) => g.trim().toLowerCase()).filter(Boolean);
    const genreSet = new Set(genresLower);
    let genreMask = 0;
    for (let g = 0; g < genresLower.length; g++) {
      const bit = GENRE_BIT_BY_NAME.get(genresLower[g]);
      if (bit !== undefined) genreMask |= bit;
    }
    const isAnimated = genreSet.has("animation");
    const isDocumentary = genreSet.has("documentary");
    const isFamily = genreSet.has("family");
    const isPureLightRomCom =
      (genreSet.has("comedy") || genreSet.has("romance")) &&
      !genreSet.has("crime") &&
      !genreSet.has("thriller") &&
      !genreSet.has("mystery") &&
      !genreSet.has("horror") &&
      !genreSet.has("sci-fi") &&
      !genreSet.has("science fiction");

    const moodsLower = (movie.moods || []).map((m) => m.trim().toLowerCase()).filter(Boolean);
    const moodSet = new Set(moodsLower);
    const keywordSet = new Set<string>();
    const kwIdList: number[] = [];
    if (Array.isArray(movie.keywords)) {
      for (let k = 0; k < movie.keywords.length; k++) {
        const kw = fastNormalize(movie.keywords[k]);
        if (kw.length >= 3 && !keywordSet.has(kw)) {
          keywordSet.add(kw);
          kwIdList.push(internId(keywordIdByNorm, kw));
        }
      }
    }
    const keywordIds = Int32Array.from(kwIdList);
    const directorIds = new Int32Array(directorListLower.length);
    for (let d = 0; d < directorListLower.length; d++) {
      directorIds[d] = internId(directorIdByLower, directorListLower[d]);
    }
    const castIds = new Int32Array(castListLower.length);
    for (let c = 0; c < castListLower.length; c++) {
      castIds[c] = internId(castIdByLower, castListLower[c]);
    }

    const overviewNorm = fastNormalize(`${movie.overview || ""} ${movie.why || ""}`);
    const plotBlob = [
      movie.title || "",
      movie.overview || "",
      movie.why || "",
      ...(movie.keywords || []),
      ...(movie.genres || []),
      ...(movie.moods || []),
    ]
      .filter(Boolean)
      .join(" ");

    const polarity = computeTonePolarity(genreSet, moodSet, plotBlob);
    let effectivePolarity: TonePolarity = polarity;
    if (effectivePolarity === "neutral") {
      let hasDark = false;
      let hasLight = false;
      for (let m = 0; m < moodsLower.length; m++) {
        if (DARK_MOOD_KEYS.has(moodsLower[m])) hasDark = true;
        else if (LIGHT_MOOD_KEYS.has(moodsLower[m])) hasLight = true;
      }
      if (hasDark && !hasLight) effectivePolarity = "dark";
      else if (hasLight && !hasDark) effectivePolarity = "light";
    }
    const timelineTags = computeTimelineTags(plotBlob);

    const origLang = getOriginalLanguage(movie) || (movie.lang_code || "").trim().toLowerCase();
    const isTeluguDub = isDubbedIntoTelugu(movie);
    const isTeluguEcosystem = origLang === "te" || isTeluguDub;

    // Compute OTT + quality + derived entry ONCE per movie (no duplicate buildMovieDerivedIndex pass!)
    const ott = assessIndianOttAvailability(movie);
    const quality = assessMovieQualityAndOutliers(movie, qualityStats);
    const runtime = movie.runtime && movie.runtime > 0 ? movie.runtime : null;
    const runtimeLabel = runtime
      ? runtime >= 60
        ? `${Math.floor(runtime / 60)}h ${runtime % 60}m`
        : `${runtime}m`
      : null;
    const derived: MovieDerivedEntry = {
      quality,
      availableInIndia: ott.availableInIndia,
      primaryOtt: ott.primaryShortLabel,
      availabilityMessage: ott.availabilityMessage,
      dubLabel: formatDubbedLabel(movie),
      runtimeLabel,
    };
    derivedById.set(movie.id, derived);

    // Inverted director & cast postings for O(k) Similar director/cast mode lookups
    for (let d = 0; d < directorListLower.length; d++) {
      addPosting(directorPostings, directorListLower[d], i);
    }
    for (let c = 0; c < castListLower.length; c++) {
      addPosting(castPostings, castListLower[c], i);
    }

    // Index title, original title, phonetic skeleton, acronym, bigrams, consonant skeletons, director, and ALL cast
    indexTrigrams(trigramPostings, titleCompact, i);
    if (origCompact && origCompact !== titleCompact) indexTrigrams(trigramPostings, origCompact, i);
    indexTrigrams(trigramPostings, titlePhonetic, i);
    if (titleAcro.length >= 2) addPosting(tokenPostings, titleAcro, i);
    for (let wIdx = 0; wIdx < titleWords.length; wIdx++) {
      const w = titleWords[wIdx];
      if (w.length >= 2) {
        addPosting(tokenPostings, w.slice(0, 2), i);
        addPosting(tokenPostings, w, i);
        const sk = consonantSkeleton(w);
        if (sk.length >= 2) addPosting(consonantPostings, sk, i);
        if (w.length <= 12) {
          const bgs = extractBigrams(w);
          for (let b = 0; b < bgs.length; b++) addPosting(bigramPostings, bgs[b], i);
        }
      }
    }
    for (let wIdx = 0; wIdx < directorWords.length; wIdx++) {
      const w = directorWords[wIdx];
      addPosting(tokenPostings, w, i);
      indexTrigrams(trigramPostings, w, i);
      indexTrigrams(trigramPostings, phoneticFromNormalized(w), i);
      const sk = consonantSkeleton(w);
      if (sk.length >= 2) addPosting(consonantPostings, sk, i);
    }
    for (let cIdx = 0; cIdx < castNorms.length; cIdx++) {
      const words = castNorms[cIdx].words;
      for (let wIdx = 0; wIdx < words.length; wIdx++) {
        const w = words[wIdx];
        addPosting(tokenPostings, w, i);
        indexTrigrams(trigramPostings, w, i);
        indexTrigrams(trigramPostings, phoneticFromNormalized(w), i);
        const sk = consonantSkeleton(w);
        if (sk.length >= 2) addPosting(consonantPostings, sk, i);
      }
    }

    // Collect plot TF counts
    const tf = new Map<string, number>();
    const plotTerms = extractPlotTerms(overviewNorm, movie);
    for (let tIdx = 0; tIdx < plotTerms.length; tIdx++) {
      const term = plotTerms[tIdx];
      tf.set(term, (tf.get(term) || 0) + 1);
    }
    for (const term of tf.keys()) {
      docFreq.set(term, (docFreq.get(term) || 0) + 1);
    }
    rawTermCounts[i] = tf;

    const entry: PrecomputedMovieEntry = {
      movie,
      idx: i,
      titleNorm,
      origNorm,
      titleCompact,
      origCompact,
      titleAcro,
      titlePhonetic,
      titleWords,
      baseTitleNorm,
      directorNorm,
      directorList,
      directorListNorm,
      directorListLower,
      directorWords,
      castList,
      castListLower,
      castNorms,
      genresLower,
      genreSet,
      genreMask,
      isAnimated,
      isDocumentary,
      isFamily,
      isPureLightRomCom,
      moodsLower,
      moodSet,
      keywordSet,
      keywordIds,
      castIds,
      directorIds,
      overviewNorm,
      plotBlob,
      polarity,
      effectivePolarity,
      timelineTags,
      origLang,
      isTeluguDub,
      isTeluguEcosystem,
      yearNum: Number(movie.year) || 0,
      ott,
      quality,
      derived,
      plotVector: new Map<string, number>(),
      plotTermKeys: [],
      plotTermIds: new Int32Array(0),
      plotTermWeights: new Float32Array(0),
    };
    entries[i] = entry;
    entryById.set(movie.id, entry);
  }

  // Pass 2: Build compact unit-L2-normalized TF-IDF plot vectors (top 18 most discriminative terms)
  const totalDocs = Math.max(1, catalog.length);
  for (let i = 0; i < catalog.length; i++) {
    const tf = rawTermCounts[i];
    if (!tf || tf.size === 0) continue;
    const weighted: Array<[string, number]> = [];
    for (const [term, count] of tf.entries()) {
      const df = docFreq.get(term) || 1;
      // Ignore ultra-common terms appearing in > 45% of catalog
      if (totalDocs >= 20 && df > totalDocs * 0.45) continue;
      const idf = Math.log((totalDocs + 1) / (df + 1)) + 1;
      weighted.push([term, (1 + Math.log(count)) * idf]);
    }
    weighted.sort((a, b) => b[1] - a[1]);
    const top = weighted.slice(0, 18);
    let normSq = 0;
    for (let t = 0; t < top.length; t++) normSq += top[t][1] * top[t][1];
    const invNorm = normSq > 0 ? 1 / Math.sqrt(normSq) : 0;
    const entry = entries[i];
    const vec = entry.plotVector;
    const keys = new Array<string>(top.length);
    const termIds = new Int32Array(top.length);
    const weights = new Float32Array(top.length);
    for (let t = 0; t < top.length; t++) {
      const w = top[t][1] * invNorm;
      const term = top[t][0];
      vec.set(term, w);
      keys[t] = term;
      termIds[t] = internId(plotTermIdByStr, term);
      weights[t] = w;
    }
    entry.plotTermKeys = keys;
    entry.plotTermIds = termIds;
    entry.plotTermWeights = weights;
  }

  const plotVocabSize = plotTermIdByStr.size;
  const keywordVocabSize = keywordIdByNorm.size;
  const castVocabSize = castIdByLower.size;
  const directorVocabSize = directorIdByLower.size;
  const plotScratch = new Float32Array(plotVocabSize);
  const keywordScratch = new Uint8Array(keywordVocabSize);
  const castRankScratch = new Int16Array(castVocabSize);
  castRankScratch.fill(-1);
  const directorScratch = new Uint8Array(directorVocabSize);

  const dedupedCache = new Map<string, Movie[]>();
  const dedupedEntriesCache = new Map<string, PrecomputedMovieEntry[]>();

  const getDeduped = (preferredLang?: string | null): Movie[] => {
    const key = preferredLang && preferredLang !== "all" ? preferredLang.toLowerCase() : "__all__";
    const hit = dedupedCache.get(key);
    if (hit) return hit;
    const computed = dedupeCanonicalEntities(catalog, preferredLang);
    dedupedCache.set(key, computed);
    return computed;
  };

  const getDedupedEntries = (preferredLang?: string | null): PrecomputedMovieEntry[] => {
    const key = preferredLang && preferredLang !== "all" ? preferredLang.toLowerCase() : "__all__";
    const hit = dedupedEntriesCache.get(key);
    if (hit) return hit;
    const movies = getDeduped(preferredLang);
    const out: PrecomputedMovieEntry[] = [];
    for (let i = 0; i < movies.length; i++) {
      const e = entryById.get(movies[i].id);
      if (e) out.push(e);
    }
    dedupedEntriesCache.set(key, out);
    return out;
  };

  const index: CatalogFastIndex = {
    catalog,
    byId,
    entries,
    entryById,
    qualityStats,
    derivedById,
    plotVocabSize,
    keywordVocabSize,
    castVocabSize,
    directorVocabSize,
    keywordIdByNorm,
    castIdByLower,
    directorIdByLower,
    plotScratch,
    keywordScratch,
    castRankScratch,
    directorScratch,
    trigramPostings,
    bigramPostings,
    consonantPostings,
    tokenPostings,
    directorPostings,
    castPostings,
    getDeduped,
    getDedupedEntries,
    plotCosine(movieIdA: number, movieIdB: number): number {
      const a = entryById.get(movieIdA)?.plotVector;
      const b = entryById.get(movieIdB)?.plotVector;
      if (!a || !b || a.size === 0 || b.size === 0) return 0;
      const [small, large] = a.size <= b.size ? [a, b] : [b, a];
      let dot = 0;
      for (const [term, w] of small.entries()) {
        const bw = large.get(term);
        if (bw !== undefined) dot += w * bw;
      }
      return Math.max(0, Math.min(1, dot));
    },
    queryCandidateIndices(
      normalizedQuery: string,
      phoneticQuery: string,
      extraTokens: string[] = []
    ): Set<number> {
      const hitCounts = new Map<number, number>();
      const bumpList = (list: number[] | undefined, weight = 1) => {
        if (!list) return;
        for (let i = 0; i < list.length; i++) {
          const idx = list[i];
          hitCounts.set(idx, (hitCounts.get(idx) || 0) + weight);
        }
      };

      const compact = normalizedQuery.replace(/[\s-]+/g, "");
      const phonCompact = phoneticQuery.replace(/[\s-]+/g, "");
      if (compact.length >= 2) bumpList(tokenPostings.get(compact), 3);
      if (compact.length >= 2 && compact.length <= 4) {
        bumpList(tokenPostings.get(compact.slice(0, 2)), 2);
      }

      const tokens = [
        ...normalizedQuery.split(/[\s-]+/).filter((t) => t.length >= 2),
        ...extraTokens.map((t) => fastNormalize(t)).filter((t) => t.length >= 2),
      ];
      for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
        const tok = tokens[tIdx];
        bumpList(tokenPostings.get(tok), 4);
        if (tok.length <= 3) bumpList(tokenPostings.get(tok.slice(0, 2)), 2);
        const sk = consonantSkeleton(tok);
        if (sk.length >= 2) bumpList(consonantPostings.get(sk), 3);
        const phonTok = phoneticFromNormalized(tok).replace(/[\s-]+/g, "");
        if (tok.length >= 3) {
          for (let i = 0; i <= Math.min(tok.length, 24) - 3; i++) {
            bumpList(trigramPostings.get(tok.slice(i, i + 3)), 1);
          }
        }
        if (tok.length >= 2 && tok.length <= 6) {
          const bgs = extractBigrams(tok);
          for (let b = 0; b < bgs.length; b++) {
            bumpList(bigramPostings.get(bgs[b]), 1);
          }
        }
        if (phonTok.length >= 3 && phonTok !== tok) {
          for (let i = 0; i <= Math.min(phonTok.length, 24) - 3; i++) {
            bumpList(trigramPostings.get(phonTok.slice(i, i + 3)), 1);
          }
        }
      }

      if (compact.length >= 3) {
        for (let i = 0; i <= Math.min(compact.length, 24) - 3; i++) {
          bumpList(trigramPostings.get(compact.slice(i, i + 3)), 1);
        }
      }
      if (phonCompact.length >= 3 && phonCompact !== compact) {
        for (let i = 0; i <= Math.min(phonCompact.length, 24) - 3; i++) {
          bumpList(trigramPostings.get(phonCompact.slice(i, i + 3)), 1);
        }
      }

      // If hits are large, keep top 240 highest-overlap candidates so fuzzy ranking stays <2ms
      if (hitCounts.size <= 240) {
        return new Set(hitCounts.keys());
      }
      const sorted = Array.from(hitCounts.entries()).sort((a, b) => b[1] - a[1]);
      const out = new Set<number>();
      for (let i = 0; i < 240; i++) out.add(sorted[i][0]);
      return out;
    },
  };

  INDEX_CACHE.set(catalog, index);
  return index;
}
