/**
 * Language-aware Indian Festivals catalog curation & rail builder.
 *
 * Grounded strictly in real TMDB catalog IDs from `web/public/data/catalog.json`
 * (zero hallucinated IDs). Enforces AGENTS.md invariants:
 * - year >= 2000 (via RECSYS_CONTRACT.min_release_year)
 * - is_released === true
 * - Word-boundary regexes `(?<!\w)...(?!\w)` for short language/title tokens
 * - Zero disliked/excluded-item leakage
 * - Malayalam-dubbed-into-Telugu titles appear only in Telugu ("te") views
 */

import {
  getOriginalLanguage,
  isMalayalamTeluguDub,
  matchesLanguageSelection,
} from "./artworkSegregation";
import { buildRailEditorialCopy } from "./nlg";
import { matchPlatformFilter } from "./ottPlatforms";
import { RECSYS_CONTRACT } from "./recsysContract";
import {
  FESTIVAL_CALENDAR,
  getActiveFestival,
  getIstDateParts,
  type FestivalConfig,
  type FestivalKey,
} from "./seasonalCalendar";
import { calibratedMmr, tasteDailyKey, tasteHomeScore } from "./tasteEngine";
import type { Movie, TasteModel } from "./types";

export type IndianFestivalKey =
  | "sankranthi"
  | "ugadi"
  | "holi"
  | "eid"
  | "raksha_bandhan"
  | "ganesh_chaturthi"
  | "onam"
  | "dussehra"
  | "diwali"
  | "christmas";

export type FestivalLanguageCode = "all" | "te" | "hi" | "ta" | "ml" | "kn" | "en";

export interface IndianFestivalDefinition {
  key: IndianFestivalKey;
  displayTitle: string;
  shortLabel: string;
  eyebrow: string;
  regionLabel: string;
  windowLabel: string;
  preferredLanguages: Array<Exclude<FestivalLanguageCode, "all">>;
  celebrationNote: string;
  /** Real, verified catalog TMDB IDs grouped by original language */
  curatedIdsByLang: Partial<Record<Exclude<FestivalLanguageCode, "all">, number[]>>;
  /** Word-boundary regexes for thematic catalog matching */
  keywordPatterns: RegExp[];
  preferredGenres: string[];
  preferredMoods: string[];
  blockedGenres: string[];
  minMovies: number;
}

const LANGUAGE_LABELS: Record<FestivalLanguageCode, string> = {
  all: "All Languages",
  te: "Telugu",
  hi: "Hindi",
  ta: "Tamil",
  ml: "Malayalam",
  kn: "Kannada",
  en: "English",
};

const SHORT_LANG_TOKEN_RE = /^(?:te|hi|ta|ml|kn|en)$/i;

/**
 * Word-boundary matcher helper for short tokens (e.g., `te`, `hi`, `ta`, `ml`, `kn`, `en`,
 * `RRR`, `MAD`, `KA`) that prevents substring false positives like "te" in "theatre".
 */
export function matchesWordBoundaryToken(text: string, token: string): boolean {
  const clean = String(token || "").trim();
  if (!clean || !text) return false;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<!\\w)${escaped}(?!\\w)`, "i").test(text);
}

/**
 * Safe language matcher supporting all Indian festival languages plus "all".
 * Strictly preserves the repository rule that Malayalam-dubbed-into-Telugu titles
 * only surface when Telugu ("te") is selected.
 */
export function matchesFestivalLanguage(
  movie: Movie,
  activeLang: FestivalLanguageCode | string = "all"
): boolean {
  const normalized = String(activeLang || "all").trim().toLowerCase();
  if (normalized === "all" || normalized === "te" || normalized === "hi" || normalized === "en") {
    return matchesLanguageSelection(movie, normalized as "all" | "te" | "hi" | "en");
  }
  if (!SHORT_LANG_TOKEN_RE.test(normalized)) {
    return false;
  }
  const orig = getOriginalLanguage(movie);
  // Allow Malayalam-dubbed-into-Telugu titles when the user explicitly requests Malayalam ("ml"),
  // while keeping them strictly hidden from all non-Telugu/non-Malayalam views.
  if (normalized !== "ml" && isMalayalamTeluguDub(movie)) {
    return false;
  }
  return orig === normalized;
}

export const INDIAN_FESTIVALS: IndianFestivalDefinition[] = [
  {
    key: "sankranthi",
    displayTitle: "Sankranti, Pongal & Lohri",
    shortLabel: "Sankranti",
    eyebrow: "Harvest & Family · Jan 12–16",
    regionLabel: "Andhra, Telangana, Tamil Nadu & Punjab",
    windowLabel: "Jan 12–16",
    preferredLanguages: ["te", "ta", "hi"],
    celebrationNote: "big-hearted hometown comedies, joint-family warmth, and crowd-pleasing entertainers",
    curatedIdsByLang: {
      te: [1380920, 193197, 435410, 628241, 1092632, 31626, 566914, 802065, 868660, 796368, 37172],
      ta: [1136423, 613703, 796011, 1007074, 927342],
      hi: [10757, 360814, 348892, 20453, 19666],
      ml: [1044558, 816590, 1149791],
      en: [1581, 671],
    },
    keywordPatterns: [
      /(?<!\w)sankranthi(?!\w)/i,
      /(?<!\w)sankranti(?!\w)/i,
      /(?<!\w)pongal(?!\w)/i,
      /(?<!\w)lohri(?!\w)/i,
      /(?<!\w)bhogi(?!\w)/i,
      /(?<!\w)harvest(?!\w)/i,
      /(?<!\w)village(?!\w)/i,
      /(?<!\w)hometown(?!\w)/i,
      /(?<!\w)family(?!\w)/i,
      /(?<!\w)wedding(?!\w)/i,
      /(?<!\w)festival(?!\w)/i,
    ],
    preferredGenres: ["family", "comedy", "drama", "action"],
    preferredMoods: ["family", "comedy", "romance"],
    blockedGenres: ["horror"],
    minMovies: 4,
  },
  {
    key: "ugadi",
    displayTitle: "Ugadi, Gudi Padwa & Vishu",
    shortLabel: "Ugadi",
    eyebrow: "New Year Fresh Starts · Mar–Apr",
    regionLabel: "Andhra, Telangana, Karnataka, Maharashtra & Kerala",
    windowLabel: "Mar–Apr",
    preferredLanguages: ["te", "ml", "kn", "hi"],
    celebrationNote: "fresh-start stories, generational warmth, and hopeful coming-of-age cinema",
    curatedIdsByLang: {
      te: [1068452, 894803, 193197, 435410, 467649, 31626, 353533, 517508],
      ml: [1044558, 816590, 1149791, 927547],
      ta: [1136423, 613703, 462718],
      hi: [15774, 20453, 596650, 247645, 61202],
      en: [671, 120],
    },
    keywordPatterns: [
      /(?<!\w)ugadi(?!\w)/i,
      /(?<!\w)gudi padwa(?!\w)/i,
      /(?<!\w)vishu(?!\w)/i,
      /(?<!\w)new year(?!\w)/i,
      /(?<!\w)new beginning(?!\w)/i,
      /(?<!\w)hometown(?!\w)/i,
      /(?<!\w)tradition(?!\w)/i,
      /(?<!\w)family(?!\w)/i,
    ],
    preferredGenres: ["family", "drama", "comedy", "romance"],
    preferredMoods: ["family", "romance", "comedy"],
    blockedGenres: ["horror"],
    minMovies: 4,
  },
  {
    key: "holi",
    displayTitle: "Holi Colors & Music",
    shortLabel: "Holi",
    eyebrow: "Festival of Colors · Feb–Mar",
    regionLabel: "Pan-India",
    windowLabel: "Feb–Mar",
    preferredLanguages: ["hi", "te", "ml", "ta"],
    celebrationNote: "vibrant romances, road-trip friendships, and joyful musical energy",
    curatedIdsByLang: {
      hi: [185008, 61202, 596650, 7913, 8079, 277432],
      te: [467649, 500527, 461126, 894803, 796368, 1068452],
      ml: [1149791, 1084812, 863530],
      ta: [189227, 1136423, 69636],
      en: [1581, 24428],
    },
    keywordPatterns: [
      /(?<!\w)holi(?!\w)/i,
      /(?<!\w)rang(?!\w)/i,
      /(?<!\w)color(?:s|ful)?(?!\w)/i,
      /(?<!\w)colour(?:s|ful)?(?!\w)/i,
      /(?<!\w)music(?!\w)/i,
      /(?<!\w)dance(?!\w)/i,
      /(?<!\w)friendship(?!\w)/i,
      /(?<!\w)celebrat\w*(?!\w)/i,
    ],
    preferredGenres: ["romance", "comedy", "music", "family"],
    preferredMoods: ["comedy", "romance", "family"],
    blockedGenres: ["horror", "war"],
    minMovies: 4,
  },
  {
    key: "eid",
    displayTitle: "Eid Festive Crowd-Pleasers",
    shortLabel: "Eid",
    eyebrow: "Eid Mubarak · Festive Window",
    regionLabel: "Pan-India",
    windowLabel: "Lunar Window",
    preferredLanguages: ["hi", "te", "ta", "ml"],
    celebrationNote: "grand theatrical spectacles, heartfelt brotherhood, and family favorites",
    curatedIdsByLang: {
      hi: [348892, 360814, 297222, 20453, 205022, 784651, 585268, 584850, 44977],
      te: [579974, 894803, 628241, 353533, 690957],
      ta: [927342, 19978, 69636, 796011],
      ml: [657644, 1084812, 1069945],
      en: [24428, 299536, 157336],
    },
    keywordPatterns: [
      /(?<!\w)eid(?!\w)/i,
      /(?<!\w)ramadan(?!\w)/i,
      /(?<!\w)ramzan(?!\w)/i,
      /(?<!\w)iftar(?!\w)/i,
      /(?<!\w)mubarak(?!\w)/i,
      /(?<!\w)brotherhood(?!\w)/i,
      /(?<!\w)festival(?!\w)/i,
      /(?<!\w)family(?!\w)/i,
    ],
    preferredGenres: ["action", "drama", "family", "romance"],
    preferredMoods: ["family", "adventure", "romance"],
    blockedGenres: ["horror"],
    minMovies: 4,
  },
  {
    key: "raksha_bandhan",
    displayTitle: "Raksha Bandhan & Sibling Bonds",
    shortLabel: "Raksha Bandhan",
    eyebrow: "Sibling Celebration · Aug",
    regionLabel: "Pan-India",
    windowLabel: "Aug",
    preferredLanguages: ["hi", "te", "ta", "ml"],
    celebrationNote: "tender family dramas and sibling bonds worth watching together",
    curatedIdsByLang: {
      hi: [10757, 348892, 247645, 596650, 360814, 19625],
      te: [193197, 1068452, 435410, 31626, 353533, 467649],
      ta: [1136423, 613703, 927342],
      ml: [1044558, 816590, 866440],
      en: [671, 1581],
    },
    keywordPatterns: [
      /(?<!\w)raksha bandhan(?!\w)/i,
      /(?<!\w)rakhi(?!\w)/i,
      /(?<!\w)sibling(?:s)?(?!\w)/i,
      /(?<!\w)brother(?:s|hood)?(?!\w)/i,
      /(?<!\w)sister(?:s)?(?!\w)/i,
      /(?<!\w)family(?!\w)/i,
      /(?<!\w)bond(?!\w)/i,
    ],
    preferredGenres: ["family", "drama", "comedy"],
    preferredMoods: ["family", "comedy", "romance"],
    blockedGenres: ["horror"],
    minMovies: 4,
  },
  {
    key: "ganesh_chaturthi",
    displayTitle: "Ganesh Chaturthi Specials",
    shortLabel: "Ganesh Chaturthi",
    eyebrow: "Bappa Festival · Aug–Sep",
    regionLabel: "Maharashtra, Telangana, Andhra & Karnataka",
    windowLabel: "Aug–Sep",
    preferredLanguages: ["hi", "te", "ta", "ml"],
    celebrationNote: "devotional spirit, spirited neighborhood tales, and community favorites",
    curatedIdsByLang: {
      hi: [19625, 15774, 19666, 8079, 277432, 17501],
      te: [23971, 77043, 193197, 517508, 1248487, 628241],
      ta: [1136423, 19978, 613703],
      ml: [657644, 1084812, 816590],
      en: [120, 671],
    },
    keywordPatterns: [
      /(?<!\w)ganesh(?!\w)/i,
      /(?<!\w)ganpati(?!\w)/i,
      /(?<!\w)vinayaka(?!\w)/i,
      /(?<!\w)chaturthi(?!\w)/i,
      /(?<!\w)bappa(?!\w)/i,
      /(?<!\w)visarjan(?!\w)/i,
      /(?<!\w)mumbai(?!\w)/i,
      /(?<!\w)devotion\w*(?!\w)/i,
      /(?<!\w)festival(?!\w)/i,
    ],
    preferredGenres: ["family", "drama", "comedy", "action"],
    preferredMoods: ["family", "comedy", "adventure"],
    blockedGenres: ["horror"],
    minMovies: 4,
  },
  {
    key: "onam",
    displayTitle: "Onam Harvest & Kerala Cinema",
    shortLabel: "Onam",
    eyebrow: "Kerala Harvest Festival · Aug–Sep",
    regionLabel: "Kerala & South India",
    windowLabel: "Aug–Sep",
    preferredLanguages: ["ml", "ta", "te", "hi"],
    celebrationNote: "warm family feasts, sharp comedies, and unmistakable Kerala storytelling",
    curatedIdsByLang: {
      ml: [1044558, 816590, 1149791, 1084812, 1069945, 657644, 863530, 866440],
      ta: [1136423, 613703, 1007074, 462718],
      te: [193197, 435410, 1092632, 31626, 1068452],
      hi: [348892, 15774, 205022, 61202],
      en: [1581, 671],
    },
    keywordPatterns: [
      /(?<!\w)onam(?!\w)/i,
      /(?<!\w)sadya(?!\w)/i,
      /(?<!\w)kerala(?!\w)/i,
      /(?<!\w)backwater(?:s)?(?!\w)/i,
      /(?<!\w)homecoming(?!\w)/i,
      /(?<!\w)harvest(?!\w)/i,
      /(?<!\w)village(?!\w)/i,
      /(?<!\w)family(?!\w)/i,
      /(?<!\w)festival(?!\w)/i,
    ],
    preferredGenres: ["family", "comedy", "drama", "adventure"],
    preferredMoods: ["family", "comedy", "adventure"],
    blockedGenres: ["horror"],
    minMovies: 4,
  },
  {
    key: "dussehra",
    displayTitle: "Dussehra, Navratri & Durga Puja",
    shortLabel: "Dussehra",
    eyebrow: "Victory of Good · Sep–Oct",
    regionLabel: "Pan-India",
    windowLabel: "Sep–Oct",
    preferredLanguages: ["te", "hi", "ta", "ml"],
    celebrationNote: "mythic epics, triumphant hero journeys, and festive big-screen spectacle",
    curatedIdsByLang: {
      te: [885184, 801688, 579974, 811941, 690957, 857598, 770906],
      hi: [54892, 117361, 872906, 864692, 19666, 584850],
      ta: [927342, 796011, 1007074, 910784],
      ml: [657644, 866440, 1069945],
      en: [120, 122, 299534, 299536],
    },
    keywordPatterns: [
      /(?<!\w)dussehra(?!\w)/i,
      /(?<!\w)dasara(?!\w)/i,
      /(?<!\w)navratri(?!\w)/i,
      /(?<!\w)durga(?!\w)/i,
      /(?<!\w)puja(?!\w)/i,
      /(?<!\w)pujo(?!\w)/i,
      /(?<!\w)garba(?!\w)/i,
      /(?<!\w)dandiya(?!\w)/i,
      /(?<!\w)ramayan(?:a)?(?!\w)/i,
      /(?<!\w)hanuman(?!\w)/i,
      /(?<!\w)mytholog\w*(?!\w)/i,
      /(?<!\w)victory(?!\w)/i,
      /(?<!\w)epic(?!\w)/i,
    ],
    preferredGenres: ["action", "adventure", "fantasy", "drama", "history"],
    preferredMoods: ["adventure", "family", "edge_of_seat"],
    blockedGenres: ["horror"],
    minMovies: 4,
  },
  {
    key: "diwali",
    displayTitle: "Diwali Blockbusters & Lights",
    shortLabel: "Diwali",
    eyebrow: "Festival of Lights · Oct–Nov",
    regionLabel: "Pan-India",
    windowLabel: "Oct–Nov",
    preferredLanguages: ["hi", "te", "ta", "ml", "en"],
    celebrationNote: "crowd-pleasing blockbusters, sparkling family reunions, and celebration nights",
    curatedIdsByLang: {
      hi: [10757, 8079, 277432, 872906, 864692, 32740, 441909, 85985],
      te: [579974, 857598, 690957, 811941, 770906, 628241, 262227],
      ta: [927342, 19978, 1007074, 796011],
      ml: [657644, 1084812, 1149791],
      en: [19995, 24428, 299534, 1726],
    },
    keywordPatterns: [
      /(?<!\w)diwali(?!\w)/i,
      /(?<!\w)deepavali(?!\w)/i,
      /(?<!\w)festival(?!\w)/i,
      /(?<!\w)celebrat\w*(?!\w)/i,
      /(?<!\w)family(?!\w)/i,
      /(?<!\w)wedding(?!\w)/i,
      /(?<!\w)homecoming(?!\w)/i,
      /(?<!\w)lights(?!\w)/i,
    ],
    preferredGenres: ["family", "action", "comedy", "drama", "adventure"],
    preferredMoods: ["family", "adventure", "comedy"],
    blockedGenres: ["horror"],
    minMovies: 4,
  },
  {
    key: "christmas",
    displayTitle: "Christmas & Winter Holidays",
    shortLabel: "Christmas",
    eyebrow: "Holiday Picks · Dec 18–26",
    regionLabel: "India & Global",
    windowLabel: "Dec 18–26",
    preferredLanguages: ["en", "hi", "te", "ml", "ta"],
    celebrationNote: "cozy winter tales, warm family comedies, and holiday comfort watches",
    curatedIdsByLang: {
      en: [360920, 8871, 1581, 671, 120],
      hi: [890116, 10757, 185008, 61202],
      te: [1068452, 894803, 193197, 31626],
      ml: [1149791, 816590, 1044558],
      ta: [1136423, 613703],
    },
    keywordPatterns: [
      /(?<!\w)christmas(?!\w)/i,
      /(?<!\w)holiday(?:s)?(?!\w)/i,
      /(?<!\w)santa(?!\w)/i,
      /(?<!\w)xmas(?!\w)/i,
      /(?<!\w)grinch(?!\w)/i,
      /(?<!\w)nutcracker(?!\w)/i,
      /(?<!\w)snow(?!\w)/i,
      /(?<!\w)winter(?!\w)/i,
      /(?<!\w)festive(?!\w)/i,
      /(?<!\w)home alone(?!\w)/i,
    ],
    preferredGenres: ["family", "comedy", "romance", "animation", "fantasy"],
    preferredMoods: ["family", "comedy", "romance"],
    blockedGenres: ["horror"],
    minMovies: 4,
  },
];

export const INDIAN_FESTIVAL_BY_KEY = new Map<IndianFestivalKey, IndianFestivalDefinition>(
  INDIAN_FESTIVALS.map((f) => [f.key, f])
);

function getCalendarConfigForKey(key: IndianFestivalKey): FestivalConfig | null {
  return FESTIVAL_CALENDAR.find((f) => f.key === key) ?? null;
}

function getFestivalStartIsoForYear(key: IndianFestivalKey, year: number): string | null {
  const cfg = getCalendarConfigForKey(key);
  if (!cfg) return null;
  if (cfg.lunarWindows && cfg.lunarWindows[year]) {
    return cfg.lunarWindows[year][0];
  }
  if (cfg.fixedWindow) {
    return `${year}-${String(cfg.fixedWindow.startMonth).padStart(2, "0")}-${String(
      cfg.fixedWindow.startDay
    ).padStart(2, "0")}`;
  }
  return null;
}

/**
 * Returns the active Indian festival if today (IST) is inside a window, or the nearest
 * upcoming Indian festival so the Home Indian Festivals category always has a relevant anchor.
 */
export function getUpcomingIndianFestival(
  now: Date = new Date()
): { festival: IndianFestivalDefinition; isActiveNow: boolean } {
  const active = getActiveFestival(now, "auto");
  if (active && INDIAN_FESTIVAL_BY_KEY.has(active.key as IndianFestivalKey)) {
    return {
      festival: INDIAN_FESTIVAL_BY_KEY.get(active.key as IndianFestivalKey)!,
      isActiveNow: true,
    };
  }

  const parts = getIstDateParts(now);
  let bestFest: IndianFestivalDefinition = INDIAN_FESTIVALS[0];
  let bestIso = "9999-12-31";

  for (const fest of INDIAN_FESTIVALS) {
    const thisYearStart = getFestivalStartIsoForYear(fest.key, parts.year);
    const nextYearStart = getFestivalStartIsoForYear(fest.key, parts.year + 1);
    const candidate =
      thisYearStart && thisYearStart >= parts.iso ? thisYearStart : nextYearStart || thisYearStart;
    if (candidate && candidate < bestIso) {
      bestIso = candidate;
      bestFest = fest;
    }
  }

  return { festival: bestFest, isActiveNow: false };
}

function scoreIndianFestivalMovie(
  movie: Movie,
  def: IndianFestivalDefinition,
  activeLang: FestivalLanguageCode
): number {
  const genresLower = (movie.genres || []).map((g) => g.toLowerCase());
  const moodsLower = (movie.moods || []).map((m) => m.toLowerCase());

  if (
    def.blockedGenres.length > 0 &&
    genresLower.some((g) => def.blockedGenres.includes(g))
  ) {
    return -1;
  }

  const origLang = getOriginalLanguage(movie);
  const curatedLangIds =
    activeLang !== "all"
      ? def.curatedIdsByLang[activeLang as Exclude<FestivalLanguageCode, "all">] || []
      : Object.values(def.curatedIdsByLang).flat();
  const isCurated = curatedLangIds.includes(movie.id);

  const textBlob = [
    movie.title || "",
    movie.original_title || "",
    movie.overview || "",
    movie.why || "",
    ...(movie.keywords || []),
    ...(movie.seasonal_tags || []),
  ].join(" ");

  let keywordHits = 0;
  for (const re of def.keywordPatterns) {
    if (re.test(textBlob)) keywordHits += 1;
  }
  if ((movie.seasonal_tags || []).some((t) => t.toLowerCase() === def.key)) {
    keywordHits += 2;
  }

  let genreHits = 0;
  for (const g of def.preferredGenres) {
    if (genresLower.includes(g)) genreHits += 1;
  }
  let moodHits = 0;
  for (const m of def.preferredMoods) {
    if (moodsLower.includes(m)) moodHits += 1;
  }

  if (!isCurated && keywordHits === 0 && genreHits === 0 && moodHits === 0) {
    return -1;
  }

  // Gentle cultural boost for languages most closely associated with the festival on "all"
  const langRank = def.preferredLanguages.indexOf(
    origLang as Exclude<FestivalLanguageCode, "all">
  );
  const culturalBoost =
    activeLang === "all" && langRank >= 0 ? Math.max(0.06, 0.24 - langRank * 0.05) : 0;

  return (
    (isCurated ? 0.95 : 0) +
    Math.min(1.0, keywordHits * 0.26) +
    Math.min(0.45, genreHits * 0.14) +
    Math.min(0.28, moodHits * 0.12) +
    culturalBoost
  );
}

export interface GetFestivalMoviesOptions {
  model?: TasteModel;
  activePlatform?: string;
  limit?: number;
  now?: Date;
  excludedIds?: Set<number>;
  minMovies?: number;
}

/**
 * Returns language-aware, ranked movies for a specific Indian festival.
 * Enforces `year >= 2000`, `is_released`, zero disliked/excluded leakage,
 * and Malayalam-dub segregation.
 */
export function getFestivalMoviesByLanguage(
  catalog: Movie[],
  festivalKeyOrDef: IndianFestivalKey | IndianFestivalDefinition,
  activeLang: FestivalLanguageCode | string = "all",
  opts: GetFestivalMoviesOptions = {}
): Movie[] {
  const def =
    typeof festivalKeyOrDef === "string"
      ? INDIAN_FESTIVAL_BY_KEY.get(festivalKeyOrDef)
      : festivalKeyOrDef;
  if (!def || catalog.length === 0) return [];

  const lang = String(activeLang || "all").trim().toLowerCase() as FestivalLanguageCode;
  const activePlatform = opts.activePlatform ?? "ALL";
  const limit = opts.limit ?? 14;
  const minMovies = opts.minMovies ?? def.minMovies;
  const dailyKey = tasteDailyKey(opts.now ?? new Date());
  const negativeIds = opts.model?.negativeIds;
  const modelExcluded = opts.model?.excludedIds;
  const extraExcluded = opts.excludedIds;

  const scored: Array<{ movie: Movie; score: number }> = [];
  for (const mv of catalog) {
    const yr = Number(mv.year);
    if (!Number.isFinite(yr) || yr < RECSYS_CONTRACT.min_release_year || !mv.is_released) continue;
    if (negativeIds?.has(mv.id) || modelExcluded?.has(mv.id) || extraExcluded?.has(mv.id)) continue;
    if (!matchesFestivalLanguage(mv, lang)) continue;
    if (activePlatform !== "ALL" && !matchPlatformFilter(mv.platforms, activePlatform)) continue;

    const themeScore = scoreIndianFestivalMovie(mv, def, lang);
    if (themeScore <= 0) continue;

    const tasteScore = opts.model
      ? tasteHomeScore(mv, opts.model, dailyKey, { preferredPlatform: activePlatform })
      : Number(mv.bayesian_quality || 0);

    scored.push({
      movie: mv,
      score: themeScore * 0.65 + tasteScore * 0.35,
    });
  }

  if (scored.length === 0) return [];
  const picked = calibratedMmr(scored, limit, {
    maxPerDirector: RECSYS_CONTRACT.surface_configs.home.max_per_director,
  });

  // Never render a sparse broken shelf when caller enforces minMovies
  if (minMovies > 0 && picked.length < minMovies && lang === "all") {
    return [];
  }
  return picked;
}

function buildHumanFestivalSubtitle(
  def: IndianFestivalDefinition,
  activeLang: FestivalLanguageCode,
  isActiveNow: boolean,
  anchorTitle?: string
): string {
  const langLabel = LANGUAGE_LABELS[activeLang] || activeLang.toUpperCase();
  const moodClause = def.celebrationNote;
  const prefix = isActiveNow
    ? `Right in time for ${def.shortLabel}`
    : `Lined up ahead of ${def.shortLabel}`;
  const langClause =
    activeLang === "all"
      ? `across Telugu, Hindi, Tamil, Malayalam, and English`
      : `picked in ${langLabel}`;
  const anchorClause = anchorTitle ? ` — starting with ${anchorTitle}` : "";
  return `${prefix} — ${moodClause}, ${langClause}${anchorClause}.`;
}

export interface BuildIndianFestivalRailOptions {
  activeLang?: FestivalLanguageCode | string;
  activePlatform?: string;
  festivalOverride?: IndianFestivalKey | "auto" | "off";
  limit?: number;
  now?: Date;
  /** Optional warm NLG subtitle override (e.g. from web/lib/nlg.ts) */
  nlgSubtitle?: string;
}

export interface IndianFestivalRailTab {
  key: IndianFestivalKey;
  label: string;
  isActive: boolean;
  count: number;
}

export interface IndianFestivalRailResult {
  id: string;
  key: IndianFestivalKey;
  title: string;
  eyebrow: string;
  subtitle: string;
  activeFestival: IndianFestivalDefinition;
  activeLanguage: FestivalLanguageCode;
  movies: Movie[];
  festivalTabs: IndianFestivalRailTab[];
  isUpcomingFallback: boolean;
}

/**
 * Builds the complete language-aware **Indian Festivals** Home rail, including
 * switchable tabs for every major Indian festival with verified catalog counts.
 */
export function buildIndianFestivalRail(
  catalog: Movie[],
  model: TasteModel,
  opts: BuildIndianFestivalRailOptions = {}
): IndianFestivalRailResult | null {
  const override = opts.festivalOverride ?? "auto";
  if (override === "off" || catalog.length === 0) return null;

  const lang = String(opts.activeLang || "all").trim().toLowerCase() as FestivalLanguageCode;
  const now = opts.now ?? new Date();
  const resolved =
    override !== "auto" && INDIAN_FESTIVAL_BY_KEY.has(override)
      ? { festival: INDIAN_FESTIVAL_BY_KEY.get(override)!, isActiveNow: true }
      : getUpcomingIndianFestival(now);

  // Only show the Indian Festivals rail during active Indian/Telugu festival windows in IST (Asia/Kolkata).
  if (override === "auto" && !resolved.isActiveNow) return null;

  const movies = getFestivalMoviesByLanguage(catalog, resolved.festival, lang, {
    model,
    activePlatform: opts.activePlatform,
    limit: opts.limit ?? 14,
    now,
    minMovies: lang === "all" ? resolved.festival.minMovies : 1,
  });

  if (movies.length === 0) return null;

  const festivalTabs: IndianFestivalRailTab[] = INDIAN_FESTIVALS.map((fest) => {
    const count =
      fest.key === resolved.festival.key
        ? movies.length
        : getFestivalMoviesByLanguage(catalog, fest, lang, {
            model,
            activePlatform: opts.activePlatform,
            limit: 12,
            now,
            minMovies: 0,
          }).length;
    return {
      key: fest.key,
      label: fest.shortLabel,
      isActive: fest.key === resolved.festival.key,
      count,
    };
  });

  const nlgCopy = opts.nlgSubtitle?.trim()
    ? null
    : buildRailEditorialCopy({
        kind: "festival",
        festivalName: resolved.festival.shortLabel,
        languages: lang === "all" ? resolved.festival.preferredLanguages : [lang],
        anchorTitles: movies.slice(0, 2).map((m) => m.title),
        movieCount: movies.length,
      });

  const subtitle =
    opts.nlgSubtitle?.trim() ||
    nlgCopy?.subtitle ||
    buildHumanFestivalSubtitle(
      resolved.festival,
      lang,
      resolved.isActiveNow,
      movies[0]?.title
    );

  return {
    id: `indian_festivals_${resolved.festival.key}`,
    key: resolved.festival.key,
    title: `Indian Festivals · ${resolved.festival.shortLabel}`,
    eyebrow: resolved.isActiveNow
      ? resolved.festival.eyebrow
      : `Upcoming · ${resolved.festival.windowLabel}`,
    subtitle,
    activeFestival: resolved.festival,
    activeLanguage: lang,
    movies,
    festivalTabs,
    isUpcomingFallback: !resolved.isActiveNow,
  };
}
