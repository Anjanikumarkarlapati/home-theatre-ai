/**
 * Config-driven Global & Indian Festival / Seasonal Calendar (Asia/Kolkata).
 *
 * - Anchors all date windows strictly to IST (Asia/Kolkata, UTC+05:30).
 * - Supports fixed-date windows (Christmas, Halloween, Sankranthi/Pongal, Summer, Monsoon)
 *   plus per-year lunar lookup tables (2025-2030) for Diwali, Holi, Ugadi, and Eid.
 * - Uses word-boundary regexes (\b...\b) and genre guards so horror/unrelated films never
 *   leak into celebratory/holiday rows, and never returns an empty row.
 */

import {
  getOriginalLanguage,
  isMalayalamTeluguDub,
  matchesLanguageSelection,
} from "./artworkSegregation";
import { matchPlatformFilter } from "./ottPlatforms";
import { RECSYS_CONTRACT } from "./recsysContract";
import { calibratedMmr, tasteDailyKey, tasteHomeScore } from "./tasteEngine";
import type { Movie, TasteModel } from "./types";

export type FestivalKey =
  | "christmas"
  | "sankranthi"
  | "holi"
  | "ugadi"
  | "eid"
  | "raksha_bandhan"
  | "ganesh_chaturthi"
  | "onam"
  | "dussehra"
  | "diwali"
  | "halloween"
  | "summer"
  | "monsoon";

export type SeasonalOverride = "auto" | "off" | FestivalKey;

export function isFestivalEligibleLanguage(activeLang: string): boolean {
  const norm = String(activeLang || "").trim().toLowerCase();
  return norm === "te" || norm === "hi";
}

export interface IstDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  iso: string; // YYYY-MM-DD
}

export interface DateRangeWindow {
  startMonth: number;
  startDay: number;
  endMonth: number;
  endDay: number;
}

export interface FestivalConfig {
  key: FestivalKey;
  label: string;
  eyebrow: string;
  subtitle: string;
  region: "global" | "india";
  priority: number; // Higher wins when a festival overlaps a broad season (e.g., Diwali > Monsoon)
  minMovies: number;
  fixedWindow?: DateRangeWindow;
  /** Variable lunar date windows per year in IST: [YYYY-MM-DD start, YYYY-MM-DD end] */
  lunarWindows?: Record<number, [string, string]>;
  /** Word-boundary regexes matched against title + overview + keywords */
  keywordPatterns: RegExp[];
  /** Preferred genres (lowercase) */
  preferredGenres: string[];
  /** Preferred moods (lowercase) */
  preferredMoods: string[];
  /** Hard-excluded genres (lowercase) unless explicitly keyword-matched */
  blockedGenres?: string[];
  /** Require at least a keyword match or strong genre match */
  requireStrongTheme?: boolean;
}

export const FESTIVAL_CALENDAR: FestivalConfig[] = [
  {
    key: "christmas",
    label: "Christmas & Holiday Movies",
    eyebrow: "Holiday Picks · Dec 18–26",
    subtitle: "Festive holiday favorites, cozy winter tales, and warm family cinema",
    region: "global",
    priority: 100,
    minMovies: 4,
    fixedWindow: { startMonth: 12, startDay: 18, endMonth: 12, endDay: 26 },
    keywordPatterns: [
      /\bchristmas\b/i,
      /\bholiday\b/i,
      /\bsanta\b/i,
      /\bxmas\b/i,
      /\bwizmas\b/i,
      /\bgrinch\b/i,
      /\bholidaze\b/i,
      /\bnutcracker\b/i,
      /\bsnow\b/i,
      /\bwinter\b/i,
      /\bfestive\b/i,
      /\bhome alone\b/i,
    ],
    preferredGenres: ["family", "comedy", "romance", "animation", "fantasy"],
    preferredMoods: ["family", "feel-good", "light", "warm", "comedy", "romance"],
    blockedGenres: ["horror"],
  },
  {
    key: "sankranthi",
    label: "Sankranthi & Pongal Family Entertainers",
    eyebrow: "Festive Special · Jan 12–16",
    subtitle: "Big-hearted Telugu & South Indian family celebrations for the Sankranthi holidays",
    region: "india",
    priority: 100,
    minMovies: 4,
    fixedWindow: { startMonth: 1, startDay: 12, endMonth: 1, endDay: 16 },
    keywordPatterns: [
      /\bsankranthi\b/i,
      /\bpongal\b/i,
      /\bvillage\b/i,
      /\bfamily\b/i,
      /\bcelebrat/i,
      /\bfestival\b/i,
      /\bwedding\b/i,
      /\bhometown\b/i,
    ],
    preferredGenres: ["family", "comedy", "drama", "action"],
    preferredMoods: ["family", "feel-good", "comedy", "epic"],
    blockedGenres: ["horror"],
  },
  {
    key: "diwali",
    label: "Diwali Blockbusters & Family Picks",
    eyebrow: "Festival of Lights · Diwali Window",
    subtitle: "Crowd-pleasing blockbusters, heartwarming family dramas, and festive classics",
    region: "india",
    priority: 100,
    minMovies: 4,
    lunarWindows: {
      2025: ["2025-10-18", "2025-10-23"],
      2026: ["2026-11-06", "2026-11-11"],
      2027: ["2027-10-27", "2027-11-01"],
      2028: ["2028-10-15", "2028-10-20"],
      2029: ["2029-11-03", "2029-11-08"],
      2030: ["2030-10-24", "2030-10-29"],
    },
    keywordPatterns: [
      /\bdiwali\b/i,
      /\bdeepavali\b/i,
      /\bfestival\b/i,
      /\bcelebrat/i,
      /\bfamily\b/i,
      /\bwedding\b/i,
      /\bhomecoming\b/i,
    ],
    preferredGenres: ["family", "action", "comedy", "drama", "adventure"],
    preferredMoods: ["family", "epic", "feel-good", "comedy"],
    blockedGenres: ["horror"],
  },
  {
    key: "halloween",
    label: "Halloween Thrills & Chills",
    eyebrow: "Spooky Season · Oct 24–31",
    subtitle: "Supernatural horror, eerie mysteries, and dark edge-of-seat thrillers",
    region: "global",
    priority: 95,
    minMovies: 4,
    fixedWindow: { startMonth: 10, startDay: 24, endMonth: 10, endDay: 31 },
    keywordPatterns: [
      /\bhalloween\b/i,
      /\bghost\b/i,
      /\bhaunted\b/i,
      /\bconjuring\b/i,
      /\bcurse\b/i,
      /\bdemon\b/i,
      /\bvampire\b/i,
      /\bzombie\b/i,
      /\bsupernatural\b/i,
      /\bexorcist\b/i,
    ],
    preferredGenres: ["horror", "mystery", "thriller"],
    preferredMoods: ["dark", "edge_of_seat", "thriller"],
    requireStrongTheme: true,
  },
  {
    key: "holi",
    label: "Holi Colors, Music & Rom-Coms",
    eyebrow: "Festival of Colors · Holi Window",
    subtitle: "Vibrant romances, musical feel-good gems, and joyful comedies",
    region: "india",
    priority: 90,
    minMovies: 4,
    lunarWindows: {
      2025: ["2025-03-13", "2025-03-15"],
      2026: ["2026-03-03", "2026-03-05"],
      2027: ["2027-03-21", "2027-03-23"],
      2028: ["2028-03-10", "2028-03-12"],
      2029: ["2029-02-28", "2029-03-02"],
      2030: ["2030-03-19", "2030-03-21"],
    },
    keywordPatterns: [/\bholi\b/i, /\bcolor/i, /\bmusic/i, /\bdance\b/i, /\bfriendship\b/i, /\bjoy\b/i],
    preferredGenres: ["romance", "comedy", "music", "family"],
    preferredMoods: ["feel-good", "light", "comedy", "romance"],
    blockedGenres: ["horror", "war"],
  },
  {
    key: "ugadi",
    label: "Ugadi & New Year Fresh Starts",
    eyebrow: "Telugu & Kannada New Year · Ugadi Window",
    subtitle: "Inspiring coming-of-age stories, family warmth, and uplifting dramas",
    region: "india",
    priority: 90,
    minMovies: 4,
    lunarWindows: {
      2025: ["2025-03-29", "2025-03-31"],
      2026: ["2026-03-18", "2026-03-20"],
      2027: ["2027-04-06", "2027-04-08"],
      2028: ["2028-03-26", "2028-03-28"],
      2029: ["2029-03-15", "2029-03-17"],
      2030: ["2030-04-03", "2030-04-05"],
    },
    keywordPatterns: [/\bugadi\b/i, /\bnew beginning\b/i, /\bfamily\b/i, /\binspir/i, /\bhometown\b/i],
    preferredGenres: ["family", "drama", "comedy", "romance"],
    preferredMoods: ["family", "feel-good", "warm"],
    blockedGenres: ["horror"],
  },
  {
    key: "eid",
    label: "Eid Festive Cinema & Crowd-Pleasers",
    eyebrow: "Eid Mubarak · Festive Window",
    subtitle: "Grand entertainers, memorable romances, and togetherness dramas",
    region: "india",
    priority: 90,
    minMovies: 4,
    lunarWindows: {
      2025: ["2025-03-30", "2025-04-02"],
      2026: ["2026-03-20", "2026-03-23"],
      2027: ["2027-03-09", "2027-03-12"],
      2028: ["2028-02-26", "2028-02-29"],
      2029: ["2029-02-14", "2029-02-17"],
      2030: ["2030-02-04", "2030-02-07"],
    },
    keywordPatterns: [
      /(?<!\w)eid(?!\w)/i,
      /(?<!\w)festival(?!\w)/i,
      /(?<!\w)brotherhood(?!\w)/i,
      /(?<!\w)family(?!\w)/i,
      /(?<!\w)epic(?!\w)/i,
    ],
    preferredGenres: ["action", "drama", "family", "romance"],
    preferredMoods: ["epic", "family", "feel-good"],
    blockedGenres: ["horror"],
  },
  {
    key: "raksha_bandhan",
    label: "Raksha Bandhan & Sibling Bonds",
    eyebrow: "Sibling Celebration · Raksha Bandhan Window",
    subtitle: "Heartfelt family stories and sibling bonds worth watching together",
    region: "india",
    priority: 90,
    minMovies: 4,
    lunarWindows: {
      2025: ["2025-08-08", "2025-08-10"],
      2026: ["2026-08-27", "2026-08-29"],
      2027: ["2027-08-16", "2027-08-18"],
      2028: ["2028-08-04", "2028-08-06"],
      2029: ["2029-08-23", "2029-08-25"],
      2030: ["2030-08-12", "2030-08-14"],
    },
    keywordPatterns: [
      /(?<!\w)raksha bandhan(?!\w)/i,
      /(?<!\w)rakhi(?!\w)/i,
      /(?<!\w)sibling(?:s)?(?!\w)/i,
      /(?<!\w)brother(?:s|hood)?(?!\w)/i,
      /(?<!\w)sister(?:s)?(?!\w)/i,
      /(?<!\w)family(?!\w)/i,
    ],
    preferredGenres: ["family", "drama", "comedy"],
    preferredMoods: ["family", "comedy", "romance"],
    blockedGenres: ["horror"],
  },
  {
    key: "ganesh_chaturthi",
    label: "Ganesh Chaturthi Specials",
    eyebrow: "Bappa Festival · Ganesh Chaturthi Window",
    subtitle: "Devotional warmth, spirited neighborhood tales, and community favorites",
    region: "india",
    priority: 90,
    minMovies: 4,
    lunarWindows: {
      2025: ["2025-08-26", "2025-08-29"],
      2026: ["2026-09-13", "2026-09-16"],
      2027: ["2027-09-03", "2027-09-06"],
      2028: ["2028-08-22", "2028-08-25"],
      2029: ["2029-09-10", "2029-09-13"],
      2030: ["2030-08-31", "2030-09-03"],
    },
    keywordPatterns: [
      /(?<!\w)ganesh(?!\w)/i,
      /(?<!\w)ganpati(?!\w)/i,
      /(?<!\w)vinayaka(?!\w)/i,
      /(?<!\w)chaturthi(?!\w)/i,
      /(?<!\w)bappa(?!\w)/i,
      /(?<!\w)visarjan(?!\w)/i,
      /(?<!\w)devotion\w*(?!\w)/i,
      /(?<!\w)festival(?!\w)/i,
    ],
    preferredGenres: ["family", "drama", "comedy", "action"],
    preferredMoods: ["family", "comedy", "adventure"],
    blockedGenres: ["horror"],
  },
  {
    key: "onam",
    label: "Onam Harvest & Kerala Cinema",
    eyebrow: "Kerala Harvest Festival · Onam Window",
    subtitle: "Warm family feasts, sharp comedies, and unmistakable Kerala storytelling",
    region: "india",
    priority: 92,
    minMovies: 4,
    lunarWindows: {
      2025: ["2025-09-04", "2025-09-07"],
      2026: ["2026-08-24", "2026-08-26"],
      2027: ["2027-09-11", "2027-09-14"],
      2028: ["2028-08-31", "2028-09-03"],
      2029: ["2029-09-19", "2029-09-22"],
      2030: ["2030-09-09", "2030-09-12"],
    },
    keywordPatterns: [
      /(?<!\w)onam(?!\w)/i,
      /(?<!\w)sadya(?!\w)/i,
      /(?<!\w)kerala(?!\w)/i,
      /(?<!\w)backwater(?:s)?(?!\w)/i,
      /(?<!\w)homecoming(?!\w)/i,
      /(?<!\w)harvest(?!\w)/i,
      /(?<!\w)family(?!\w)/i,
    ],
    preferredGenres: ["family", "comedy", "drama", "adventure"],
    preferredMoods: ["family", "comedy", "adventure"],
    blockedGenres: ["horror"],
  },
  {
    key: "dussehra",
    label: "Dussehra, Navratri & Durga Puja",
    eyebrow: "Victory of Good · Dussehra Window",
    subtitle: "Mythic epics, triumphant hero journeys, and festive big-screen spectacle",
    region: "india",
    priority: 96,
    minMovies: 4,
    lunarWindows: {
      2025: ["2025-09-29", "2025-10-03"],
      2026: ["2026-10-17", "2026-10-21"],
      2027: ["2027-10-07", "2027-10-11"],
      2028: ["2028-09-25", "2028-09-29"],
      2029: ["2029-10-14", "2029-10-18"],
      2030: ["2030-10-03", "2030-10-07"],
    },
    keywordPatterns: [
      /(?<!\w)dussehra(?!\w)/i,
      /(?<!\w)dasara(?!\w)/i,
      /(?<!\w)navratri(?!\w)/i,
      /(?<!\w)durga(?!\w)/i,
      /(?<!\w)puja(?!\w)/i,
      /(?<!\w)pujo(?!\w)/i,
      /(?<!\w)garba(?!\w)/i,
      /(?<!\w)ramayan(?:a)?(?!\w)/i,
      /(?<!\w)hanuman(?!\w)/i,
      /(?<!\w)victory(?!\w)/i,
      /(?<!\w)epic(?!\w)/i,
    ],
    preferredGenres: ["action", "adventure", "fantasy", "drama", "history"],
    preferredMoods: ["adventure", "family", "edge_of_seat"],
    blockedGenres: ["horror"],
  },
  {
    key: "summer",
    label: "Summer Blockbusters & Vacation Escapes",
    eyebrow: "Summer Season · Apr–Jun",
    subtitle: "Road trips, sunlit adventures, breezy comedies, and big-screen spectacle",
    region: "india",
    priority: 40,
    minMovies: 4,
    fixedWindow: { startMonth: 4, startDay: 1, endMonth: 6, endDay: 15 },
    keywordPatterns: [
      /\bsummer\b/i,
      /\bvacation\b/i,
      /\broad trip\b/i,
      /\bbeach\b/i,
      /\bholiday\b/i,
      /\badventure\b/i,
      /\bisland\b/i,
    ],
    preferredGenres: ["adventure", "action", "comedy", "family", "sci-fi"],
    preferredMoods: ["epic", "light", "feel-good", "comedy"],
    blockedGenres: ["horror"],
  },
  {
    key: "monsoon",
    label: "Monsoon Cozy & Rainy-Day Picks",
    eyebrow: "Monsoon Season · Jun–Sep",
    subtitle: "Warm romances, atmospheric mysteries, and comfort watches for rainy evenings",
    region: "india",
    priority: 40,
    minMovies: 4,
    fixedWindow: { startMonth: 6, startDay: 16, endMonth: 9, endDay: 30 },
    keywordPatterns: [
      /\bmonsoon\b/i,
      /\brain\b/i,
      /\brainy\b/i,
      /\bstorm\b/i,
      /\bchai\b/i,
      /\bcozy\b/i,
      /\bnostalg/i,
      /\blove\b/i,
    ],
    preferredGenres: ["romance", "drama", "comedy", "mystery"],
    preferredMoods: ["feel-good", "warm", "romance", "light"],
  },
];

export const VALID_SEASONAL_OVERRIDES = new Set<string>([
  "auto",
  "off",
  ...FESTIVAL_CALENDAR.map((f) => f.key),
]);

/**
 * Extracts calendar parts in Asia/Kolkata (IST, UTC+05:30).
 */
export function getIstDateParts(now: Date = new Date()): IstDateParts {
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1;
  const day = ist.getUTCDate();
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { year, month, day, iso };
}

function isWithinFixedWindow(parts: IstDateParts, win: DateRangeWindow): boolean {
  const cur = parts.month * 100 + parts.day;
  const start = win.startMonth * 100 + win.startDay;
  const end = win.endMonth * 100 + win.endDay;
  if (start <= end) {
    return cur >= start && cur <= end;
  }
  // Cross-year window (e.g., Dec 28 - Jan 3)
  return cur >= start || cur <= end;
}

function isWithinFestivalWindow(parts: IstDateParts, fest: FestivalConfig): boolean {
  if (fest.lunarWindows) {
    const bounds = fest.lunarWindows[parts.year];
    if (bounds) {
      return parts.iso >= bounds[0] && parts.iso <= bounds[1];
    }
  }
  if (fest.fixedWindow) {
    return isWithinFixedWindow(parts, fest.fixedWindow);
  }
  return false;
}

/**
 * Returns the active festival for a given Date (in Asia/Kolkata), or a manually selected
 * festival override from Settings. Returns null if disabled ("off") or outside all windows.
 */
export function getActiveFestival(
  now: Date = new Date(),
  override: string = "auto"
): FestivalConfig | null {
  const cleanOverride = (override || "auto").trim().toLowerCase();
  if (cleanOverride === "off") return null;
  if (cleanOverride !== "auto") {
    return FESTIVAL_CALENDAR.find((f) => f.key === cleanOverride) || null;
  }

  const parts = getIstDateParts(now);
  const active = FESTIVAL_CALENDAR.filter((f) => isWithinFestivalWindow(parts, f)).sort(
    (a, b) => b.priority - a.priority
  );
  return active[0] || null;
}

function scoreFestivalMatch(movie: Movie, fest: FestivalConfig): number {
  const genresLower = (movie.genres || []).map((g) => g.toLowerCase());
  const moodsLower = (movie.moods || []).map((m) => m.toLowerCase());
  const textBlob = [
    movie.title || "",
    movie.original_title || "",
    movie.overview || "",
    movie.why || "",
    ...(movie.keywords || []),
    ...(movie.seasonal_tags || []),
  ].join(" ");

  let keywordHits = 0;
  for (const re of fest.keywordPatterns) {
    if (re.test(textBlob)) keywordHits += 1;
  }

  // Respect explicit seasonal_tags if curated on catalog item
  const hasExplicitTag = (movie.seasonal_tags || []).some(
    (t) => t.toLowerCase() === fest.key
  );
  if (hasExplicitTag) keywordHits += 2;

  // Hard genre block unless movie explicitly carries strong festival keyword (e.g. "Violent Night" / holiday horror)
  if (
    fest.blockedGenres &&
    fest.blockedGenres.length > 0 &&
    genresLower.some((g) => fest.blockedGenres!.includes(g))
  ) {
    // Never leak horror into family/Christmas/Diwali/Sankranthi/Holi/Ugadi/Eid rails
    return -1;
  }

  // Halloween requires horror/supernatural/mystery/thriller alignment
  if (fest.key === "halloween") {
    const isSpookyGenre =
      genresLower.includes("horror") ||
      (genresLower.includes("mystery") && moodsLower.some((m) => m === "dark" || m === "edge_of_seat"));
    if (!isSpookyGenre && keywordHits === 0) return -1;
    return (genresLower.includes("horror") ? 0.55 : 0.25) + Math.min(0.6, keywordHits * 0.28);
  }

  // For Christmas, prefer explicit holiday/Christmas matches first, then cozy family/feel-good cinema
  let genreHits = 0;
  for (const g of fest.preferredGenres) {
    if (genresLower.includes(g)) genreHits += 1;
  }
  let moodHits = 0;
  for (const m of fest.preferredMoods) {
    if (moodsLower.includes(m)) moodHits += 1;
  }

  if (fest.requireStrongTheme && keywordHits === 0 && genreHits === 0) {
    return -1;
  }

  if (keywordHits === 0 && genreHits === 0 && moodHits === 0) {
    return -1;
  }

  // Christmas strongly boosts real holiday/Christmas/winter titles above general cozy family films
  const kwWeight = fest.key === "christmas" ? 0.45 : 0.3;
  return Math.min(1.2, keywordHits * kwWeight) + Math.min(0.45, genreHits * 0.16) + Math.min(0.3, moodHits * 0.14);
}

export interface SelectFestivalMoviesOptions {
  activeLang?: "all" | "te" | "hi" | "en" | "ta" | "ml" | "kn";
  activePlatform?: string;
  limit?: number;
  now?: Date;
}

/**
 * Selects and ranks movies for the active festival rail using thematic relevance + user Taste DNA.
 * Returns [] if fewer than `festival.minMovies` verified matches exist (never renders an empty row).
 */
export function selectFestivalMovies(
  catalog: Movie[],
  festival: FestivalConfig | null,
  model: TasteModel,
  opts: SelectFestivalMoviesOptions = {}
): Movie[] {
  if (!festival || catalog.length === 0) return [];
  const activeLang = opts.activeLang ?? "all";
  const activePlatform = opts.activePlatform ?? "ALL";
  const limit = opts.limit ?? 14;
  const dailyKey = tasteDailyKey(opts.now ?? new Date());

  const scored: Array<{ movie: Movie; score: number }> = [];
  for (const mv of catalog) {
    const yr = Number(mv.year);
    if (!Number.isFinite(yr) || yr < RECSYS_CONTRACT.min_release_year || !mv.is_released) continue;
    if (model.negativeIds.has(mv.id) || model.excludedIds.has(mv.id)) continue;
    if (activeLang === "ta" || activeLang === "ml" || activeLang === "kn") {
      if ((activeLang !== "ml" && isMalayalamTeluguDub(mv)) || getOriginalLanguage(mv) !== activeLang) {
        continue;
      }
    } else if (!matchesLanguageSelection(mv, activeLang)) {
      continue;
    }
    if (activePlatform !== "ALL" && !matchPlatformFilter(mv.platforms, activePlatform)) continue;

    const themeScore = scoreFestivalMatch(mv, festival);
    if (themeScore <= 0) continue;

    // For Sankranthi/Ugadi, give an organic boost to Telugu & South Indian celebratory titles when on "all"
    const regionalBoost =
      (festival.key === "sankranthi" || festival.key === "ugadi") &&
      (mv.original_language === "te" || mv.lang_code === "te")
        ? 0.25
        : (festival.key === "diwali" || festival.key === "holi" || festival.key === "eid") &&
            (mv.original_language === "hi" || mv.original_language === "te")
          ? 0.18
          : 0;

    const taste = tasteHomeScore(mv, model, dailyKey, { preferredPlatform: activePlatform });
    scored.push({
      movie: mv,
      score: themeScore * 0.58 + taste * 0.38 + regionalBoost,
    });
  }

  if (scored.length < festival.minMovies) {
    return [];
  }

  const picked = calibratedMmr(scored, limit, {
    maxPerDirector: RECSYS_CONTRACT.surface_configs.home.max_per_director,
  });
  return picked.length >= festival.minMovies ? picked : [];
}
