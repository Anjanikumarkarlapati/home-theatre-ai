/**
 * Smart instant search + typo-tolerant fuzzy matching + Nearby Movie Detection engine.
 *
 * Works 100% locally in developer mode and production across Telugu, Hindi, and English catalogs:
 * - Handles exact titles, partial titles, Indian/English spelling variants & typos
 *   (e.g. "bahuabli" -> "Baahubali", "hi nana" -> "Hi Nanna", "prabas" -> "Prabhas", "rajamoli" -> "Rajamouli")
 * - Understands natural movie details: cast, director, year/decade, genre, mood, plot keywords, language, OTT app
 * - Understands "like <movie>" / "similar to <movie>" queries
 * - Detects Nearby Movies (same director, shared cast, similar mood/genre, close era, plot overlap, same OTT)
 * - Strictly honors Indian OTT availability and the verbatim unavailable message
 */

import { matchPlatformFilter, normalizeOttKey, type KnownOttKey } from "./ottPlatforms";
import {
  assessIndianOttAvailability,
  assessMovieQualityAndOutliers,
  computeCatalogQualityStats,
  INDIAN_OTT_UNAVAILABLE_MSG,
} from "./outlierDetector";
import type { Movie } from "./types";

export interface ParsedSearchIntent {
  years: number[];
  langs: Array<"te" | "hi" | "en">;
  ottKeys: KnownOttKey[];
  moods: string[];
  genres: string[];
  isLikeQuery: boolean;
  cleanText: string;
}

export interface SearchMatch {
  movie: Movie;
  score: number;
  matchType: "exact" | "prefix" | "token" | "fuzzy" | "attribute" | "plot";
  matchReason: string;
  availableInIndia: boolean;
  primaryOtt: string | null;
  availabilityMessage: string;
}

export interface NearbyMovieMatch {
  movie: Movie;
  score: number;
  seedTitle: string | null;
  nearbyReason: string;
  availableInIndia: boolean;
  primaryOtt: string | null;
  availabilityMessage: string;
}

export interface SmartSearchOptions {
  activeLang?: "all" | "te" | "hi" | "en";
  activePlatform?: string;
  activeMood?: string;
  excludedIds?: Set<number>;
  directLimit?: number;
  nearbyLimit?: number;
}

export interface SmartSearchResult {
  query: string;
  normalizedQuery: string;
  parsedIntent: ParsedSearchIntent;
  directMatches: SearchMatch[];
  nearbyMovies: NearbyMovieMatch[];
  didYouMean: string | null;
  totalDirectCount: number;
}

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "about",
  "movie",
  "movies",
  "film",
  "films",
  "watch",
  "show",
  "best",
  "good",
  "top",
  "new",
  "latest",
  "like",
  "similar",
  "near",
  "nearby",
  "indian",
  "ott",
]);

const LANG_ALIASES: Record<string, "te" | "hi" | "en"> = {
  telugu: "te",
  tollywood: "te",
  te: "te",
  hindi: "hi",
  bollywood: "hi",
  hi: "hi",
  english: "en",
  hollywood: "en",
  en: "en",
};

const OTT_QUERY_ALIASES: Record<string, KnownOttKey> = {
  netflix: "netflix",
  prime: "prime",
  amazon: "prime",
  primevideo: "prime",
  hotstar: "jiohotstar",
  jiohotstar: "jiohotstar",
  jiocinema: "jiohotstar",
  disney: "jiohotstar",
  aha: "aha",
  zee5: "zee5",
  zee: "zee5",
  sonyliv: "sonyliv",
  sony: "sonyliv",
  sunnxt: "sunnxt",
  appletv: "appletv",
  apple: "appletv",
  mubi: "mubi",
  lionsgate: "lionsgate",
  etvwin: "etvwin",
  etv: "etvwin",
  youtube: "youtube",
};

const GENRE_KEYWORDS = new Set([
  "action",
  "adventure",
  "animation",
  "biography",
  "comedy",
  "crime",
  "documentary",
  "drama",
  "family",
  "fantasy",
  "history",
  "horror",
  "music",
  "musical",
  "mystery",
  "romance",
  "scifi",
  "sci-fi",
  "science",
  "sport",
  "thriller",
  "war",
  "western",
]);

const MOOD_KEYWORDS: Record<string, string> = {
  intense: "intense",
  suspense: "intense",
  gripping: "intense",
  dark: "dark",
  gritty: "dark",
  light: "light",
  funny: "light",
  fun: "light",
  feelgood: "feel-good",
  heartwarming: "feel-good",
  emotional: "emotional",
  thoughtful: "thoughtful",
  smart: "thoughtful",
  mindbending: "mind-bending",
  romantic: "romantic",
  family: "family",
  epic: "epic",
  mass: "mass",
  inspiring: "inspiring",
};

export function normalizeSearchText(input: string): string {
  return (input || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function compactSearchText(input: string): string {
  return normalizeSearchText(input).replace(/[\s-]+/g, "");
}

export function titleAcronym(title: string): string {
  const words = normalizeSearchText(title)
    .split(/[\s-]+/)
    .filter(Boolean);
  if (words.length < 2) return "";
  return words.map((w) => w[0]).join("");
}

/**
 * Phonetic / Indian-transliteration skeleton to catch double letters and aspirated consonants:
 * "Baahubali" -> "bahubali", "Hi Nanna" -> "hi nana", "Prabhas" -> "prabas", "Salaar" -> "salar".
 */
export function phoneticCollapse(input: string): string {
  return normalizeSearchText(input)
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

/**
 * Damerau-Levenshtein edit distance (supports adjacent character transpositions like "bahuabli").
 */
export function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (Math.abs(m - n) > 6) return Math.abs(m - n);

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

/**
 * Bigram Dice coefficient in [0, 1] for fast fuzzy similarity.
 */
function diceBigramSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;

  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) || 0;
    if (count > 0) {
      overlap += 1;
      bigramsA.set(bg, count - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

/**
 * Returns similarity score in [0, 1] combining exact, phonetic collapse, edit distance, and Dice bigrams.
 */
export function fuzzyStringSimilarity(rawA: string, rawB: string): number {
  const a = normalizeSearchText(rawA);
  const b = normalizeSearchText(rawB);
  if (!a || !b) return 0;
  if (a === b) return 1;

  const pa = phoneticCollapse(a);
  const pb = phoneticCollapse(b);
  if (pa && pa === pb) return 0.96;

  if (b.startsWith(a) && a.length >= 2) {
    return 0.88 + Math.min(0.1, a.length / Math.max(b.length, 1) * 0.1);
  }
  if (pb.startsWith(pa) && pa.length >= 2) {
    return 0.84 + Math.min(0.1, pa.length / Math.max(pb.length, 1) * 0.1);
  }

  const maxLen = Math.max(pa.length, pb.length);
  const minLen = Math.min(pa.length, pb.length);
  if (minLen >= 3 && maxLen <= 28) {
    const dist = damerauLevenshtein(pa, pb);
    const maxAllowed = minLen <= 4 ? 1 : minLen <= 8 ? 2 : 3;
    if (dist <= maxAllowed) {
      return Math.max(0.7, 1 - dist / Math.max(maxLen, 1));
    }
  }

  return diceBigramSimilarity(pa, pb);
}

export function parseSearchIntent(rawQuery: string): ParsedSearchIntent {
  let cleaned = normalizeSearchText(rawQuery);
  let isLikeQuery = false;

  const likePrefixRe = /^(?:movies?\s+like|similar\s+to|like|near|nearby\s+to|more\s+like)\s+/i;
  if (likePrefixRe.test(cleaned)) {
    isLikeQuery = true;
    cleaned = cleaned.replace(likePrefixRe, "").trim();
  }

  const tokens = cleaned.split(" ").filter(Boolean);
  const years: number[] = [];
  const langs = new Set<"te" | "hi" | "en">();
  const ottKeys = new Set<KnownOttKey>();
  const moods = new Set<string>();
  const genres = new Set<string>();

  for (const tok of tokens) {
    if (/^(19|20)\d{2}$/.test(tok)) {
      years.push(Number(tok));
      continue;
    }
    if (/^20(0|1|2)0s$/.test(tok)) {
      years.push(Number(tok.slice(0, 4)) + 5);
      continue;
    }
    if (tok in LANG_ALIASES) {
      langs.add(LANG_ALIASES[tok]);
    }
    if (tok in OTT_QUERY_ALIASES) {
      ottKeys.add(OTT_QUERY_ALIASES[tok]);
    }
    if (GENRE_KEYWORDS.has(tok)) {
      genres.add(tok === "scifi" || tok === "sci-fi" || tok === "science" ? "science fiction" : tok);
    }
    if (tok in MOOD_KEYWORDS) {
      moods.add(MOOD_KEYWORDS[tok]);
    }
  }

  // Handle two-word OTT phrases like "prime video", "apple tv", "jio hotstar"
  if (cleaned.includes("prime video")) ottKeys.add("prime");
  if (cleaned.includes("apple tv")) ottKeys.add("appletv");
  if (cleaned.includes("jio hotstar") || cleaned.includes("disney hotstar")) ottKeys.add("jiohotstar");
  if (cleaned.includes("feel good")) moods.add("feel-good");
  if (cleaned.includes("sci fi")) genres.add("science fiction");

  return {
    years,
    langs: Array.from(langs),
    ottKeys: Array.from(ottKeys),
    moods: Array.from(moods),
    genres: Array.from(genres),
    isLikeQuery,
    cleanText: cleaned,
  };
}

function splitCastNames(cast: string | undefined): string[] {
  if (!cast) return [];
  return cast
    .split(/[,•|]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

function extractKeywords(text: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!text) return out;
  for (const tok of normalizeSearchText(text).split(" ")) {
    if (tok.length >= 4 && !STOP_WORDS.has(tok)) out.add(tok);
  }
  return out;
}

/**
 * Full smart search: returns typo-tolerant Direct Matches AND Nearby / Related Movies
 * with plain-language match & proximity reasons and verified Indian OTT attribution.
 */
export function searchMoviesWithNearby(
  catalog: Movie[],
  rawQuery: string,
  opts: SmartSearchOptions = {}
): SmartSearchResult {
  const query = rawQuery.trim();
  const parsedIntent = parseSearchIntent(query);
  const normalizedQuery = parsedIntent.cleanText;
  const directLimit = opts.directLimit ?? 24;
  const nearbyLimit = opts.nearbyLimit ?? 12;

  if (!normalizedQuery) {
    return {
      query,
      normalizedQuery: "",
      parsedIntent,
      directMatches: [],
      nearbyMovies: [],
      didYouMean: null,
      totalDirectCount: 0,
    };
  }

  const excluded = opts.excludedIds || new Set<number>();
  const activePlatform = opts.activePlatform || "ALL";
  const activeMood = opts.activeMood || "ALL";
  const stats = computeCatalogQualityStats(catalog);

  const queryTokens = normalizedQuery.split(/[\s-]+/).filter((t) => t.length >= 1);
  const meaningfulTokens = queryTokens.filter((t) => !STOP_WORDS.has(t) && (t.length >= 2 || /^\d$/.test(t)));
  const phoneticQuery = phoneticCollapse(normalizedQuery);
  const compactQuery = compactSearchText(normalizedQuery);

  const eligible = catalog.filter((mv) => {
    if (excluded.has(mv.id)) return false;
    if (activePlatform !== "ALL" && !matchPlatformFilter(mv.platforms, activePlatform)) {
      return false;
    }
    if (
      activeMood !== "ALL" &&
      !mv.moods.some((m) => m.toLowerCase() === activeMood.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  const directCandidates: SearchMatch[] = [];

  for (const mv of eligible) {
    const titleNorm = normalizeSearchText(mv.title);
    const origNorm = normalizeSearchText(mv.original_title || "");
    const titleCompact = compactSearchText(mv.title);
    const origCompact = compactSearchText(mv.original_title || "");
    const titleAcro = titleAcronym(mv.title);
    const titlePhonetic = phoneticCollapse(mv.title);
    const directorNorm = normalizeSearchText(mv.director || "");
    const castNames = splitCastNames(mv.cast);
    const castNorms = castNames.map((c) => ({ raw: c, norm: normalizeSearchText(c) }));
    const genresLower = mv.genres.map((g) => g.toLowerCase());
    const moodsLower = mv.moods.map((m) => m.toLowerCase());
    const overviewNorm = normalizeSearchText(`${mv.overview || ""} ${mv.why || ""}`);
    const ott = assessIndianOttAvailability(mv, activePlatform);
    const qa = assessMovieQualityAndOutliers(mv, stats);

    let score = 0;
    let matchType: SearchMatch["matchType"] = "token";
    let matchReason = "";

    // 1. Exact / compact / phonetic / acronym / prefix / substring title matching
    if (titleNorm === normalizedQuery || (origNorm && origNorm === normalizedQuery)) {
      score += 120;
      matchType = "exact";
      matchReason = "Exact title match";
    } else if (
      compactQuery.length >= 2 &&
      (titleCompact === compactQuery || (origCompact && origCompact === compactQuery))
    ) {
      score += 112;
      matchType = "exact";
      matchReason = "Exact title match";
    } else if (phoneticQuery.length >= 3 && titlePhonetic === phoneticQuery) {
      score += 108;
      matchType = "fuzzy";
      matchReason = "Close spelling match";
    } else if (compactQuery.length >= 3 && titleAcro && titleAcro === compactQuery) {
      score += 98;
      matchType = "token";
      matchReason = "Acronym match";
    } else if (titleNorm.startsWith(normalizedQuery) || (origNorm && origNorm.startsWith(normalizedQuery))) {
      score += 92;
      matchType = "prefix";
      matchReason = "Title match";
    } else if (
      compactQuery.length >= 3 &&
      (titleCompact.startsWith(compactQuery) || (origCompact && origCompact.startsWith(compactQuery)))
    ) {
      score += 88;
      matchType = "prefix";
      matchReason = "Title match";
    } else if (titleNorm.includes(normalizedQuery) || (origNorm && origNorm.includes(normalizedQuery))) {
      score += 78;
      matchType = "token";
      matchReason = "Title match";
    } else if (
      compactQuery.length >= 4 &&
      (titleCompact.includes(compactQuery) || (origCompact && origCompact.includes(compactQuery)))
    ) {
      score += 76;
      matchType = "token";
      matchReason = "Partial title match";
    } else {
      // Fuzzy full-title, base-title (before ':' / '-'), compact-title, or word-level typo check
      const baseTitle = mv.title.split(/[:–—-]/)[0]?.trim() || "";
      const fullSim = Math.max(
        fuzzyStringSimilarity(normalizedQuery, mv.title),
        baseTitle && baseTitle !== mv.title ? fuzzyStringSimilarity(normalizedQuery, baseTitle) : 0,
        compactQuery.length >= 4 ? fuzzyStringSimilarity(compactQuery, titleCompact) : 0
      );
      if (fullSim >= 0.72) {
        score += 55 + fullSim * 32;
        matchType = "fuzzy";
        matchReason = "Close spelling match";
      } else {
        const titleWords = titleNorm.split(/[\s-]+/).filter((w) => w.length >= 1);
        let bestWordSim = 0;
        let fuzzyWordHits = 0;
        for (const qt of meaningfulTokens) {
          if (qt.length < 2 && !/^\d$/.test(qt)) continue;
          let tokBest = 0;
          for (const tw of titleWords) {
            if (tw === qt || (qt.length >= 2 && tw.startsWith(qt))) {
              tokBest = Math.max(tokBest, 0.9);
            } else if (qt.length >= 3 && tw.length >= 3) {
              tokBest = Math.max(tokBest, fuzzyStringSimilarity(qt, tw));
            }
          }
          if (tokBest > bestWordSim) bestWordSim = tokBest;
          if (tokBest >= 0.76) fuzzyWordHits += 1;
        }
        if (fuzzyWordHits === meaningfulTokens.length && meaningfulTokens.length >= 2) {
          score += 52 + fuzzyWordHits * 16;
          matchType = "fuzzy";
          matchReason = "Partial / close title match";
        } else if (bestWordSim >= 0.76) {
          score += 36 + bestWordSim * 28;
          matchType = "fuzzy";
          matchReason = "Close title match";
        }
      }
    }

    // 2. Director match (exact, substring, or fuzzy typo)
    if (directorNorm) {
      if (directorNorm.includes(normalizedQuery) && normalizedQuery.length >= 3) {
        score += 62;
        if (!matchReason) {
          matchType = "attribute";
          matchReason = `Director · ${mv.director}`;
        }
      } else {
        const dirWords = directorNorm.split(" ").filter((w) => w.length >= 3);
        let dirHits = 0;
        for (const qt of meaningfulTokens) {
          if (qt.length < 3) continue;
          if (dirWords.some((dw) => dw.startsWith(qt) || fuzzyStringSimilarity(qt, dw) >= 0.8)) {
            dirHits += 1;
          }
        }
        if (dirHits > 0) {
          score += dirHits * 26;
          if (!matchReason) {
            matchType = "attribute";
            matchReason = `Director · ${mv.director}`;
          }
        }
      }
    }

    // 3. Cast match (exact, substring, or fuzzy typo e.g. "prabas" -> "Prabhas")
    let matchedActor: string | null = null;
    for (const actor of castNorms) {
      if (actor.norm.includes(normalizedQuery) && normalizedQuery.length >= 3) {
        score += 58;
        matchedActor = actor.raw;
        break;
      }
      const actorWords = actor.norm.split(" ").filter((w) => w.length >= 3);
      for (const qt of meaningfulTokens) {
        if (qt.length < 3) continue;
        if (actorWords.some((aw) => aw.startsWith(qt) || fuzzyStringSimilarity(qt, aw) >= 0.82)) {
          score += 26;
          matchedActor = actor.raw;
          break;
        }
      }
      if (matchedActor) break;
    }
    if (matchedActor && !matchReason) {
      matchType = "attribute";
      matchReason = `Cast · ${matchedActor}`;
    }

    // 4. Structured intent signals (year, language, OTT platform, genre, mood)
    const intentReasons: string[] = [];
    if (parsedIntent.years.length > 0) {
      const mvYear = Number(mv.year);
      if (Number.isFinite(mvYear)) {
        const exactYear = parsedIntent.years.some((y) => y === mvYear);
        const closeYear = parsedIntent.years.some((y) => Math.abs(y - mvYear) <= 2);
        if (exactYear) {
          score += 24;
          intentReasons.push(String(mvYear));
        } else if (closeYear) {
          score += 10;
        }
      }
    }

    if (parsedIntent.langs.length > 0 && parsedIntent.langs.includes(mv.lang_code as "te" | "hi" | "en")) {
      score += 18;
      intentReasons.push(mv.language || mv.lang_code.toUpperCase());
    }

    if (parsedIntent.ottKeys.length > 0) {
      const hasOtt = parsedIntent.ottKeys.some((k) => ott.indianKeys.includes(k));
      if (hasOtt) {
        score += 24;
        if (ott.primaryShortLabel) intentReasons.push(`On ${ott.primaryShortLabel}`);
      }
    }

    for (const g of parsedIntent.genres) {
      if (genresLower.some((mg) => mg.includes(g))) {
        score += 20;
        intentReasons.push(g.charAt(0).toUpperCase() + g.slice(1));
      }
    }

    for (const m of parsedIntent.moods) {
      if (moodsLower.some((mm) => mm.includes(m))) {
        score += 20;
        intentReasons.push(m.charAt(0).toUpperCase() + m.slice(1));
      }
    }

    // 5. Multi-token title/plot/synopsis keyword coverage
    if (meaningfulTokens.length > 0) {
      let tokenHits = 0;
      let plotHits = 0;
      const combinedTitle = `${titleNorm} ${origNorm}`;
      for (const tok of meaningfulTokens) {
        if (combinedTitle.includes(tok)) {
          tokenHits += 1;
        } else if (tok.length >= 4 && overviewNorm.includes(tok)) {
          plotHits += 1;
        }
      }
      if (tokenHits > 0) {
        score += tokenHits * 18;
        if (tokenHits === meaningfulTokens.length && meaningfulTokens.length >= 2) {
          score += 18;
        }
      }
      if (plotHits > 0) {
        score += plotHits * 14;
        if (!matchReason) {
          matchType = "plot";
          matchReason = "Matches plot details";
        }
      }
    }

    // Require minimum relevance before admitting as a direct match
    if (score < 18) continue;

    // Gentle preference for active language tab (without hiding cross-language exact matches!)
    if (opts.activeLang && opts.activeLang !== "all" && mv.lang_code === opts.activeLang) {
      score += 6;
    }

    // Credibility & Indian OTT tie-breaking
    score += qa.calibratedQuality * 8 + (ott.availableInIndia ? 4.5 : -3.5);

    if (!matchReason) {
      matchType = "attribute";
      matchReason =
        intentReasons.length > 0
          ? intentReasons.slice(0, 3).join(" · ")
          : "Matched movie details";
    }

    directCandidates.push({
      movie: mv,
      score: Number(score.toFixed(3)),
      matchType,
      matchReason,
      availableInIndia: ott.availableInIndia,
      primaryOtt: ott.primaryShortLabel,
      availabilityMessage: ott.availabilityMessage,
    });
  }

  directCandidates.sort((a, b) => b.score - a.score || a.movie.id - b.movie.id);
  const directMatches = directCandidates.slice(0, directLimit);
  const directIds = new Set(directMatches.map((d) => d.movie.id));

  // Suggest "Did you mean" when top hit was a fuzzy typo correction
  const didYouMean =
    directMatches.length > 0 &&
    directMatches[0].matchType === "fuzzy" &&
    normalizeSearchText(directMatches[0].movie.title) !== normalizedQuery
      ? directMatches[0].movie.title
      : null;

  // --- Nearby Movie Detection ---
  // Use up to top 3 direct matches as anchor seeds; if user typed a descriptive query with no direct title seed,
  // build a virtual seed from the parsed intent + query keywords so nearby suggestions still fire!
  const seeds = directMatches.slice(0, 3).map((d) => d.movie);
  const seedDirectors = new Map<string, string>();
  const seedCast = new Map<string, { raw: string; seedTitle: string }>();
  const seedGenres = new Set<string>(parsedIntent.genres);
  const seedMoods = new Set<string>(parsedIntent.moods);
  const seedLangs = new Set<string>(parsedIntent.langs);
  const seedYears: number[] = [...parsedIntent.years];
  const seedOttKeys = new Set<KnownOttKey>(parsedIntent.ottKeys);
  const seedKeywords = new Set<string>(meaningfulTokens.filter((t) => t.length >= 4));

  for (const seed of seeds) {
    if (seed.director) {
      seedDirectors.set(normalizeSearchText(seed.director), seed.title);
    }
    for (const actor of splitCastNames(seed.cast).slice(0, 4)) {
      const norm = normalizeSearchText(actor);
      if (norm && !seedCast.has(norm)) {
        seedCast.set(norm, { raw: actor, seedTitle: seed.title });
      }
    }
    for (const g of seed.genres) seedGenres.add(g.toLowerCase());
    for (const m of seed.moods) seedMoods.add(m.toLowerCase());
    if (seed.lang_code) seedLangs.add(seed.lang_code.toLowerCase());
    const yr = Number(seed.year);
    if (Number.isFinite(yr) && yr >= 2000) seedYears.push(yr);
    const seedOtt = assessIndianOttAvailability(seed, activePlatform);
    for (const k of seedOtt.indianKeys) seedOttKeys.add(k);
    for (const kw of extractKeywords(`${seed.overview || ""} ${seed.why || ""}`)) {
      seedKeywords.add(kw);
    }
  }

  const primarySeedTitle = seeds[0]?.title || null;
  const nearbyCandidates: NearbyMovieMatch[] = [];

  for (const mv of eligible) {
    if (directIds.has(mv.id)) continue;
    if (!mv.is_released || Number(mv.year) < 2000) continue;

    const ott = assessIndianOttAvailability(mv, activePlatform);
    const qa = assessMovieQualityAndOutliers(mv, stats);

    let prox = 0;
    const reasons: string[] = [];
    let matchedSeedTitle: string | null = primarySeedTitle;

    // 1. Same director
    const mvDirNorm = normalizeSearchText(mv.director || "");
    if (mvDirNorm && seedDirectors.has(mvDirNorm)) {
      prox += 3.4;
      matchedSeedTitle = seedDirectors.get(mvDirNorm) || primarySeedTitle;
      reasons.push(`Same director (${mv.director})`);
    }

    // 2. Shared cast member
    const mvCast = splitCastNames(mv.cast);
    for (const actor of mvCast) {
      const norm = normalizeSearchText(actor);
      const hit = seedCast.get(norm);
      if (hit) {
        prox += 2.8;
        matchedSeedTitle = hit.seedTitle;
        reasons.push(`Starring ${hit.raw}`);
        break;
      }
    }

    // 3. Shared genres & moods
    const sharedGenres = mv.genres.filter((g) => seedGenres.has(g.toLowerCase()));
    const sharedMoods = mv.moods.filter((m) => seedMoods.has(m.toLowerCase()));
    if (sharedGenres.length > 0) {
      prox += Math.min(2.8, sharedGenres.length * 1.35);
    }
    if (sharedMoods.length > 0) {
      prox += Math.min(3.0, sharedMoods.length * 1.55);
    }
    if (reasons.length === 0 && (sharedGenres.length > 0 || sharedMoods.length > 0)) {
      const tag = [sharedGenres[0], sharedMoods[0]].filter(Boolean).join(" & ");
      if (tag) {
        reasons.push(
          matchedSeedTitle
            ? `Similar ${tag} vibe to ${matchedSeedTitle}`
            : `Nearby ${tag} pick`
        );
      }
    }

    // 4. Same language
    if (mv.lang_code && seedLangs.has(mv.lang_code.toLowerCase())) {
      prox += 1.05;
    }

    // 5. Close release era (within ±3 years)
    const mvYear = Number(mv.year);
    if (Number.isFinite(mvYear) && seedYears.length > 0) {
      const minDiff = Math.min(...seedYears.map((y) => Math.abs(y - mvYear)));
      if (minDiff <= 2) {
        prox += 0.85;
      } else if (minDiff <= 5) {
        prox += 0.4;
      }
    }

    // 6. Shared Indian OTT platform
    const sharedOtt = ott.indianKeys.some((k) => seedOttKeys.has(k));
    if (sharedOtt) {
      prox += 0.65;
    }

    // 7. Plot / synopsis keyword overlap
    if (seedKeywords.size > 0) {
      const mvWords = extractKeywords(`${mv.overview || ""} ${mv.why || ""}`);
      let kwHits = 0;
      for (const kw of mvWords) {
        if (seedKeywords.has(kw)) kwHits += 1;
      }
      if (kwHits > 0) {
        prox += Math.min(1.8, kwHits * 0.45);
        if (reasons.length === 0) reasons.push("Similar theme & story");
      }
    }

    // 8. Soft fuzzy title proximity (catches sequels / franchise / spelling neighbors like "Baahubali 2", "Pushpa 2")
    const titleSim = fuzzyStringSimilarity(normalizedQuery, mv.title);
    if (titleSim >= 0.48) {
      prox += titleSim * 3.0;
      if (reasons.length === 0) reasons.push("Close title neighbor");
    }

    // Must have real proximity
    const minThreshold = seeds.length > 0 ? 2.4 : 1.5;
    if (prox < minThreshold) continue;

    // Credibility & Indian OTT quality weighting
    const total =
      prox +
      qa.calibratedQuality * 1.45 +
      (ott.availableInIndia ? 0.6 : -0.85);

    const ottSuffix = ott.availableInIndia
      ? `On ${ott.primaryShortLabel}`
      : INDIAN_OTT_UNAVAILABLE_MSG;

    const baseReason = reasons[0] || (matchedSeedTitle ? `Nearby to ${matchedSeedTitle}` : "Nearby match");
    const nearbyReason = ott.availableInIndia
      ? `${ottSuffix} · ${baseReason}`
      : INDIAN_OTT_UNAVAILABLE_MSG;

    nearbyCandidates.push({
      movie: mv,
      score: Number(total.toFixed(3)),
      seedTitle: matchedSeedTitle,
      nearbyReason,
      availableInIndia: ott.availableInIndia,
      primaryOtt: ott.primaryShortLabel,
      availabilityMessage: ott.availabilityMessage,
    });
  }

  nearbyCandidates.sort((a, b) => b.score - a.score || a.movie.id - b.movie.id);

  // Apply light director diversity so nearby movies aren't 6 movies by 1 director unless requested
  const selectedNearby: NearbyMovieMatch[] = [];
  const dirCounts: Record<string, number> = {};
  for (const cand of nearbyCandidates) {
    if (selectedNearby.length >= nearbyLimit) break;
    const d = normalizeSearchText(cand.movie.director || "");
    if (d && (dirCounts[d] || 0) >= 3) continue;
    if (d) dirCounts[d] = (dirCounts[d] || 0) + 1;
    selectedNearby.push(cand);
  }

  return {
    query,
    normalizedQuery,
    parsedIntent,
    directMatches,
    nearbyMovies: selectedNearby,
    didYouMean,
    totalDirectCount: directCandidates.length,
  };
}

/**
 * Helper to check if a query string explicitly mentions an OTT platform key.
 */
export function detectQueriedOttKey(query: string): KnownOttKey | null {
  const intent = parseSearchIntent(query);
  if (intent.ottKeys.length > 0) return intent.ottKeys[0];
  const directKey = normalizeOttKey(query);
  return directKey !== "other" ? directKey : null;
}
