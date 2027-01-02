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

import { matchesLanguageSelection } from "./artworkSegregation";
import { getCatalogFastIndex } from "./catalogIndex";
import { matchPlatformFilter, normalizeOttKey, type KnownOttKey } from "./ottPlatforms";
import {
  assessIndianOttAvailability,
  assessMovieQualityAndOutliers,
  INDIAN_OTT_UNAVAILABLE_MSG,
} from "./outlierDetector";
import {
  createEmptyNluConstraints,
  formatPlotExceptionLabel,
  formatPlotTropeLabel,
  type NluConstraints,
} from "./nlpTypes";
import {
  orderInvariantFuzzyScore,
  resolveEffectiveMinYear,
} from "./nlpTokenizer";
import type { Movie, TasteModel } from "./types";

export interface ParsedSearchIntent {
  years: number[];
  langs: Array<"te" | "hi" | "en" | "ml" | "ta">;
  ottKeys: KnownOttKey[];
  moods: string[];
  genres: string[];
  plotTropes: string[];
  plotExceptions: string[];
  exclusions: string[];
  people: string[];
  maxRuntimeMin: number | null;
  minYear: number | null;
  maxYear: number | null;
  wantsDubbed?: boolean;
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
  nluConstraints?: NluConstraints | null;
  tasteModel?: TasteModel | null;
  allowPre2000?: boolean;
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
  "without",
  "no",
  "not",
  "avoid",
  "under",
  "hours",
  "hour",
  "mins",
  "minutes",
  "min",
  "only",
  "something",
  "want",
  "show",
  "me",
  "find",
  "please",
]);

const INDIAN_CINEMA_TITLE_ALIASES: Array<[RegExp, string]> = [
  [/\bdrishiyam\b/gi, "drishyam"],
  [/\bmanjumel+\b|\bmanjummal\b/gi, "manjummel"],
  [/\bpremaluu+\b/gi, "premalu"],
  [/\bbahuabli\b|\bbahubali\b/gi, "baahubali"],
  [/\bhi nana\b/gi, "hi nanna"],
  [/\bavesham\b/gi, "aavesham"],
  [/\bsalar\b/gi, "salaar"],
  [/\bkantaraa\b/gi, "kantara"],
  [/\bhanu[\s-]?man\b/gi, "hanu-man"],
  [/\bkalki\s*2898\b/gi, "kalki 2898 ad"],
  [/\bkgf\b/gi, "k.g.f"],
];

const INDIAN_CINEMA_PEOPLE_ALIASES: Array<[RegExp, string]> = [
  [/\bfafa\b|\bfahad\s*fasil\b/i, "Fahadh Faasil"],
  [/\brajamoli\b|\bs\.?\s*s\.?\s*rajamouli\b|\bssr\b/i, "Rajamouli"],
  [/\bprabas\b/i, "Prabhas"],
  [/\btrivikram\b/i, "Trivikram"],
  [/\blokesh\b|\blcu\b/i, "Lokesh Kanagaraj"],
  [/\bmahesh\s*babu\b/i, "Mahesh Babu"],
  [/\ballu\s*arjun\b/i, "Allu Arjun"],
  [/\bjr\.?\s*ntr\b/i, "N. T. Rama Rao Jr."],
  [/\bram\s*charan\b/i, "Ram Charan"],
  [/\bvijay\s*deverakonda\b|\bvijay\s*devarakonda\b/i, "Vijay Deverakonda"],
  [/\bdulquer\b|\bdq\b/i, "Dulquer Salmaan"],
  [/\bvijay\s*sethupathi\b|\bvjs\b/i, "Vijay Sethupathi"],
];

const PLOT_TROPE_PATTERNS: Array<{ key: string; queryRe: RegExp; movieRe: RegExp }> = [
  {
    key: "twist",
    queryRe: /\b(twist|twists|plot twist|twist ending|unexpected ending|shocking twist)\b/i,
    movieRe: /\b(twist|twists|unexpected|unravel|shocking|secret|suspect|mystery|alibi|deception|mind-?bending)\b/i,
  },
  {
    key: "whodunit",
    queryRe: /\b(whodunit|whodunnit|detective|murder mystery|investigative|investigation)\b/i,
    movieRe: /\b(detective|murder|investigat\w*|suspect|clue|clues|whodunit|mystery|case|inspector|police)\b/i,
  },
  {
    key: "heist",
    queryRe: /\b(heist|robbery|con artist|caper)\b/i,
    movieRe: /\b(heist|robbery|rob|vault|con artist|scam|thief|thieves|caper|plan)\b/i,
  },
  {
    key: "courtroom",
    queryRe: /\b(courtroom|legal drama|lawyer|trial)\b/i,
    movieRe: /\b(courtroom|lawyer|attorney|judge|trial|verdict|justice|legal|case)\b/i,
  },
  {
    key: "time_loop",
    queryRe: /\b(time loop|time travel|multiverse|sci-?fi puzzle)\b/i,
    movieRe: /\b(time loop|time travel|timeline|multiverse|alternate|future|past|loop|sci-?fi)\b/i,
  },
  {
    key: "mind_bending",
    queryRe: /\b(mind-?bending|psychological|cerebral|puzzle)\b/i,
    movieRe: /\b(mind-?bending|psychological|puzzle|memory|illusion|reality|twist|cerebral|conspiracy)\b/i,
  },
  {
    key: "girls_night",
    queryRe: /\b(girls?\s*night(\s*out)?|bachelorette|rom-?com|romcom)\b/i,
    movieRe: /\b(friends|friendship|rom-?com|wedding|love|crush|sister|reunion|road trip|fun|comedy|musical|charming|heartwarming)\b/i,
  },
  {
    key: "feel_good",
    queryRe: /\b(feel-?good|heartwarming|uplifting|wholesome|breezy|lighthearted)\b/i,
    movieRe: /\b(heartwarming|feel-?good|uplifting|warm|friendship|charming|joy|breezy|family|coming-of-age|comedy|romance)\b/i,
  },
  {
    key: "cozy",
    queryRe: /\b(cozy|cosy|comfort|rainy day|monsoon)\b/i,
    movieRe: /\b(warm|cozy|comfort|rain|monsoon|family|friendship|nostalgic|slice-of-life|gentle|heartwarming)\b/i,
  },
  {
    key: "slow_burn",
    queryRe: /\b(slow-?burn|atmospheric|grounded)\b/i,
    movieRe: /\b(slow-?burn|atmospheric|brooding|tension|quiet|grounded|character study|unravel)\b/i,
  },
  {
    key: "revenge",
    queryRe: /\b(revenge|vengeance|payback)\b/i,
    movieRe: /\b(revenge|vengeance|avenge|payback|retribution)\b/i,
  },
  {
    key: "survival",
    queryRe: /\b(survival|trapped|rescue)\b/i,
    movieRe: /\b(survival|survive|trapped|rescue|cave|stranded|wilderness|escape)\b/i,
  },
  {
    key: "inspirational_comeback",
    queryRe: /\b(inspirational|comeback|underdog|motivational|triumph|never give up)\b/i,
    movieRe: /\b(inspirational|comeback|underdog|triumph|sports|biopic|dream|courage|overcome|coach|champion|rise|drama|uplifting|journey)\b/i,
  },
  {
    key: "family_parents",
    queryRe: /\b(parents|clean family|family night|all ages|with kids|with family)\b/i,
    movieRe: /\b(family|heartwarming|warm|feel-?good|comedy|wholesome|bonding|father|mother|parents|drama|celebration)\b/i,
  },
  {
    key: "new_ott_drops",
    queryRe: /\b(new ott|latest ott|ott releases|this week|just dropped|fresh releases|trending)\b/i,
    movieRe: /\b(action|thriller|drama|comedy|romance|crime|family|mystery|adventure|2025|2026)\b/i,
  },
];

const EXCEPTION_BLOCK_PATTERNS: Record<string, { blockedGenres: string[]; blockedMoods: string[]; blockedTextRe: RegExp }> = {
  no_dark_trauma: {
    blockedGenres: ["horror", "war"],
    blockedMoods: ["dark", "gritty"],
    blockedTextRe:
      /\b(trauma|traumatic|abuse|abused|assault|rape|suicide|suicidal|grief|grieving|terminal illness|cancer|genocide|massacre|torture|gore|gory|slasher|serial killer|brutal|tragedy|tragic|bleak|depressing|disturbing|haunted|exorcism|zombie|cannibal|cartel|bereavement|devastating)\b/i,
  },
  no_horror: {
    blockedGenres: ["horror"],
    blockedMoods: [],
    blockedTextRe: /\b(horror|slasher|haunted|exorcism|possessed|demon|ghost|zombie|vampire|poltergeist|supernatural terror)\b/i,
  },
  no_gore: {
    blockedGenres: ["horror"],
    blockedMoods: [],
    blockedTextRe: /\b(gore|gory|slasher|bloodbath|brutal|torture|massacre|cannibal|chainsaw|dismember|splatter|ultra-?violent)\b/i,
  },
  no_sad_ending: {
    blockedGenres: ["war"],
    blockedMoods: ["dark"],
    blockedTextRe: /\b(tragedy|tragic|suicide|bereavement|mourning|terminal illness|bleak|devastating|heartbreaking loss|grief)\b/i,
  },
  no_crime: {
    blockedGenres: ["crime"],
    blockedMoods: ["gritty"],
    blockedTextRe: /\b(gangster|mafia|cartel|drug lord|underworld|serial killer|murdered|heist)\b/i,
  },
  no_slapstick: {
    blockedGenres: [],
    blockedMoods: [],
    blockedTextRe: /\b(slapstick|spoof|goofy|silly prank|zany)\b/i,
  },
};

function expandIndianCinemaAliases(raw: string): { expanded: string; people: string[] } {
  let text = raw;
  for (const [re, replacement] of INDIAN_CINEMA_TITLE_ALIASES) {
    text = text.replace(re, replacement);
  }
  const people: string[] = [];
  for (const [re, canonical] of INDIAN_CINEMA_PEOPLE_ALIASES) {
    if (re.test(text)) {
      people.push(canonical);
      text = text.replace(re, canonical);
    }
  }
  return { expanded: text, people };
}

function movieViolatesPlotExceptions(
  mv: Movie,
  plotExceptions: string[],
  exclusions: string[]
): boolean {
  const genresLower = mv.genres.map((g) => g.toLowerCase());
  const moodsLower = mv.moods.map((m) => m.toLowerCase());
  const blob = `${mv.title || ""} ${mv.overview || ""} ${mv.why || ""} ${(mv.keywords || []).join(" ")}`;

  for (const exKey of plotExceptions) {
    const normKey = exKey.trim().toLowerCase().replace(/[\s-]+/g, "_");
    const rule = EXCEPTION_BLOCK_PATTERNS[normKey];
    if (!rule) continue;
    if (rule.blockedGenres.some((g) => genresLower.includes(g))) return true;
    if (rule.blockedMoods.some((m) => moodsLower.includes(m))) return true;
    if (rule.blockedTextRe.test(blob)) return true;
  }

  if (exclusions.length > 0) {
    const haystack = [
      ...genresLower,
      ...moodsLower,
      (mv.lang_code || "").toLowerCase(),
      (mv.language || "").toLowerCase(),
    ];
    for (const ex of exclusions) {
      const cleanEx = ex.trim().toLowerCase();
      if (!cleanEx) continue;
      if (haystack.some((h) => h.includes(cleanEx))) return true;
      const escaped = cleanEx.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (cleanEx.length >= 4 && new RegExp(`\\b${escaped}\\b`, "i").test(blob)) return true;
    }
  }

  return false;
}

const LANG_ALIASES: Record<string, "te" | "hi" | "en" | "ml" | "ta"> = {
  telugu: "te",
  tollywood: "te",
  te: "te",
  hindi: "hi",
  bollywood: "hi",
  hi: "hi",
  english: "en",
  hollywood: "en",
  en: "en",
  malayalam: "ml",
  mollywood: "ml",
  ml: "ml",
  tamil: "ta",
  kollywood: "ta",
  ta: "ta",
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

const NON_ASCII_SEARCH_RE = /[^\x00-\x7f]/;
const DL_MAX_DIM = 36;
let dlPrev2 = new Int32Array(DL_MAX_DIM);
let dlPrev1 = new Int32Array(DL_MAX_DIM);
let dlCurr = new Int32Array(DL_MAX_DIM);

export function normalizeSearchText(input: string): string {
  if (!input) return "";
  let s = input.toLowerCase();
  if (NON_ASCII_SEARCH_RE.test(s)) {
    s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  }
  return s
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

function phoneticCollapseNormalized(norm: string): string {
  if (!norm) return "";
  return norm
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
 * Phonetic / Indian-transliteration skeleton to catch double letters and aspirated consonants:
 * "Baahubali" -> "bahubali", "Hi Nanna" -> "hi nana", "Prabhas" -> "prabas", "Salaar" -> "salar".
 */
export function phoneticCollapse(input: string): string {
  return phoneticCollapseNormalized(normalizeSearchText(input));
}

/**
 * Zero-allocation Damerau-Levenshtein edit distance (supports adjacent character transpositions like "bahuabli").
 */
export function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const diff = m > n ? m - n : n - m;
  if (diff > 6) return diff;

  if (n + 1 > dlCurr.length) {
    const cap = n + 8;
    dlPrev2 = new Int32Array(cap);
    dlPrev1 = new Int32Array(cap);
    dlCurr = new Int32Array(cap);
  }

  for (let j = 0; j <= n; j++) dlPrev1[j] = j;

  for (let i = 1; i <= m; i++) {
    dlCurr[0] = i;
    const ai = a.charCodeAt(i - 1);
    const aiPrev = i > 1 ? a.charCodeAt(i - 2) : -1;
    for (let j = 1; j <= n; j++) {
      const bj = b.charCodeAt(j - 1);
      const cost = ai === bj ? 0 : 1;
      const del = dlPrev1[j] + 1;
      const ins = dlCurr[j - 1] + 1;
      const sub = dlPrev1[j - 1] + cost;
      let val = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
      if (i > 1 && j > 1 && ai === b.charCodeAt(j - 2) && aiPrev === bj) {
        const trans = dlPrev2[j - 2] + 1;
        if (trans < val) val = trans;
      }
      dlCurr[j] = val;
    }
    const tmp = dlPrev2;
    dlPrev2 = dlPrev1;
    dlPrev1 = dlCurr;
    dlCurr = tmp;
  }
  return dlPrev1[n];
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

function fuzzyNormalizedSimilarity(a: string, b: string, prePa?: string, prePb?: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;

  const pa = prePa !== undefined ? prePa : phoneticCollapseNormalized(a);
  const pb = prePb !== undefined ? prePb : phoneticCollapseNormalized(b);
  if (pa && pa === pb) return 0.96;

  if (b.startsWith(a) && a.length >= 2) {
    return 0.88 + Math.min(0.1, (a.length / Math.max(b.length, 1)) * 0.1);
  }
  if (pb.startsWith(pa) && pa.length >= 2) {
    return 0.84 + Math.min(0.1, (pa.length / Math.max(pb.length, 1)) * 0.1);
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

/**
 * Returns similarity score in [0, 1] combining exact, phonetic collapse, edit distance, and Dice bigrams.
 */
export function fuzzyStringSimilarity(rawA: string, rawB: string): number {
  const a = normalizeSearchText(rawA);
  const b = normalizeSearchText(rawB);
  return fuzzyNormalizedSimilarity(a, b);
}

export function parseSearchIntent(rawQuery: string): ParsedSearchIntent {
  const { expanded, people } = expandIndianCinemaAliases(rawQuery);
  let cleaned = normalizeSearchText(expanded);
  let isLikeQuery = false;

  const likePrefixRe = /^(?:movies?\s+like|similar\s+to|like|near|nearby\s+to|more\s+like)\s+/i;
  if (likePrefixRe.test(cleaned)) {
    isLikeQuery = true;
    cleaned = cleaned.replace(likePrefixRe, "").trim();
  }

  const plotTropes = new Set<string>();
  const plotExceptions = new Set<string>();
  const exclusions = new Set<string>();

  // Parse explicit plot exceptions ("without dark trauma", "no horror", "no gore", "no sad ending", "no crime", "no slapstick")
  if (/\b(no|without|not|avoid|zero)\s+(?:heavy\s+|dark\s+)?(trauma|dark\s*trauma|tragic|tragedy|bleak|depressing|disturbing)\b/i.test(cleaned)) {
    plotExceptions.add("no_dark_trauma");
    if (/\b(tragic|tragedy|sad|depressing|bleak)\b/i.test(cleaned)) {
      plotExceptions.add("no_sad_ending");
    }
  }
  if (/\b(no|without|not|avoid|zero)\s+(?:mindless\s+)?(horror|scary|ghosts?|haunted)\b/i.test(cleaned)) {
    plotExceptions.add("no_horror");
    exclusions.add("horror");
  }
  if (/\b(no|without|not|avoid|zero)\s+(?:mindless\s+|heavy\s+)?(gore|gory|violence|violent|blood|slasher)\b/i.test(cleaned)) {
    plotExceptions.add("no_gore");
  }
  if (/\b(no|without|not|avoid|zero)\s+(?:sad\s*ending|sad|heavy\s*tragedy|tragedy|tragic)\b/i.test(cleaned)) {
    plotExceptions.add("no_sad_ending");
  }
  if (/\b(no|without|not|avoid|zero)\s+(crime|gangster|mafia)\b/i.test(cleaned)) {
    plotExceptions.add("no_crime");
    exclusions.add("crime");
  }
  if (/\b(no|without|not|avoid|zero)\s+(slapstick|silly|cheesy)\b/i.test(cleaned)) {
    plotExceptions.add("no_slapstick");
  }
  // Catch generic "no <genre>" or "without <genre>" exclusions before tokenizing positive genres
  const negationRe = /\b(?:no|without|avoid|not)\s+([a-z-]+)(?:\s+(?:or|and)\s+([a-z-]+))?/gi;
  let negMatch: RegExpExecArray | null;
  const negatedWords = new Set<string>();
  while ((negMatch = negationRe.exec(cleaned)) !== null) {
    for (const grp of [negMatch[1], negMatch[2]]) {
      if (!grp) continue;
      const g = grp.toLowerCase();
      negatedWords.add(g);
      if (GENRE_KEYWORDS.has(g) || g === "dark" || g === "sad" || g === "violent" || g === "gore" || g === "trauma" || g === "tragedy") {
        exclusions.add(g);
      }
    }
  }

  // Parse plot tropes
  for (const trope of PLOT_TROPE_PATTERNS) {
    if (trope.queryRe.test(cleaned)) {
      plotTropes.add(trope.key);
    }
  }
  if (plotTropes.has("girls_night")) {
    plotExceptions.add("no_horror");
    plotExceptions.add("no_gore");
    plotExceptions.add("no_crime");
  }

  // Parse runtime cap ("under 1.5 hours", "under 2 hours", "under 2h", "<= 120 min", "90 min thriller", "short movie")
  let maxRuntimeMin: number | null = null;
  const hrMatch =
    rawQuery.match(/\b(?:under|below|less than|max|sub|within)\s*(\d(?:\.\d)?)\s*-?\s*(?:h|hr|hrs|hour|hours)\b/i) ||
    rawQuery.match(/(?:<=?|<)\s*(\d(?:\.\d)?)\s*(?:h|hr|hrs|hour|hours)\b/i) ||
    cleaned.match(/\b(?:under|below|less than|max|sub|within)\s*(\d)\s*-?\s*(?:h|hr|hrs|hour|hours)\b/i);
  const minMatch =
    rawQuery.match(/\b(?:under|below|less than|max|within)\s*(\d{2,3})\s*-?\s*(?:m|min|mins|minute|minutes)\b/i) ||
    rawQuery.match(/(?:<=?|<)\s*(\d{2,3})\s*(?:m|min|mins|minute|minutes)\b/i) ||
    cleaned.match(/\b(\d{2,3})\s*-?\s*(?:min|mins|minute|minutes)\s+(?:movie|movies|film|films|watch|thriller|comedy|drama|action)\b/i);
  if (minMatch) {
    const val = Number(minMatch[1]);
    if (val >= 45 && val <= 240) maxRuntimeMin = val;
  } else if (hrMatch) {
    const val = Math.round(Number(hrMatch[1]) * 60);
    if (val >= 45 && val <= 240) maxRuntimeMin = val;
  } else if (/\b(short movie|short film|quick watch|weeknight|crisp watch)\b/i.test(cleaned)) {
    maxRuntimeMin = 120;
  }

  // Parse decade / explicit year range ("2010s", "after 2020", "since 2022", "2018-2023", "before 2015")
  let minYear: number | null = null;
  let maxYear: number | null = null;
  const rangeMatch =
    cleaned.match(/\b(?:from\s+)?(20\d{2})\s*(?:to|-)\s*(20\d{2})\b/i);
  const afterMatch =
    cleaned.match(/\b(?:after|since|post|from)\s+(20\d{2})\b/i) ||
    cleaned.match(/\b(20\d{2})\s+onwards\b/i);
  const beforeMatch = cleaned.match(/\b(?:before|pre|until|upto|up to)\s+(20\d{2})\b/i);
  const decadeMatch = cleaned.match(/\b(20(?:0|1|2)0)s\b/);
  if (rangeMatch) {
    const y1 = Number(rangeMatch[1]);
    const y2 = Number(rangeMatch[2]);
    minYear = Math.min(y1, y2);
    maxYear = Math.max(y1, y2);
  } else if (afterMatch || beforeMatch) {
    if (afterMatch) minYear = Number(afterMatch[1]);
    if (beforeMatch) maxYear = Number(beforeMatch[1]);
  } else if (decadeMatch) {
    minYear = Number(decadeMatch[1]);
    maxYear = minYear + 9;
  } else if (/\b(recent|latest|brand new)\b/i.test(cleaned)) {
    minYear = 2023;
  }

  // Strip negation clauses from positive genre/mood token scanning so "comedy without horror" doesn't add horror!
  const positiveText = cleaned
    .replace(/\b(?:no|without|avoid|not|zero)\s+(?:heavy\s+|dark\s+|mindless\s+)?[a-z-]+(?:\s+(?:or|and)\s+[a-z-]+)?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const tokens = positiveText.split(" ").filter(Boolean);
  const years: number[] = [];
  const langs = new Set<"te" | "hi" | "en" | "ml" | "ta">();
  const ottKeys = new Set<KnownOttKey>();
  const moods = new Set<string>();
  const genres = new Set<string>();
  let wantsDubbed = false;

  for (const tok of tokens) {
    if (/^(19|20)\d{2}$/.test(tok)) {
      years.push(Number(tok));
      continue;
    }
    if (/^20(0|1|2)0s$/.test(tok)) {
      years.push(Number(tok.slice(0, 4)) + 5);
      continue;
    }
    if (tok === "dub" || tok === "dubs" || tok === "dubbed") {
      wantsDubbed = true;
      continue;
    }
    if (tok in LANG_ALIASES) {
      langs.add(LANG_ALIASES[tok]);
    }
    if (tok in OTT_QUERY_ALIASES) {
      ottKeys.add(OTT_QUERY_ALIASES[tok]);
    }
    if (GENRE_KEYWORDS.has(tok) && !negatedWords.has(tok)) {
      genres.add(tok === "scifi" || tok === "sci-fi" || tok === "science" ? "science fiction" : tok);
    }
    if (tok in MOOD_KEYWORDS && !negatedWords.has(tok)) {
      moods.add(MOOD_KEYWORDS[tok]);
    }
  }

  // Handle multi-word Indian & global OTT & mood phrases
  if (positiveText.includes("prime video") || positiveText.includes("amazon prime")) ottKeys.add("prime");
  if (positiveText.includes("apple tv")) ottKeys.add("appletv");
  if (positiveText.includes("jio hotstar") || positiveText.includes("disney hotstar")) ottKeys.add("jiohotstar");
  if (positiveText.includes("sun nxt")) ottKeys.add("sunnxt");
  if (positiveText.includes("sony liv")) ottKeys.add("sonyliv");
  if (positiveText.includes("etv win")) ottKeys.add("etvwin");
  if (positiveText.includes("mx player")) ottKeys.add("mxplayer");
  if (positiveText.includes("manorama max")) ottKeys.add("manoramamax");
  if (positiveText.includes("lionsgate play")) ottKeys.add("lionsgate");
  if (positiveText.includes("vi movies")) ottKeys.add("vimovies");
  if (positiveText.includes("google play")) ottKeys.add("googleplay");
  if (positiveText.includes("zee 5")) ottKeys.add("zee5");
  if (positiveText.includes("feel good")) {
    moods.add("feel-good");
    plotTropes.add("feel_good");
  }
  if (positiveText.includes("sci fi")) genres.add("science fiction");
  if (positiveText.includes("dubbed in telugu") || positiveText.includes("telugu dub")) wantsDubbed = true;
  if (positiveText.includes("rom com") || positiveText.includes("romcom")) {
    genres.add("romance");
    genres.add("comedy");
  }

  return {
    years,
    langs: Array.from(langs),
    ottKeys: Array.from(ottKeys),
    moods: Array.from(moods),
    genres: Array.from(genres),
    plotTropes: Array.from(plotTropes),
    plotExceptions: Array.from(plotExceptions),
    exclusions: Array.from(exclusions),
    people,
    maxRuntimeMin,
    minYear,
    maxYear,
    wantsDubbed,
    isLikeQuery,
    cleanText: positiveText || cleaned,
  };
}

/**
 * Builds instant zero-latency structured NluConstraints from local NLP parsing so interactive
 * filter chips and plot-exception filters work immediately on keystroke and offline.
 */
export function buildLocalNluConstraints(rawQuery: string): NluConstraints {
  const intent = parseSearchIntent(rawQuery);
  const base = createEmptyNluConstraints(intent.cleanText || rawQuery);
  const scopedLangs = intent.langs.filter((l): l is "te" | "hi" | "en" => l === "te" || l === "hi" || l === "en");
  if ((intent.langs.includes("ml") || intent.langs.includes("ta")) && intent.wantsDubbed && !scopedLangs.includes("te")) {
    scopedLangs.push("te");
  }
  return {
    ...base,
    intent: intent.isLikeQuery
      ? "similar_to"
      : intent.genres.length > 0 || intent.plotTropes.length > 0 || intent.plotExceptions.length > 0
        ? "recommend"
        : "search",
    cleanedQuery: intent.cleanText || rawQuery.trim(),
    languages: scopedLangs,
    ottPlatforms: intent.ottKeys,
    genres: intent.genres,
    moods: intent.moods,
    plotTropes: intent.plotTropes,
    plotExceptions: intent.plotExceptions,
    maxRuntimeMin: intent.maxRuntimeMin,
    minYear: intent.minYear,
    maxYear: intent.maxYear,
    people: intent.people,
    exclusions: intent.exclusions,
    confidence: 0.72,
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
  const nlu = opts.nluConstraints ?? null;
  const baseIntent = parseSearchIntent(nlu?.cleanedQuery || query);

  const parsedIntent: ParsedSearchIntent = nlu
    ? {
        years: baseIntent.years,
        langs: Array.from(new Set([...baseIntent.langs, ...nlu.languages])),
        ottKeys: Array.from(new Set([...baseIntent.ottKeys, ...nlu.ottPlatforms])),
        moods: Array.from(new Set([...baseIntent.moods, ...nlu.moods.map((m) => m.toLowerCase())])),
        genres: Array.from(new Set([...baseIntent.genres, ...nlu.genres.map((g) => g.toLowerCase())])),
        plotTropes: Array.from(new Set([...baseIntent.plotTropes, ...(nlu.plotTropes || []).map((t) => t.toLowerCase())])),
        plotExceptions: Array.from(
          new Set([...baseIntent.plotExceptions, ...(nlu.plotExceptions || []).map((e) => e.toLowerCase())])
        ),
        exclusions: Array.from(new Set([...baseIntent.exclusions, ...nlu.exclusions.map((e) => e.toLowerCase())])),
        people: Array.from(new Set([...baseIntent.people, ...nlu.people])),
        maxRuntimeMin: nlu.maxRuntimeMin ?? baseIntent.maxRuntimeMin,
        minYear: nlu.minYear ?? baseIntent.minYear,
        maxYear: nlu.maxYear ?? baseIntent.maxYear,
        wantsDubbed: baseIntent.wantsDubbed,
        isLikeQuery: baseIntent.isLikeQuery || nlu.intent === "similar_to" || nlu.referenceTitles.length > 0,
        cleanText: baseIntent.cleanText || normalizeSearchText(query),
      }
    : baseIntent;

  const normalizedQuery = parsedIntent.cleanText || normalizeSearchText(query);
  const directLimit = opts.directLimit ?? 24;
  const nearbyLimit = opts.nearbyLimit ?? 12;

  const hasStructuredNlu = Boolean(
    (nlu &&
      (nlu.languages.length > 0 ||
        nlu.ottPlatforms.length > 0 ||
        nlu.genres.length > 0 ||
        nlu.moods.length > 0 ||
        (nlu.plotTropes?.length ?? 0) > 0 ||
        (nlu.plotExceptions?.length ?? 0) > 0 ||
        nlu.maxRuntimeMin !== null ||
        nlu.minYear !== null ||
        nlu.maxYear !== null ||
        nlu.referenceTitles.length > 0 ||
        nlu.people.length > 0)) ||
      parsedIntent.plotTropes.length > 0 ||
      parsedIntent.plotExceptions.length > 0 ||
      parsedIntent.maxRuntimeMin !== null ||
      parsedIntent.minYear !== null
  );

  if (!normalizedQuery && !hasStructuredNlu) {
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
  const fastIdx = getCatalogFastIndex(catalog);
  const stats = fastIdx.qualityStats;
  const tasteModel = opts.tasteModel ?? null;

  const queryTokens = normalizedQuery.split(/[\s-]+/).filter((t) => t.length >= 1);
  const meaningfulTokens = queryTokens.filter((t) => !STOP_WORDS.has(t) && (t.length >= 2 || /^\d$/.test(t)));
  const phoneticQuery = phoneticCollapse(normalizedQuery);
  const compactQuery = compactSearchText(normalizedQuery);

  const nluPeopleNorms = parsedIntent.people.map((p) => normalizeSearchText(p)).filter(Boolean);
  const nluRefNorms = (nlu?.referenceTitles || []).map((t) => normalizeSearchText(t)).filter(Boolean);
  const activePlotExceptions = parsedIntent.plotExceptions;
  const activeExclusions = parsedIntent.exclusions;
  const activeMaxRuntime = parsedIntent.maxRuntimeMin;
  const yearWindow = resolveEffectiveMinYear({
    query,
    nlu: { year_min: parsedIntent.minYear, year_max: parsedIntent.maxYear },
    allowPre2000Override: opts.allowPre2000,
  });
  const effectiveMinYear = yearWindow.minYear;
  const activeMaxYear = parsedIntent.maxYear ?? yearWindow.maxYear;

  // Locate explicit reference-title seed movies from the full catalog BEFORE applying target language/OTT filters
  // so queries like "like RRR but in Hindi on Netflix" inherit RRR's vibe while filtering results to Hindi/Netflix!
  const explicitRefSeeds: Movie[] = [];
  if (nluRefNorms.length > 0) {
    for (const mv of catalog) {
      const entry = fastIdx.entryById.get(mv.id);
      const tn = entry ? entry.titleNorm : normalizeSearchText(mv.title);
      if (nluRefNorms.some((rn) => tn === rn || tn.includes(rn) || fuzzyStringSimilarity(rn, mv.title) >= 0.78)) {
        explicitRefSeeds.push(mv);
      }
    }
  }
  const explicitRefSeedIds = new Set(explicitRefSeeds.map((m) => m.id));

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
    if (nlu && nlu.languages.length > 0) {
      const langMatched = nlu.languages.some((l) => matchesLanguageSelection(mv, l));
      if (!langMatched) return false;
    }
    if (nlu && nlu.ottPlatforms.length > 0) {
      const entry = fastIdx.entryById.get(mv.id);
      const ottCheck =
        entry && activePlatform === "ALL" ? entry.ott : assessIndianOttAvailability(mv, activePlatform);
      if (!nlu.ottPlatforms.some((k) => ottCheck.indianKeys.includes(k))) {
        return false;
      }
    }
    if (
      activeMaxRuntime &&
      typeof mv.runtime === "number" &&
      mv.runtime > 0 &&
      mv.runtime > activeMaxRuntime
    ) {
      return false;
    }
    const mvYr = Number(mv.year);
    if (Number.isFinite(mvYr) && mvYr > 0 && mvYr < effectiveMinYear) {
      return false;
    }
    if (activeMaxYear && Number.isFinite(mvYr) && mvYr > activeMaxYear) {
      return false;
    }
    if (
      (activePlotExceptions.length > 0 || activeExclusions.length > 0) &&
      movieViolatesPlotExceptions(mv, activePlotExceptions, activeExclusions)
    ) {
      return false;
    }
    return true;
  });

  // Sub-2ms candidate pre-filter: when user types a title/person search without broad attribute filters,
  // narrow fuzzy scoring via the precomputed inverted trigram/phonetic index!
  const hasBroadAttributeFilter =
    hasStructuredNlu ||
    parsedIntent.genres.length > 0 ||
    parsedIntent.moods.length > 0 ||
    parsedIntent.langs.length > 0 ||
    parsedIntent.ottKeys.length > 0 ||
    parsedIntent.years.length > 0 ||
    parsedIntent.wantsDubbed;
  const candidateIdxSet =
    !hasBroadAttributeFilter && eligible.length > 160 && normalizedQuery.length >= 2
      ? fastIdx.queryCandidateIndices(normalizedQuery, phoneticQuery, parsedIntent.people)
      : null;

  const directCandidates: SearchMatch[] = [];

  for (const mv of eligible) {
    const entry = fastIdx.entryById.get(mv.id);
    if (candidateIdxSet && candidateIdxSet.size > 0 && entry && !candidateIdxSet.has(entry.idx)) {
      continue;
    }
    const titleNorm = entry ? entry.titleNorm : normalizeSearchText(mv.title);
    const origNorm = entry ? entry.origNorm : normalizeSearchText(mv.original_title || "");
    const titleCompact = entry ? entry.titleCompact : compactSearchText(mv.title);
    const origCompact = entry ? entry.origCompact : compactSearchText(mv.original_title || "");
    const titleAcro = entry ? entry.titleAcro : titleAcronym(mv.title);
    const titlePhonetic = entry ? entry.titlePhonetic : phoneticCollapse(mv.title);
    const directorNorm = entry ? entry.directorNorm : normalizeSearchText(mv.director || "");
    const castNorms = entry
      ? entry.castNorms
      : splitCastNames(mv.cast).map((c) => ({ raw: c, norm: normalizeSearchText(c), words: normalizeSearchText(c).split(" ") }));
    const genresLower = entry ? entry.genresLower : mv.genres.map((g) => g.toLowerCase());
    const moodsLower = entry ? entry.moodsLower : mv.moods.map((m) => m.toLowerCase());
    const overviewNorm = entry ? entry.overviewNorm : normalizeSearchText(`${mv.overview || ""} ${mv.why || ""}`);
    const ott =
      entry && activePlatform === "ALL" ? entry.ott : assessIndianOttAvailability(mv, activePlatform);
    const qa = entry ? entry.quality : assessMovieQualityAndOutliers(mv, stats);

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
      const baseTitle = entry ? entry.baseTitleNorm : normalizeSearchText(mv.title.split(/[:–—-]/)[0]?.trim() || "");
      const fullSim = Math.max(
        Math.abs(normalizedQuery.length - titleNorm.length) <= Math.max(4, Math.ceil(normalizedQuery.length * 0.4))
          ? fuzzyNormalizedSimilarity(normalizedQuery, titleNorm, phoneticQuery, titlePhonetic)
          : 0,
        baseTitle && baseTitle !== titleNorm && Math.abs(normalizedQuery.length - baseTitle.length) <= Math.max(4, Math.ceil(normalizedQuery.length * 0.4))
          ? fuzzyNormalizedSimilarity(normalizedQuery, baseTitle, phoneticQuery)
          : 0,
        compactQuery.length >= 4 && Math.abs(compactQuery.length - titleCompact.length) <= Math.max(4, Math.ceil(compactQuery.length * 0.4))
          ? fuzzyNormalizedSimilarity(compactQuery, titleCompact)
          : 0
      );
      if (fullSim >= 0.72) {
        score += 55 + fullSim * 32;
        matchType = "fuzzy";
        matchReason = "Close spelling match";
      } else {
        // Order-invariant bipartite Damerau-Levenshtein + consonant-skeleton matching
        // Handles "gril next dor" -> "The Girl Next Door", "DOOR NEXT GIRL", "SUNDARANIKI ANTE"
        const oiScore = orderInvariantFuzzyScore(normalizedQuery, mv.title);
        const oiOrigScore = mv.original_title ? orderInvariantFuzzyScore(normalizedQuery, mv.original_title) : 0;
        const bestOi = Math.max(oiScore, oiOrigScore);
        if (bestOi >= 0.68) {
          score += 58 + bestOi * 44;
          matchType = bestOi >= 0.94 ? "token" : "fuzzy";
          matchReason = bestOi >= 0.94 ? "Title match" : "Close spelling match";
        } else {
          const titleWords = entry ? entry.titleWords : titleNorm.split(/[\s-]+/).filter((w) => w.length >= 1);
          let bestWordSim = 0;
          let fuzzyWordHits = 0;
          for (const qt of meaningfulTokens) {
            if (qt.length < 2 && !/^\d$/.test(qt)) continue;
            let tokBest = 0;
            for (const tw of titleWords) {
              if (tw === qt || (qt.length >= 2 && tw.startsWith(qt))) {
                tokBest = Math.max(tokBest, 0.9);
              } else if (
                qt.length >= 3 &&
                tw.length >= 3 &&
                Math.abs(qt.length - tw.length) <= Math.max(2, Math.ceil(Math.max(qt.length, tw.length) * 0.35)) &&
                (qt[0] === tw[0] || qt[qt.length - 1] === tw[tw.length - 1] || tw.includes(qt.slice(0, 2)))
              ) {
                tokBest = Math.max(tokBest, fuzzyNormalizedSimilarity(qt, tw));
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
    }

    // 2. Director match (exact, substring, or fuzzy typo)
    if (directorNorm && score < 105) {
      if (directorNorm.includes(normalizedQuery) && normalizedQuery.length >= 3) {
        score += 62;
        if (!matchReason) {
          matchType = "attribute";
          matchReason = `Director · ${mv.director}`;
        }
      } else {
        const dirWords = entry ? entry.directorWords : directorNorm.split(" ").filter((w) => w.length >= 3);
        let dirHits = 0;
        for (const qt of meaningfulTokens) {
          if (qt.length < 3) continue;
          for (let dIdx = 0; dIdx < dirWords.length; dIdx++) {
            const dw = dirWords[dIdx];
            if (dw.length < 3) continue;
            if (
              dw.startsWith(qt) ||
              (Math.abs(qt.length - dw.length) <= Math.max(2, Math.ceil(Math.max(qt.length, dw.length) * 0.3)) &&
                (qt[0] === dw[0] || dw.includes(qt.slice(0, 2))) &&
                fuzzyNormalizedSimilarity(qt, dw) >= 0.8)
            ) {
              dirHits += 1;
              break;
            }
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

    // 3. Cast match (exact, substring, or fuzzy typo across FULL cast list)
    let matchedActor: string | null = null;
    if (score < 105) {
      for (let aIdx = 0; aIdx < castNorms.length; aIdx++) {
        const actor = castNorms[aIdx];
        if (actor.norm.includes(normalizedQuery) && normalizedQuery.length >= 3) {
          score += 58;
          matchedActor = actor.raw;
          break;
        }
        const actorWords = actor.words;
        for (const qt of meaningfulTokens) {
          if (qt.length < 3) continue;
          for (let wIdx = 0; wIdx < actorWords.length; wIdx++) {
            const aw = actorWords[wIdx];
            if (aw.length < 3) continue;
            if (
              aw.startsWith(qt) ||
              (Math.abs(qt.length - aw.length) <= Math.max(2, Math.ceil(Math.max(qt.length, aw.length) * 0.3)) &&
                (qt[0] === aw[0] || aw.includes(qt.slice(0, 2))) &&
                fuzzyNormalizedSimilarity(qt, aw) >= 0.82)
            ) {
              score += 26;
              matchedActor = actor.raw;
              break;
            }
          }
          if (matchedActor) break;
        }
        if (matchedActor) break;
      }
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

    if (parsedIntent.langs.length > 0) {
      const mvLang = (mv.lang_code || "").toLowerCase() as "te" | "hi" | "en" | "ml" | "ta";
      const mvDubLang = (mv.dub_lang || "").toLowerCase() as "te" | "hi" | "en" | "ml" | "ta" | "";
      const hasOrigLang = parsedIntent.langs.includes(mvLang);
      const hasDubLang = Boolean(mvDubLang && parsedIntent.langs.includes(mvDubLang as "te" | "hi" | "en" | "ml" | "ta"));
      if (hasOrigLang) {
        score += mvLang === "ml" || mvLang === "ta" ? 28 : 18;
        intentReasons.push(mv.language || mv.lang_code.toUpperCase());
      } else if (hasDubLang && mv.is_dub) {
        score += 18;
        intentReasons.push("Telugu Dub");
      }
    }

    if (parsedIntent.wantsDubbed && (mv.is_dub || mv.dub_lang === "te")) {
      score += 28;
      intentReasons.push("Dubbed in Telugu");
    }

    if (parsedIntent.ottKeys.length > 0) {
      const hasOtt = parsedIntent.ottKeys.some((k) => ott.indianKeys.includes(k));
      if (hasOtt) {
        score += 24;
        if (ott.primaryShortLabel) intentReasons.push(`On ${ott.primaryShortLabel}`);
      }
    }

    for (const g of parsedIntent.genres) {
      const gn = g.toLowerCase();
      const matched = genresLower.some((mg) => {
        if (mg.includes(gn)) return true;
        if (gn === "science fiction" || gn === "sci-fi" || gn === "scifi") {
          return mg === "sci-fi" || mg.includes("science fiction") || mg.includes("sci-fi");
        }
        return false;
      });
      if (matched) {
        score += 20;
        intentReasons.push(
          gn === "science fiction" ? "Sci-Fi" : g.charAt(0).toUpperCase() + g.slice(1)
        );
      }
    }

    for (const m of parsedIntent.moods) {
      if (moodsLower.some((mm) => mm.includes(m))) {
        score += 20;
        intentReasons.push(m.charAt(0).toUpperCase() + m.slice(1));
      }
    }

    // 5. Multi-token title/keyword/plot/synopsis coverage
    if (meaningfulTokens.length > 0) {
      let tokenHits = 0;
      let plotHits = 0;
      let kwExactHits = 0;
      const combinedTitle = origNorm ? `${titleNorm} ${origNorm}` : titleNorm;
      if (entry && entry.keywordSet.size > 0 && normalizedQuery.length >= 3 && entry.keywordSet.has(normalizedQuery)) {
        kwExactHits += 1;
      }
      for (const tok of meaningfulTokens) {
        if (combinedTitle.includes(tok)) {
          tokenHits += 1;
        } else if (entry && entry.keywordSet.size > 0 && tok.length >= 3 && entry.keywordSet.has(tok)) {
          kwExactHits += 1;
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
      if (kwExactHits > 0) {
        score += Math.min(36, kwExactHits * 20);
        if (!matchReason) {
          matchType = "plot";
          matchReason = "Matches theme keyword";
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

    // 5b. NLU people (actor/director) boost & runtime preference bonus
    if (nluPeopleNorms.length > 0) {
      for (const personNorm of nluPeopleNorms) {
        if (directorNorm && (directorNorm.includes(personNorm) || fuzzyStringSimilarity(personNorm, mv.director || "") >= 0.8)) {
          score += 56;
          if (!matchReason) {
            matchType = "attribute";
            matchReason = `Director · ${mv.director}`;
          }
          break;
        }
        const hitActor = castNorms.find(
          (a) => a.norm.includes(personNorm) || fuzzyStringSimilarity(personNorm, a.raw) >= 0.82
        );
        if (hitActor) {
          score += 52;
          if (!matchReason) {
            matchType = "attribute";
            matchReason = `Cast · ${hitActor.raw}`;
          }
          break;
        }
      }
    }

    // 5c. Plot trope scoring & plain-language fit attribution
    if (parsedIntent.plotTropes.length > 0) {
      const moviePlotBlob = `${mv.title || ""} ${mv.overview || ""} ${mv.why || ""} ${(mv.keywords || []).join(" ")} ${mv.genres.join(" ")} ${mv.moods.join(" ")}`;
      for (const tropeKey of parsedIntent.plotTropes) {
        const tropeDef = PLOT_TROPE_PATTERNS.find((p) => p.key === tropeKey);
        if (tropeDef && tropeDef.movieRe.test(moviePlotBlob)) {
          score += 24;
          const label = formatPlotTropeLabel(tropeKey);
          intentReasons.push(label);
          if (!matchReason) {
            matchType = "plot";
            matchReason = `Plot fit · ${label}`;
          }
        }
      }
    }

    if (
      activeMaxRuntime &&
      typeof mv.runtime === "number" &&
      mv.runtime > 0 &&
      mv.runtime <= activeMaxRuntime
    ) {
      score += 14;
      intentReasons.push(`${mv.runtime} min`);
    }

    // Require minimum relevance before admitting as a direct match
    // (When explicit NLU filters narrowed the catalog, admit well-matched filtered titles)
    const minDirectScore = hasStructuredNlu && parsedIntent.isLikeQuery ? 20 : hasStructuredNlu ? 14 : 18;
    if (score < minDirectScore) continue;
    // For "like <movie>" queries, push the reference movie itself to seed nearby discovery rather than crowding direct picks
    if (nlu?.intent === "similar_to" && explicitRefSeedIds.has(mv.id) && eligible.length > 3) {
      score -= 10;
    }

    // Gentle preference for active language tab (without hiding cross-language exact matches!)
    if (opts.activeLang && opts.activeLang !== "all" && mv.lang_code === opts.activeLang) {
      score += 6;
    }

    // Credibility, Indian OTT & subtle personal Taste DNA tie-breaking
    let tasteTie = 0;
    if (tasteModel && tasteModel.signalCount > 0) {
      for (const g of genresLower) tasteTie += (tasteModel.genreWeights[g] || 0) * 0.5;
      for (const m of moodsLower) tasteTie += (tasteModel.moodWeights[m] || 0) * 0.6;
      if (mv.director) tasteTie += (tasteModel.directorWeights[mv.director.toLowerCase()] || 0) * 0.8;
      tasteTie = Math.max(-2.5, Math.min(4.5, tasteTie));
    }
    score += qa.calibratedQuality * 8 + (ott.availableInIndia ? 4.5 : -3.5) + tasteTie;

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

  // Suggest "Did you mean" when top hit was a fuzzy typo correction or Indian typo alias rewrite
  const rawQueryNorm = normalizeSearchText(query);
  const topTitleNorm = directMatches[0] ? normalizeSearchText(directMatches[0].movie.title) : "";
  const didAliasCorrect =
    rawQueryNorm.length >= 4 &&
    !parsedIntent.isLikeQuery &&
    parsedIntent.plotExceptions.length === 0 &&
    parsedIntent.exclusions.length === 0 &&
    rawQueryNorm !== normalizedQuery &&
    !topTitleNorm.includes(rawQueryNorm) &&
    topTitleNorm.includes(normalizedQuery);
  const didYouMean =
    directMatches.length > 0 &&
    (directMatches[0].matchType === "fuzzy" || didAliasCorrect) &&
    topTitleNorm !== rawQueryNorm
      ? directMatches[0].movie.title
      : null;

  // --- Nearby Movie Detection ---
  // Use explicit NLU reference titles + up to top 3 direct matches as anchor seeds; if user typed a descriptive
  // query with no direct title seed, build a virtual seed from the parsed intent + query keywords!
  const seeds = [
    ...explicitRefSeeds.slice(0, 2),
    ...directMatches.slice(0, 3).map((d) => d.movie),
  ].filter((m, idx, arr) => arr.findIndex((x) => x.id === m.id) === idx);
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

  // Precompute seed entries for zero-allocation TF-IDF cosine & exact keyword overlap in Nearby
  const seedEntries = seeds
    .slice(0, 2)
    .map((s) => fastIdx.entryById.get(s.id))
    .filter((e): e is NonNullable<typeof e> => Boolean(e));
  const seedKeywordExact = new Set<string>();
  for (const se of seedEntries) {
    for (const kw of se.keywordSet) seedKeywordExact.add(kw);
  }

  for (const mv of eligible) {
    if (directIds.has(mv.id)) continue;
    const entry = fastIdx.entryById.get(mv.id);
    const mvYear = entry ? entry.yearNum : Number(mv.year);
    if (!mv.is_released || (mvYear > 0 && mvYear < effectiveMinYear)) continue;

    const ott =
      entry && activePlatform === "ALL" ? entry.ott : assessIndianOttAvailability(mv, activePlatform);
    const qa = entry ? entry.quality : assessMovieQualityAndOutliers(mv, stats);

    let prox = 0;
    let baseReason = "";
    let matchedSeedTitle: string | null = primarySeedTitle;

    // 1. Same director
    const mvDirNorm = entry ? entry.directorNorm : normalizeSearchText(mv.director || "");
    if (mvDirNorm && seedDirectors.has(mvDirNorm)) {
      prox += 3.4;
      matchedSeedTitle = seedDirectors.get(mvDirNorm) || primarySeedTitle;
      baseReason = `Same director (${mv.director})`;
    }

    // 2. Shared cast member (using pre-normalized castNorms from CatalogFastIndex)
    if (seedCast.size > 0) {
      if (entry) {
        for (let cIdx = 0; cIdx < entry.castNorms.length; cIdx++) {
          const hit = seedCast.get(entry.castNorms[cIdx].norm);
          if (hit) {
            prox += 2.8;
            matchedSeedTitle = hit.seedTitle;
            if (!baseReason) baseReason = `Starring ${hit.raw}`;
            break;
          }
        }
      } else {
        for (const actor of splitCastNames(mv.cast)) {
          const hit = seedCast.get(normalizeSearchText(actor));
          if (hit) {
            prox += 2.8;
            matchedSeedTitle = hit.seedTitle;
            if (!baseReason) baseReason = `Starring ${hit.raw}`;
            break;
          }
        }
      }
    }

    // 3. Shared genres & moods
    const mvGenresLower = entry ? entry.genresLower : mv.genres.map((g) => g.toLowerCase());
    const mvMoodsLower = entry ? entry.moodsLower : mv.moods.map((m) => m.toLowerCase());
    let sharedGenreCount = 0;
    let firstSharedGenre = "";
    for (let gi = 0; gi < mvGenresLower.length; gi++) {
      if (seedGenres.has(mvGenresLower[gi])) {
        sharedGenreCount += 1;
        if (!firstSharedGenre) firstSharedGenre = mv.genres[gi] || mvGenresLower[gi];
      }
    }
    let sharedMoodCount = 0;
    let firstSharedMood = "";
    for (let mi = 0; mi < mvMoodsLower.length; mi++) {
      if (seedMoods.has(mvMoodsLower[mi])) {
        sharedMoodCount += 1;
        if (!firstSharedMood) firstSharedMood = mv.moods[mi] || mvMoodsLower[mi];
      }
    }
    if (sharedGenreCount > 0) {
      prox += Math.min(2.8, sharedGenreCount * 1.35);
    }
    if (sharedMoodCount > 0) {
      prox += Math.min(3.0, sharedMoodCount * 1.55);
    }
    if (!baseReason && (sharedGenreCount > 0 || sharedMoodCount > 0)) {
      const tag = firstSharedGenre && firstSharedMood
        ? `${firstSharedGenre} & ${firstSharedMood}`
        : firstSharedGenre || firstSharedMood;
      if (tag) {
        baseReason = matchedSeedTitle
          ? `Similar ${tag} vibe to ${matchedSeedTitle}`
          : `Nearby ${tag} pick`;
      }
    }

    // 4. Same language
    if (mv.lang_code && seedLangs.has(mv.lang_code.toLowerCase())) {
      prox += 1.05;
    }

    // 5. Close release era (within ±3 years)
    if (Number.isFinite(mvYear) && seedYears.length > 0) {
      let minDiff = 999;
      for (let yi = 0; yi < seedYears.length; yi++) {
        const diff = Math.abs(seedYears[yi] - mvYear);
        if (diff < minDiff) minDiff = diff;
      }
      if (minDiff <= 2) {
        prox += 0.85;
      } else if (minDiff <= 5) {
        prox += 0.4;
      }
    }

    // 6. Shared Indian OTT platform
    if (seedOttKeys.size > 0) {
      for (let oi = 0; oi < ott.indianKeys.length; oi++) {
        if (seedOttKeys.has(ott.indianKeys[oi])) {
          prox += 0.65;
          break;
        }
      }
    }

    // 7. Zero-allocation flat TF-IDF plot cosine (top 2 seeds) + exact keywordSet overlap
    if (seedEntries.length > 0 && entry) {
      let bestPlotSim = 0;
      const candVec = entry.plotVector;
      if (candVec.size > 0) {
        for (let si = 0; si < seedEntries.length; si++) {
          const sKeys = seedEntries[si].plotTermKeys;
          const sWeights = seedEntries[si].plotTermWeights;
          let dot = 0;
          for (let ti = 0; ti < sKeys.length; ti++) {
            const cw = candVec.get(sKeys[ti]);
            if (cw !== undefined) dot += sWeights[ti] * cw;
          }
          if (dot > bestPlotSim) bestPlotSim = dot;
        }
      }
      if (bestPlotSim >= 0.08) {
        prox += Math.min(1.9, bestPlotSim * 5.0);
        if (!baseReason) baseReason = "Similar theme & story";
      }
      if (seedKeywordExact.size > 0 && entry.keywordSet.size > 0) {
        let sharedKws = 0;
        for (const kw of entry.keywordSet) {
          if (seedKeywordExact.has(kw)) {
            sharedKws += 1;
            if (sharedKws >= 3) break;
          }
        }
        if (sharedKws > 0) {
          prox += Math.min(1.6, sharedKws * 0.65);
          if (!baseReason) baseReason = "Shared themes & plot DNA";
        }
      }
    } else if (seedKeywords.size > 0) {
      const ovNorm = entry ? entry.overviewNorm : normalizeSearchText(`${mv.overview || ""} ${mv.why || ""}`);
      let kwHits = 0;
      for (const kw of seedKeywords) {
        if (ovNorm.includes(kw)) {
          kwHits += 1;
          if (kwHits >= 4) break;
        }
      }
      if (kwHits > 0) {
        prox += Math.min(1.8, kwHits * 0.45);
        if (!baseReason) baseReason = "Similar theme & story";
      }
    }

    // 8. Soft fuzzy title proximity (strictly gated to indexed candidates so Nearby stays <2ms!)
    if (normalizedQuery.length >= 3 && entry && candidateIdxSet && candidateIdxSet.has(entry.idx)) {
      if (Math.abs(normalizedQuery.length - entry.titleNorm.length) <= 6) {
        const titleSim = fuzzyNormalizedSimilarity(
          normalizedQuery,
          entry.titleNorm,
          phoneticQuery,
          entry.titlePhonetic
        );
        if (titleSim >= 0.48) {
          prox += titleSim * 3.0;
          if (!baseReason) baseReason = "Close title neighbor";
        }
      }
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

    const finalBaseReason = baseReason || (matchedSeedTitle ? `Nearby to ${matchedSeedTitle}` : "Nearby match");
    const nearbyReason = ott.availableInIndia
      ? `${ottSuffix} · ${finalBaseReason}`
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
    const d = fastIdx.entryById.get(cand.movie.id)?.directorNorm || normalizeSearchText(cand.movie.director || "");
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

/**
 * Generates an instant, strictly catalog-grounded 1–2 sentence NLG explanation
 * citing plot fit, respected plot exceptions, and verified Indian OTT availability
 * (used as instant/offline fallback when streaming Gemini NLG is unavailable).
 */
export function buildLocalGroundedNlgSummary(
  query: string,
  result: SmartSearchResult,
  nlu: NluConstraints | null
): string {
  const top = result.directMatches.slice(0, 2);
  if (top.length === 0) {
    return `No catalog movies matched "${query}" with all active filters—try removing one constraint chip or broadening the streaming platform.`;
  }

  const first = top[0];
  const second = top[1];
  const ottFirst = first.availableInIndia
    ? `streaming on ${first.primaryOtt}`
    : INDIAN_OTT_UNAVAILABLE_MSG;

  const exceptionNote =
    nlu && nlu.plotExceptions.length > 0
      ? ` while respecting ${nlu.plotExceptions.slice(0, 2).map(formatPlotExceptionLabel).join(" and ")}`
      : "";

  if (!second) {
    return `${first.movie.title} (${first.movie.year}) leads for "${query}" (${first.matchReason.toLowerCase()}${exceptionNote}) — ${ottFirst}.`;
  }

  const ottSecond = second.availableInIndia
    ? `on ${second.primaryOtt}`
    : INDIAN_OTT_UNAVAILABLE_MSG;

  return `${first.movie.title} (${first.movie.year}, ${ottFirst}) and ${second.movie.title} (${second.movie.year}, ${ottSecond}) stand out for "${query}"${exceptionNote}.`;
}

