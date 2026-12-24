/**
 * Language-Separated OTT Taste Category Engine & Netflix/Prime Home Row Order Config
 * (Meta Reels 4-Stage Funnel + AWS Personalize Slicing).
 *
 * Enforces strict language organization and plot-related exception rules:
 * - "all": Cross-catalog Netflix/Prime discovery categories (zero Malayalam-dubbed Telugu leakage).
 * - Telugu ("te"): Original Telugu + Malayalam- and Tamil-dubbed-into-Telugu titles.
 * - Hindi ("hi"): Pure original Hindi titles (zero Malayalam/Tamil dubs).
 * - English ("en"): Pure original English titles (zero Malayalam/Tamil dubs).
 *
 * Plot-related category exception rules:
 * - Comedy (`isComedyWithPlotExceptions`): Excludes dark trauma, horror, heavy tragedy, bleak drama, war, and gore
 *   even when a title carries a loose "Comedy" genre tag.
 * - Thrillers with Plot (`isPlotThriller`): Requires twist, mystery, investigation, heist, conspiracy, or courtroom
 *   depth — excludes mindless slasher gore and pure slapstick fluff.
 * - Feel-Good & Girls' Night Out (`isGirlsNightOutMovie`): Upbeat rom-coms, comedies, musicals, and friendship picks —
 *   strictly excludes gore, crime, horror, war, dark/gritty trauma, and bleak endings.
 */

import {
  getOriginalLanguage,
  isDubbedIntoTelugu,
  isMalayalamTeluguDub,
  isTamilTeluguDub,
  matchesLanguageSelection,
} from "./artworkSegregation";
import { matchPlatformFilter } from "./ottPlatforms";
import { RECSYS_CONTRACT } from "./recsysContract";
import { calibratedMmr, tasteDailyKey, tasteHomeScore } from "./tasteEngine";
import type { Movie, TasteModel } from "./types";

export type CategoryLangScope = "all" | "te" | "hi" | "en";

/**
 * Declarative Netflix + Amazon Prime Video Home page shelf cadence.
 * Preserves existing 2:3 poster rails and visual design — governs ONLY data/config row ordering.
 */
export type HomeRailSlotKey =
  | "continue_watching"
  | "festival_spotlight"
  | "taste_home"
  | "trending_velocity"
  | "because_you_watched"
  | "new_arrivals"
  | "category_rails"
  | "telugu_dubbed"
  | "watchlist"
  | "weeknight_sub2h"
  | "muse"
  | "underrated_gems"
  | "all_picks"
  | "classics_2000s";

export interface HomeRailOrderEntry {
  slot: HomeRailSlotKey;
  label: string;
  inspiration: "netflix" | "prime" | "hybrid";
}

export const HOME_RAIL_ORDER_CONFIG: readonly HomeRailOrderEntry[] = [
  { slot: "continue_watching", label: "Continue Watching", inspiration: "hybrid" },
  { slot: "festival_spotlight", label: "Active Seasonal / Festival Spotlight", inspiration: "hybrid" },
  { slot: "taste_home", label: "Top Picks for You (Taste DNA)", inspiration: "netflix" },
  { slot: "trending_velocity", label: "Top 10 Trending Now", inspiration: "netflix" },
  { slot: "because_you_watched", label: "Because You Watched", inspiration: "hybrid" },
  { slot: "new_arrivals", label: "Just Added", inspiration: "prime" },
  { slot: "category_rails", label: "Plot-Exception Genre Categories", inspiration: "hybrid" },
  { slot: "telugu_dubbed", label: "Dubbed Movies", inspiration: "prime" },
  { slot: "watchlist", label: "My List", inspiration: "netflix" },
  { slot: "weeknight_sub2h", label: "Weeknight Under 2h", inspiration: "prime" },
  { slot: "muse", label: "Cross-Language Muse", inspiration: "hybrid" },
  { slot: "underrated_gems", label: "Underrated South Indian Gems", inspiration: "prime" },
  { slot: "all_picks", label: "Top Catalog / Language Picks", inspiration: "hybrid" },
  { slot: "classics_2000s", label: "2000s Modern Classics", inspiration: "prime" },
] as const;

export interface CategoryRailSpec {
  id: string;
  lang: CategoryLangScope;
  title: string;
  eyebrow: string;
  subtitle: string;
  /** Accurate membership predicate (checked AFTER strict language scoping) */
  predicate: (movie: Movie) => boolean;
  /** Optional category-specific affinity bonus for ordering */
  categoryRelevance?: (movie: Movie) => number;
  minItems?: number;
}

export interface ComputedCategoryRail {
  id: string;
  lang: CategoryLangScope;
  title: string;
  eyebrow: string;
  subtitle: string;
  movies: Movie[];
}

function hasAnyGenre(movie: Movie, targets: string[]): boolean {
  const gs = (movie.genres || []).map((g) => g.toLowerCase());
  return targets.some((t) => gs.includes(t));
}

function hasAnyMood(movie: Movie, targets: string[]): boolean {
  const ms = (movie.moods || []).map((m) => m.toLowerCase());
  return targets.some((t) => ms.includes(t));
}

function textMatches(movie: Movie, pattern: RegExp): boolean {
  const blob = [
    movie.title || "",
    movie.overview || "",
    movie.why || "",
    ...(movie.keywords || []),
  ].join(" ");
  return pattern.test(blob);
}

const PLOT_THRILLER_DEPTH_RE =
  /\b(twist|twists|mystery|murder|detective|investigat\w*|conspiracy|heist|suspect|puzzle|clue|clues|secret|kidnap\w*|alibi|undercover|courtroom|whodunit|whodunnit|psychological|mind-?bending|cat-and-mouse|cover-?up|unravel\w*|espionage|spy|interrogat\w*|killer|thriller|plot)\b/i;

const SLASHER_GORE_RE =
  /\b(slasher|gore|gory|zombie|vampire|demon|exorcism|possessed|haunted house|bloodbath|cannibal|chainsaw|poltergeist|splatter)\b/i;

const COMEDY_TRAUMA_BLOCKED_RE =
  /\b(trauma|traumatic|abuse|abused|assault|rape|suicide|suicidal|grief|grieving|terminal illness|cancer|genocide|massacre|holocaust|slavery|torture|gore|gory|slasher|serial killer|brutal|murdered|tragedy|tragic|bleak|depressing|disturbing|haunted|exorcism|zombie|cannibal|cartel|bereavement|mourning|devastating)\b/i;

const COMEDY_POSITIVE_RE =
  /\b(funny|hilarious|laugh|laughs|witty|comic|comedy|banter|misadventure|rom-?com|feel-good|charming|quirky|satire|capers?|breezy|playful|lighthearted|humor|humour|fun)\b/i;

const GIRLS_NIGHT_POSITIVE_RE =
  /\b(friends|friendship|best friend|rom-?com|wedding|bachelorette|love|crush|sister|girls|reunion|road trip|fun|comedy|musical|coming-of-age|heartwarming|charming|date|lighthearted)\b/i;

const GIRLS_NIGHT_BLOCKED_RE =
  /\b(serial killer|gore|gory|slasher|massacre|brutal|torture|cannibal|cartel|genocide|zombie|trauma|traumatic|tragedy|tragic|suicide|abuse|assault|murdered|bloodbath|gangster|mafia|bleak|devastating)\b/i;

/**
 * Plot-Exception Comedy predicate:
 * Requires Comedy genre (or explicit comedy mood without thriller/crime/horror),
 * while strictly excluding dark trauma, horror, war, heavy tragedy, bleak moods, and gore —
 * even if the title carries a loose "Comedy" tag.
 */
export function isComedyWithPlotExceptions(movie: Movie): boolean {
  if (hasAnyGenre(movie, ["horror", "war"])) return false;
  if (hasAnyMood(movie, ["dark", "gritty"])) return false;
  if (textMatches(movie, COMEDY_TRAUMA_BLOCKED_RE)) return false;

  // Exclude dark crime/thriller hybrids disguised with a secondary Comedy tag
  if (
    hasAnyGenre(movie, ["crime", "thriller"]) &&
    hasAnyMood(movie, ["intense", "edge_of_seat", "thriller"]) &&
    !hasAnyMood(movie, ["light", "feel-good", "comedy", "warm"])
  ) {
    return false;
  }

  const isComedyCore =
    hasAnyGenre(movie, ["comedy"]) ||
    (hasAnyMood(movie, ["comedy"]) && !hasAnyGenre(movie, ["thriller", "crime", "mystery"]));
  if (!isComedyCore) return false;

  return true;
}

/**
 * Plot-Exception "Thrillers with Plot" predicate:
 * Requires Thriller/Mystery/Crime genre AND plot/twist/investigation/mystery depth.
 * Strictly blocks mindless slasher gore horror and pure slapstick comedy fluff.
 */
export function isPlotThriller(movie: Movie): boolean {
  const isThrillerCore = hasAnyGenre(movie, ["thriller", "mystery", "crime"]);
  if (!isThrillerCore) return false;

  if (hasAnyGenre(movie, ["animation", "family"]) && !hasAnyGenre(movie, ["thriller", "mystery"])) {
    return false;
  }

  const hasPlotKeywords = textMatches(movie, PLOT_THRILLER_DEPTH_RE);

  // Exclude mindless slasher/supernatural gore horror unless backed by mystery/plot depth
  if (hasAnyGenre(movie, ["horror"]) && textMatches(movie, SLASHER_GORE_RE) && !hasPlotKeywords) {
    return false;
  }

  // Exclude pure slapstick comedy loosely tagged Thriller without mystery/crime/plot depth
  if (
    hasAnyGenre(movie, ["comedy"]) &&
    !hasAnyGenre(movie, ["mystery", "crime"]) &&
    !hasPlotKeywords
  ) {
    return false;
  }

  const hasPlotSignal =
    hasAnyGenre(movie, ["mystery"]) ||
    hasPlotKeywords ||
    (hasAnyGenre(movie, ["thriller", "crime"]) &&
      !hasAnyGenre(movie, ["horror"]) &&
      hasAnyMood(movie, ["thriller", "edge_of_seat", "dark", "thoughtful", "mind-bending", "intense"]));
  return hasPlotSignal;
}

/**
 * Strict, verified "Romance" predicate:
 * Requires Romance genre (or explicit romance mood + drama/comedy) and blocks Horror/War/Gore.
 */
export function isRomanceMovie(movie: Movie): boolean {
  if (hasAnyGenre(movie, ["horror", "war"])) return false;
  if (textMatches(movie, SLASHER_GORE_RE)) return false;
  if (hasAnyGenre(movie, ["romance"])) return true;
  return hasAnyMood(movie, ["romance"]) && hasAnyGenre(movie, ["drama", "comedy"]);
}

const BEDTIME_BLOCKED_RE =
  /\b(horror|slasher|gore|gory|serial killer|torture|massacre|zombie|cannibal|cartel|genocide|nightmare|haunted|exorcism|war|trauma|suicide|abuse|brutal)\b/i;

/**
 * Bedtime & Wind-Down predicate:
 * Calm, warm, feel-good, slice-of-life, light comedy, or gentle romance/drama picks
 * suitable for winding down before sleep (strictly excludes horror, gore, war, heavy trauma).
 */
export function isBedtimeMovie(movie: Movie): boolean {
  if (hasAnyGenre(movie, ["horror", "war", "crime"])) return false;
  if (hasAnyMood(movie, ["dark", "gritty", "intense", "edge_of_seat"])) return false;
  if (textMatches(movie, BEDTIME_BLOCKED_RE)) return false;
  const runtime = Number(movie.runtime || 0);
  if (runtime > 155) return false;
  return (
    hasAnyMood(movie, ["feel-good", "light", "warm", "cozy", "heartwarming", "nostalgic", "comedy"]) ||
    hasAnyGenre(movie, ["family", "animation", "romance", "music"])
  );
}

/**
 * Plot-Exception "Feel-Good & Girls' Night Out" predicate:
 * Upbeat, fun, heartfelt rom-coms, comedies, musicals, friendship & feel-good favorites.
 * Strictly blocks Horror, Crime, War, gore, dark/gritty trauma, and bleak tragedies.
 */
export function isGirlsNightOutMovie(movie: Movie): boolean {
  if (hasAnyGenre(movie, ["horror", "war", "crime", "documentary"])) return false;
  if (hasAnyMood(movie, ["dark", "gritty"])) return false;
  if (textMatches(movie, GIRLS_NIGHT_BLOCKED_RE)) return false;

  const upbeatGenre = hasAnyGenre(movie, ["romance", "comedy", "music", "musical"]);
  if (!upbeatGenre) return false;

  const isPureAction = hasAnyGenre(movie, ["action", "thriller"]) && !hasAnyGenre(movie, ["romance", "comedy"]);
  if (isPureAction) return false;

  const vibeSignal =
    hasAnyGenre(movie, ["romance", "comedy"]) ||
    hasAnyMood(movie, ["feel-good", "light", "comedy", "romance", "warm"]) ||
    textMatches(movie, GIRLS_NIGHT_POSITIVE_RE);
  return vibeSignal;
}

export function is2000sClassic(movie: Movie): boolean {
  const yr = Number(movie.year);
  return Number.isFinite(yr) && yr >= 2000 && yr <= 2012;
}

export const LANGUAGE_CATEGORY_SPECS: Record<CategoryLangScope, CategoryRailSpec[]> = {
  all: [
    {
      id: "all-comedy",
      lang: "all",
      title: "Comedies Without the Heavy Trauma",
      eyebrow: "Light & Sharp · Zero Dark Trauma",
      subtitle: "Smart laughs and upbeat comedies — excluding dark trauma, horror, and heavy tragedy",
      predicate: isComedyWithPlotExceptions,
      categoryRelevance: (m) =>
        (hasAnyMood(m, ["light", "feel-good", "comedy"]) ? 0.16 : 0) +
        (textMatches(m, COMEDY_POSITIVE_RE) ? 0.12 : 0),
    },
    {
      id: "all-thrillers-plot",
      lang: "all",
      title: "Thrillers with Plot",
      eyebrow: "Twists & Mysteries",
      subtitle: "Plot-driven mysteries, investigations, and clever crime twists — no mindless gore",
      predicate: isPlotThriller,
      categoryRelevance: (m) =>
        (hasAnyGenre(m, ["mystery"]) ? 0.14 : 0) +
        (textMatches(m, PLOT_THRILLER_DEPTH_RE) ? 0.14 : 0),
    },
    {
      id: "all-girls-night",
      lang: "all",
      title: "Feel-Good & Girls' Night Out",
      eyebrow: "Warm & Breezy",
      subtitle: "Heartfelt rom-coms, friendship comedies, and feel-good hits — zero gore or crime",
      predicate: isGirlsNightOutMovie,
      categoryRelevance: (m) =>
        (hasAnyGenre(m, ["romance"]) && hasAnyGenre(m, ["comedy"]) ? 0.22 : 0) +
        (textMatches(m, GIRLS_NIGHT_POSITIVE_RE) ? 0.12 : 0),
    },
    {
      id: "all-romance",
      lang: "all",
      title: "Romance & Heart",
      eyebrow: "Love Stories",
      subtitle: "Memorable modern love stories and emotional romantic favorites",
      predicate: isRomanceMovie,
      categoryRelevance: (m) =>
        (hasAnyGenre(m, ["romance"]) ? 0.16 : 0) +
        (hasAnyMood(m, ["romance", "feel-good"]) ? 0.1 : 0),
    },
    {
      id: "all-bedtime",
      lang: "all",
      title: "Bedtime & Wind-Down",
      eyebrow: "Refreshed Daily",
      subtitle: "Calm, warm, easy-going films for winding down before sleep — zero horror or gore",
      predicate: isBedtimeMovie,
      categoryRelevance: (m) =>
        (hasAnyMood(m, ["feel-good", "warm", "cozy", "light"]) ? 0.18 : 0) +
        (hasAnyGenre(m, ["family", "romance", "animation"]) ? 0.1 : 0),
    },
  ],
  te: [
    {
      id: "te-comedy",
      lang: "te",
      title: "Telugu Comedy",
      eyebrow: "Pure Laughs · Zero Dark Trauma",
      subtitle: "Witty Telugu & Telugu-dubbed comedies — excluding dark trauma, horror, and heavy tragedy",
      predicate: isComedyWithPlotExceptions,
      categoryRelevance: (m) =>
        (hasAnyMood(m, ["light", "feel-good", "comedy"]) ? 0.16 : 0) +
        (textMatches(m, COMEDY_POSITIVE_RE) ? 0.12 : 0),
    },
    {
      id: "te-thrillers-plot",
      lang: "te",
      title: "Telugu Thrillers with Plot",
      eyebrow: "Edge of Seat · Telugu & Dubbed",
      subtitle: "Twist-packed Telugu and Telugu-dubbed mysteries and crime thrillers",
      predicate: isPlotThriller,
      categoryRelevance: (m) =>
        (hasAnyGenre(m, ["mystery"]) ? 0.14 : 0) +
        (textMatches(m, PLOT_THRILLER_DEPTH_RE) ? 0.12 : 0),
    },
    {
      id: "te-romance",
      lang: "te",
      title: "Telugu Romance",
      eyebrow: "Love Stories · Telugu",
      subtitle: "Heartfelt Telugu love stories and breezy romantic favorites",
      predicate: isRomanceMovie,
      categoryRelevance: (m) =>
        (hasAnyGenre(m, ["romance"]) ? 0.18 : 0) +
        (hasAnyMood(m, ["romance", "feel-good"]) ? 0.1 : 0),
    },
    {
      id: "te-bedtime",
      lang: "te",
      title: "Bedtime & Wind-Down",
      eyebrow: "Refreshed Daily · Telugu",
      subtitle: "Calm, warm Telugu & Telugu-dubbed movies to unwind before sleep",
      predicate: isBedtimeMovie,
      categoryRelevance: (m) =>
        (hasAnyMood(m, ["feel-good", "warm", "cozy", "light"]) ? 0.18 : 0) +
        (hasAnyGenre(m, ["family", "romance", "animation"]) ? 0.1 : 0),
    },
    {
      id: "te-girls-night",
      lang: "te",
      title: "Girls' Night Out",
      eyebrow: "Fun, Warm & Breezy · Telugu",
      subtitle: "Upbeat rom-coms, witty comedies, and friendship crowd-pleasers — zero gore or crime",
      predicate: isGirlsNightOutMovie,
      categoryRelevance: (m) =>
        (hasAnyGenre(m, ["romance"]) && hasAnyGenre(m, ["comedy"]) ? 0.22 : 0) +
        (textMatches(m, GIRLS_NIGHT_POSITIVE_RE) ? 0.12 : 0),
    },
    {
      id: "te-2000s",
      lang: "te",
      title: "2000s Telugu & Dubbed Classics",
      eyebrow: "Nostalgia · 2000–2012",
      subtitle: "Iconic 2000s Telugu entertainers and cult Tamil/Malayalam Telugu-dubbed classics",
      predicate: is2000sClassic,
    },
  ],
  hi: [
    {
      id: "hi-comedy",
      lang: "hi",
      title: "Hindi Comedies",
      eyebrow: "Light & Sharp · Hindi",
      subtitle: "Clever Bollywood comedies and feel-good laughs — excluding dark trauma and heavy tragedy",
      predicate: isComedyWithPlotExceptions,
      categoryRelevance: (m) =>
        (hasAnyMood(m, ["light", "feel-good", "comedy"]) ? 0.16 : 0) +
        (textMatches(m, COMEDY_POSITIVE_RE) ? 0.12 : 0),
    },
    {
      id: "hi-thrillers",
      lang: "hi",
      title: "Hindi Plot-Driven Thrillers",
      eyebrow: "Bollywood Suspense · Hindi",
      subtitle: "Sharp Hindi mysteries, investigative thrillers, and twist endings",
      predicate: isPlotThriller,
      categoryRelevance: (m) => (textMatches(m, PLOT_THRILLER_DEPTH_RE) ? 0.14 : 0),
    },
    {
      id: "hi-romance",
      lang: "hi",
      title: "Hindi Romance & Feel-Good",
      eyebrow: "Heart & Music · Hindi",
      subtitle: "Beloved Bollywood love stories, modern rom-coms, and warm slice-of-life gems",
      predicate: isRomanceMovie,
    },
    {
      id: "hi-girls-night",
      lang: "hi",
      title: "Girls' Night Out & Comedies",
      eyebrow: "Feel-Good Night · Hindi",
      subtitle: "Lively Bollywood comedies, friendship road trips, and breezy rom-coms — zero gore or crime",
      predicate: isGirlsNightOutMovie,
      categoryRelevance: (m) =>
        (hasAnyGenre(m, ["romance"]) && hasAnyGenre(m, ["comedy"]) ? 0.2 : 0) +
        (textMatches(m, GIRLS_NIGHT_POSITIVE_RE) ? 0.1 : 0),
    },
    {
      id: "hi-crime-drama",
      lang: "hi",
      title: "Acclaimed Hindi Dramas & Crime",
      eyebrow: "Critics' Picks · Hindi",
      subtitle: "Hard-hitting social dramas, biopics, and prestige Hindi storytelling",
      predicate: (m) =>
        hasAnyGenre(m, ["drama", "crime", "history"]) && !hasAnyGenre(m, ["horror"]),
    },
    {
      id: "hi-bedtime",
      lang: "hi",
      title: "Bedtime & Wind-Down",
      eyebrow: "Refreshed Daily · Hindi",
      subtitle: "Warm, light Hindi comfort watches to unwind before sleep",
      predicate: isBedtimeMovie,
      categoryRelevance: (m) =>
        (hasAnyMood(m, ["feel-good", "warm", "cozy", "light"]) ? 0.18 : 0) +
        (hasAnyGenre(m, ["family", "romance", "animation"]) ? 0.1 : 0),
    },
    {
      id: "hi-2000s",
      lang: "hi",
      title: "2000s Hindi Classics",
      eyebrow: "Golden Era · 2000–2012",
      subtitle: "Timeless 2000s Bollywood crowd-pleasers and cult favorites",
      predicate: is2000sClassic,
    },
  ],
  en: [
    {
      id: "en-comedy",
      lang: "en",
      title: "English Comedies",
      eyebrow: "Smart Laughs · English",
      subtitle: "Sharp Hollywood comedies and witty feel-good hits — excluding dark trauma and horror",
      predicate: isComedyWithPlotExceptions,
      categoryRelevance: (m) =>
        (hasAnyMood(m, ["light", "feel-good", "comedy"]) ? 0.16 : 0) +
        (textMatches(m, COMEDY_POSITIVE_RE) ? 0.12 : 0),
    },
    {
      id: "en-thrillers",
      lang: "en",
      title: "Mind-Bending & Plot-Twist Thrillers",
      eyebrow: "Smart Suspense · English",
      subtitle: "High-tension mysteries, psychological thrillers, and clever crime puzzles",
      predicate: isPlotThriller,
      categoryRelevance: (m) => (textMatches(m, PLOT_THRILLER_DEPTH_RE) ? 0.15 : 0),
    },
    {
      id: "en-girls-night",
      lang: "en",
      title: "Rom-Coms & Girls' Night Out",
      eyebrow: "Laughs & Charm · English",
      subtitle: "Feel-good comedies, sharp rom-coms, and cozy crowd-pleasers — zero gore or crime",
      predicate: isGirlsNightOutMovie,
      categoryRelevance: (m) =>
        (hasAnyGenre(m, ["romance"]) && hasAnyGenre(m, ["comedy"]) ? 0.2 : 0) +
        (textMatches(m, GIRLS_NIGHT_POSITIVE_RE) ? 0.1 : 0),
    },
    {
      id: "en-scifi-spectacle",
      lang: "en",
      title: "Sci-Fi & High-Concept Spectacle",
      eyebrow: "Big Screen · English",
      subtitle: "Visionary sci-fi, epic adventures, and adrenaline action blockbusters",
      predicate: (m) =>
        hasAnyGenre(m, ["science fiction", "sci-fi", "adventure", "fantasy"]) ||
        (hasAnyGenre(m, ["action"]) && !hasAnyGenre(m, ["horror"])),
    },
    {
      id: "en-2000s",
      lang: "en",
      title: "2000s English Modern Classics",
      eyebrow: "Rewatchables · 2000–2012",
      subtitle: "Essential 2000s Hollywood masterpieces and award-winning favorites",
      predicate: is2000sClassic,
    },
  ],
};

export interface BuildCategoryRailsOptions {
  activePlatform?: string;
  limitPerRail?: number;
  dailyKey?: string;
}

/**
 * Builds accurately classified, plot-exception-enforced, Taste-DNA-ordered OTT category rails
 * for any language scope ("all", "te", "hi", or "en").
 * - Strictly isolates Malayalam-dubbed Telugu movies inside "te" only (never leaks into "all", "hi", or "en").
 * - Applies soft cross-rail top-slot deduplication so adjacent rows stay fresh like Netflix/Prime.
 * - Orders rows by the user's Taste DNA affinity while keeping every rail >= minItems (never empty).
 */
export function buildLanguageCategoryRails(
  catalog: Movie[],
  lang: CategoryLangScope,
  model: TasteModel,
  opts: BuildCategoryRailsOptions = {}
): ComputedCategoryRail[] {
  const activePlatform = opts.activePlatform ?? "ALL";
  const limitPerRail = opts.limitPerRail ?? 14;
  const dailyKey = opts.dailyKey ?? tasteDailyKey();
  const specs = LANGUAGE_CATEGORY_SPECS[lang];
  if (!specs || catalog.length === 0) return [];

  // Stage 1 + 2: Language scoping + quality/release/negative filter
  const scopedPool = catalog.filter((mv) => {
    const yr = Number(mv.year);
    if (!Number.isFinite(yr) || yr < RECSYS_CONTRACT.min_release_year || !mv.is_released) return false;
    if (model.negativeIds.has(mv.id) || model.excludedIds.has(mv.id)) return false;
    if (!matchesLanguageSelection(mv, lang)) return false;
    if (activePlatform !== "ALL" && !matchPlatformFilter(mv.platforms, activePlatform)) return false;
    return true;
  });

  const railsWithPriority: Array<{ rail: ComputedCategoryRail; rowPriority: number; idx: number }> = [];
  const usedTopSlots = new Set<number>();

  specs.forEach((spec, idx) => {
    const scored: Array<{ movie: Movie; score: number }> = [];
    for (const mv of scopedPool) {
      if (!spec.predicate(mv)) continue;
      const base = tasteHomeScore(mv, model, dailyKey, { preferredPlatform: activePlatform });
      const rel = spec.categoryRelevance ? spec.categoryRelevance(mv) : 0;
      const dupPenalty = usedTopSlots.has(mv.id) ? -0.09 : 0;
      scored.push({ movie: mv, score: base + rel + dupPenalty });
    }
    const minItems = spec.minItems ?? 3;
    if (scored.length < minItems) return;

    // Stage 4: Diversity & director-fatigue reranking
    const picked = calibratedMmr(scored, limitPerRail, {
      maxPerDirector: RECSYS_CONTRACT.surface_configs.home.max_per_director,
    });
    if (picked.length < minItems) return;

    for (const m of picked.slice(0, 6)) {
      usedTopSlots.add(m.id);
    }

    // Compute row-level Taste DNA ordering priority (average top-4 score)
    const topMean =
      scored
        .sort((a, b) => b.score - a.score)
        .slice(0, 4)
        .reduce((acc, s) => acc + s.score, 0) / Math.min(4, scored.length);

    railsWithPriority.push({
      rail: {
        id: spec.id,
        lang: spec.lang,
        title: spec.title,
        eyebrow: spec.eyebrow,
        subtitle: spec.subtitle,
        movies: picked,
      },
      rowPriority: topMean,
      idx,
    });
  });

  // If user has meaningful taste signals, order rows by persona affinity; otherwise keep editorial order
  if (model.signalCount >= 3) {
    railsWithPriority.sort((a, b) => b.rowPriority - a.rowPriority || a.idx - b.idx);
  }

  return railsWithPriority.map((r) => r.rail);
}

export type TeluguDubFilter = "all" | "dubbed" | "ml" | "ta";

/**
 * Filters Telugu-eligible dubbed movies inside the Telugu view ("te") using canonical taxonomy
 * (`original_language`, `audio_languages`, `is_dubbed`), ordered by user Taste DNA + ratings.
 */
export function selectTeluguDubbedMovies(
  catalog: Movie[],
  model: TasteModel,
  dubFilter: TeluguDubFilter = "dubbed",
  opts: { activePlatform?: string; limit?: number; dailyKey?: string } = {}
): Movie[] {
  const activePlatform = opts.activePlatform ?? "ALL";
  const limit = opts.limit ?? 24;
  const dailyKey = opts.dailyKey ?? tasteDailyKey();

  const scored: Array<{ movie: Movie; score: number }> = [];
  for (const mv of catalog) {
    const yr = Number(mv.year);
    if (!Number.isFinite(yr) || yr < RECSYS_CONTRACT.min_release_year || !mv.is_released) continue;
    if (model.negativeIds.has(mv.id) || model.excludedIds.has(mv.id)) continue;
    if (activePlatform !== "ALL" && !matchPlatformFilter(mv.platforms, activePlatform)) continue;

    const match =
      dubFilter === "ml"
        ? isMalayalamTeluguDub(mv)
        : dubFilter === "ta"
          ? isTamilTeluguDub(mv)
          : dubFilter === "dubbed"
            ? isMalayalamTeluguDub(mv) || isTamilTeluguDub(mv) || isDubbedIntoTelugu(mv)
            : getOriginalLanguage(mv) === "te" || isDubbedIntoTelugu(mv);

    if (!match) continue;
    scored.push({
      movie: mv,
      score: tasteHomeScore(mv, model, dailyKey, { preferredPlatform: activePlatform }),
    });
  }

  return calibratedMmr(scored, limit, {
    maxPerDirector: RECSYS_CONTRACT.surface_configs.home.max_per_director,
  });
}
