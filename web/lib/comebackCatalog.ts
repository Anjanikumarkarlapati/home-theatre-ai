/**
 * Language-aware COMEBACK movie curation engine.
 *
 * Curates inspirational comeback, second-chance, and rise-against-odds stories
 * filtered and ranked by the user's active/preferred language(s).
 *
 * Guaranteed anchors (unless explicitly disliked/excluded):
 * - Hindi ("hi") & default/all ("all"): **12th Fail** (2023, TMDB 1163258 — live catalog)
 * - English ("en") & default/all ("all"): **The Pursuit of Happyness** (2006, TMDB 1402 —
 *   clean typed fallback when absent from the static catalog split)
 *
 * AGENTS.md invariants:
 * - Only released titles with release year >= 2000.
 * - Word-boundary regexes `(?<!\w)...(?!\w)` for short language tokens (te, hi, ta, ml, kn, en).
 * - Zero disliked/excluded-item leakage.
 * - No fabricated TMDB IDs or unverified streaming deep links.
 */

import { getOriginalLanguage, isDubbedIntoTelugu } from "./artworkSegregation";
import { matchPlatformFilter } from "./ottPlatforms";
import { RECSYS_CONTRACT } from "./recsysContract";
import { calibratedMmr, tasteDailyKey, tasteHomeScore } from "./tasteEngine";
import type { Movie, TasteModel } from "./types";

export type ComebackLangScope = "all" | "te" | "hi" | "en" | "ta" | "ml" | "kn";

export interface ComebackRailResult {
  id: "comeback";
  title: "COMEBACK";
  eyebrow: string;
  subtitle: string;
  movies: Movie[];
}

export interface BuildComebackRailOptions {
  activePlatform?: string;
  preferredLanguages?: string[];
  limit?: number;
  dailyKey?: string;
  nlgSubtitle?: string;
}

const SHORT_LANG_TOKEN_RES: Record<string, RegExp> = {
  te: /(?<!\w)(?:te|telugu)(?!\w)/i,
  hi: /(?<!\w)(?:hi|hindi)(?!\w)/i,
  en: /(?<!\w)(?:en|english)(?!\w)/i,
  ta: /(?<!\w)(?:ta|tamil)(?!\w)/i,
  ml: /(?<!\w)(?:ml|malayalam)(?!\w)/i,
  kn: /(?<!\w)(?:kn|kannada)(?!\w)/i,
};

/**
 * Verified TMDB IDs for inspirational comeback / second-chance / underdog movies.
 * Every ID except 1402 (fallback below) was verified present in web/public/data/catalog.json.
 */
export const COMEBACK_ANCHOR_IDS: Readonly<Record<"hi" | "en", number>> = {
  hi: 1163258, // 12th Fail (2023)
  en: 1402, // The Pursuit of Happyness (2006)
};

export const COMEBACK_SEED_IDS_BY_LANG: Readonly<Record<string, readonly number[]>> = {
  hi: [
    1163258, // 12th Fail (2023)
    14163, // Chak De! India (2007)
    668340, // Maidaan (2024)
    1020951, // Chandu Champion (2024)
    534075, // Super 30 (2019)
    360814, // Dangal (2016)
    596650, // Chhichhore (2019)
    19666, // Lagaan: Once Upon a Time in India (2001)
    15774, // Swades (2004)
    20453, // 3 Idiots (2009)
    21175, // Lakshya (2004)
    45316, // Udaan (2010)
    71562, // I Am Kalam (2010)
    1190511, // Sitaare Zameen Par (2025)
    1263031, // I Want to Talk (2024)
  ],
  en: [
    1402, // The Pursuit of Happyness (2006)
    244786, // Whiplash (2014)
    359724, // Ford v Ferrari (2019)
    404378, // A Street Cat Named Bob (2016)
    37799, // The Social Network (2010)
    1317288, // Marty Supreme (2026)
  ],
  te: [
    592898, // Jersey (2019)
    610505, // Mallesham (2019)
    1329287, // 35 Chinna Katha Kaadu (2024)
    541487, // Maharshi (2019)
    605153, // Major (2022)
    765718, // Middle Class Melodies (2020)
    55283, // Leader (2010)
    353533, // Srimanthudu (2015)
  ],
  ta: [
    796011, // Sarpatta Parambarai (2021)
    1136423, // Meiyazhagan (2024)
    927342, // Amaran (2024)
    1007074, // Jigarthanda DoubleX (2023)
  ],
  ml: [
    1069945, // Manjummel Boys (2024)
    866440, // 2018 (2023)
    1164370, // Neru (2023)
    1065918, // Kannur Squad (2023)
  ],
  kn: [],
};

const ALL_COMEBACK_SEED_IDS = new Set<number>(
  Object.values(COMEBACK_SEED_IDS_BY_LANG).flat()
);

/**
 * Cleanly typed fallback entry for **The Pursuit of Happyness** (2006, TMDB 1402),
 * used only when the live static catalog does not contain it.
 * Deliberately omits fabricated streaming deep links and unverified image hashes.
 */
export const PURSUIT_OF_HAPPYNESS_FALLBACK: Movie = {
  id: 1402,
  title: "The Pursuit of Happyness",
  original_title: "The Pursuit of Happyness",
  release_date: "2006-12-14",
  year: "2006",
  is_released: true,
  score: "7.9 / 10",
  score_num: 7.9,
  bayesian_quality: 0.785,
  vote_count: 9500,
  runtime: 117,
  lang_code: "en",
  original_language: "en",
  language: "English",
  media_type: "movie",
  genres: ["Drama"],
  genre_ids: [18],
  moods: ["family", "feel-good", "thoughtful"],
  categories: ["comeback", "family", "drama"],
  taste_categories: ["comeback"],
  platforms: [],
  is_dub: false,
  is_dubbed: false,
  is_family_safe: true,
  is_lang_verified: true,
  director: "Gabriele Muccino",
  cast: "Will Smith, Jaden Smith, Thandiwe Newton",
  overview:
    "A struggling salesman takes custody of his young son while fighting through homelessness and an unpaid internship to build a better life from nothing.",
  why: "A defining true-story comeback about grit, fatherhood, and refusing to quit.",
  keywords: ["comeback", "underdog", "second chance", "perseverance", "father son", "true story"],
  entity_id: "the pursuit of happyness::2006",
  audio_langs: ["en"],
  audio_languages: ["en"],
  trailer_url:
    "https://www.youtube.com/results?search_query=The+Pursuit+of+Happyness+2006+trailer",
  actions: [],
  social: {
    badge: "Timeless Comeback Classic",
  },
  classifier: {
    primary_mood: "family",
  },
};

export const COMEBACK_FALLBACK_MOVIES: readonly Movie[] = [PURSUIT_OF_HAPPYNESS_FALLBACK];

const COMEBACK_KEYWORD_RE =
  /(?<!\w)(?:comeback|underdog|second chance|restart(?:ing)?|reclaim(?:ing)?|overcome|against all odds|perseverance|resilience|triumph|from nothing|self-?made|upsc|unpaid internship|homeless|redemption|boxing|boxer|coach|champion|dream big|never give up|rise again|start over|bounce back|failure|failing)(?!\w)/i;

const COMEBACK_BLOCKED_GENRES = new Set(["horror", "slasher"]);
const COMEBACK_BLOCKED_TEXT_RE =
  /(?<!\w)(?:serial killer|zombie|vampire|demon|exorcism|slasher|gore|gory|cannibal|poltergeist|bloodbath|haunted house)(?!\w)/i;

function normalizeLangCode(raw?: string): string {
  const value = String(raw || "").trim().toLowerCase();
  if (!value) return "";
  for (const [code, re] of Object.entries(SHORT_LANG_TOKEN_RES)) {
    if (re.test(value)) return code;
  }
  return value.slice(0, 2);
}

/**
 * Checks whether a movie belongs to one of the active/preferred languages using
 * strict word-boundary token matching (so "te" never matches "better" or "hi" never matches "this").
 */
export function matchesComebackLanguage(movie: Movie, langCode: string): boolean {
  const target = normalizeLangCode(langCode);
  if (!target || target === "al") return true;

  const orig = normalizeLangCode(getOriginalLanguage(movie));
  if (orig === target) return true;

  // Telugu scope also allows Malayalam/Tamil/etc. titles explicitly dubbed into Telugu
  if (target === "te" && isDubbedIntoTelugu(movie)) return true;

  const re = SHORT_LANG_TOKEN_RES[target];
  if (!re) return false;
  if (movie.language && re.test(movie.language)) return true;
  if (movie.lang_code && re.test(movie.lang_code)) return true;
  return false;
}

/**
 * Determines whether a movie qualifies as a COMEBACK pick.
 */
export function isComebackMovie(movie: Movie): boolean {
  if (!movie) return false;
  const yr = Number(movie.year);
  if (!Number.isFinite(yr) || yr < RECSYS_CONTRACT.min_release_year || !movie.is_released) {
    return false;
  }

  const genres = (movie.genres || []).map((g) => g.toLowerCase());
  if (genres.some((g) => COMEBACK_BLOCKED_GENRES.has(g))) return false;

  const blob = [
    movie.title || "",
    movie.overview || "",
    movie.why || "",
    ...(movie.keywords || []),
  ].join(" ");
  if (COMEBACK_BLOCKED_TEXT_RE.test(blob)) return false;

  if (ALL_COMEBACK_SEED_IDS.has(movie.id)) return true;
  if ((movie.taste_categories || []).some((c) => c.toLowerCase() === "comeback")) return true;
  if ((movie.categories || []).some((c) => c.toLowerCase() === "comeback")) return true;

  return genres.includes("drama") && COMEBACK_KEYWORD_RE.test(blob);
}

function defaultComebackSubtitle(langScope: ComebackLangScope, langs: string[]): string {
  if (langScope === "hi") {
    return "Second chances and hard-earned rises — starting with 12th Fail and standout Hindi underdog stories.";
  }
  if (langScope === "en") {
    return "When life knocks you down and you refuse to stay there — from The Pursuit of Happyness to gripping modern climbs.";
  }
  if (langScope === "te") {
    return "Heart-first Telugu stories of starting over, proving doubters wrong, and earning the moment.";
  }
  if (langScope === "ta") {
    return "Raw, unforgettable Tamil comeback dramas built on grit and heart.";
  }
  if (langScope === "ml") {
    return "Grounded Malayalam resilience stories where ordinary people pull off the extraordinary.";
  }
  if (langScope === "kn") {
    return "Inspiring Kannada underdog journeys about persistence and second chances.";
  }
  if (langs.length > 0 && langs.length <= 2) {
    return "Movies for days when you need a reminder that starting over still works — matched to your languages.";
  }
  return "Rise-against-the-odds favorites across your languages — anchored by 12th Fail and The Pursuit of Happyness.";
}

function getTargetLanguages(
  activeLang: ComebackLangScope,
  preferredLanguages?: string[]
): string[] {
  if (activeLang !== "all") {
    return [normalizeLangCode(activeLang)].filter(Boolean);
  }
  const normalized = (preferredLanguages || [])
    .map((l) => normalizeLangCode(l))
    .filter((l) => Boolean(l) && l !== "al");
  return Array.from(new Set(normalized));
}

function getAnchorIdsForScope(activeLang: ComebackLangScope, targetLangs: string[]): number[] {
  if (activeLang === "hi") return [COMEBACK_ANCHOR_IDS.hi];
  if (activeLang === "en") return [COMEBACK_ANCHOR_IDS.en];
  if (activeLang === "all") {
    if (targetLangs.length === 0) {
      return [COMEBACK_ANCHOR_IDS.hi, COMEBACK_ANCHOR_IDS.en];
    }
    const anchors: number[] = [];
    if (targetLangs.includes("hi")) anchors.push(COMEBACK_ANCHOR_IDS.hi);
    if (targetLangs.includes("en")) anchors.push(COMEBACK_ANCHOR_IDS.en);
    return anchors;
  }
  return [];
}

/**
 * Builds the **COMEBACK** Home rail filtered & ranked by the user's active/preferred languages.
 * Never leaks disliked or excluded movies, never emits duplicate IDs, and keeps release year >= 2000.
 */
export function buildComebackRail(
  catalog: Movie[],
  activeLang: ComebackLangScope,
  model: TasteModel,
  opts: BuildComebackRailOptions = {}
): ComebackRailResult {
  const activePlatform = opts.activePlatform ?? "ALL";
  const limit = opts.limit ?? 14;
  const dailyKey = opts.dailyKey ?? tasteDailyKey();
  const targetLangs = getTargetLanguages(activeLang, opts.preferredLanguages);

  // Merge fallback entries only if absent from the live catalog
  const seenIds = new Set<number>(catalog.map((m) => m.id));
  const combinedCatalog: Movie[] = [...catalog];
  for (const fb of COMEBACK_FALLBACK_MOVIES) {
    if (!seenIds.has(fb.id)) {
      combinedCatalog.push(fb);
      seenIds.add(fb.id);
    }
  }

  const anchorIds = getAnchorIdsForScope(activeLang, targetLangs);
  const anchorSet = new Set<number>(anchorIds);

  const scored: Array<{ movie: Movie; score: number }> = [];
  for (const mv of combinedCatalog) {
    if (!isComebackMovie(mv)) continue;
    if (model.negativeIds.has(mv.id) || model.excludedIds.has(mv.id)) continue;

    // Platform filter applies strictly except for metadata-only fallback entries when ALL is selected
    if (activePlatform !== "ALL" && !matchPlatformFilter(mv.platforms, activePlatform)) {
      continue;
    }

    if (targetLangs.length > 0 && !targetLangs.some((code) => matchesComebackLanguage(mv, code))) {
      continue;
    }

    const origLang = normalizeLangCode(getOriginalLanguage(mv));
    const seedList = COMEBACK_SEED_IDS_BY_LANG[origLang] || [];
    const seedIndex = seedList.indexOf(mv.id);
    const seedBoost =
      seedIndex >= 0 ? Math.max(0.12, 0.36 - seedIndex * 0.025) : 0.05;
    const anchorBoost = anchorSet.has(mv.id) ? 0.55 : 0;
    const baseScore = tasteHomeScore(mv, model, dailyKey, {
      preferredPlatform: activePlatform,
    });

    scored.push({
      movie: mv,
      score: baseScore + seedBoost + anchorBoost,
    });
  }

  // Always place guaranteed anchors at the front (in canonical order) when eligible
  const byId = new Map<number, Movie>(scored.map((s) => [s.movie.id, s.movie]));
  const pickedAnchors: Movie[] = [];
  for (const aid of anchorIds) {
    const m = byId.get(aid);
    if (m) pickedAnchors.push(m);
  }

  const remainingScored = scored.filter((s) => !anchorSet.has(s.movie.id));
  const remainingPicked = calibratedMmr(
    remainingScored,
    Math.max(0, limit - pickedAnchors.length),
    {
      maxPerDirector: RECSYS_CONTRACT.surface_configs.home.max_per_director,
    }
  );

  const movies = [...pickedAnchors, ...remainingPicked].slice(0, limit);
  const langLabel =
    activeLang === "all"
      ? "Across Your Languages"
      : activeLang === "te"
        ? "Telugu"
        : activeLang === "hi"
          ? "Hindi"
          : activeLang === "en"
            ? "English"
            : activeLang === "ta"
              ? "Tamil"
              : activeLang === "ml"
                ? "Malayalam"
                : "Kannada";

  return {
    id: "comeback",
    title: "COMEBACK",
    eyebrow: `Rise Against the Odds · ${langLabel}`,
    subtitle: opts.nlgSubtitle || defaultComebackSubtitle(activeLang, targetLangs),
    movies,
  };
}
