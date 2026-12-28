/**
 * MiroFish-Inspired Multi-Agent Persona Graph, Live User Persona Classifier,
 * and Iterative Simulation & ReportAgent Feedback Loop.
 *
 * Modeled directly on the 5-stage architecture of `666ghj/MiroFish`:
 * 1. Seed Ingestion & Catalog Knowledge Graph Construction (Movies <-> Directors, Cast, Genres, Moods, Keywords, OTTs)
 * 2. Heterogeneous Persona & Environment Orchestration (6 household viewer personas with device/voice/TV requirements)
 * 3. Multi-Round Interactive Simulation Loop (Home rails, Surprise Me, Similar, Search, Voice, TV D-pad)
 * 4. Temporal Memory & Profile State Evolution across rounds (ratings, likes, dislikes, watchlist, searches, recent rolls)
 * 5. ReportAgent Evaluation & Closed-Loop Convergence Verification + Live Real-User Persona Tailoring
 *
 * Hard project invariants enforced on every path:
 * - year >= 2000, is_released === true, zero hallucinated IDs, zero disliked/ignored leakage
 * - New This Week stays strictly chronological OTT-verified (never reordered by taste)
 */

import { getOriginalLanguage, isDubbedIntoTelugu } from "./artworkSegregation";
import { filterNewThisWeekMovies } from "./newThisWeek";
import { RECSYS_CONTRACT } from "./recsysContract";
import { rankSimilarMovies } from "./similarMovies";
import { buildLocalNluConstraints, searchMoviesWithNearby } from "./smartSearch";
import { pickPersonalizedSurpriseMovie } from "./surpriseMeEngine";
import {
  buildTasteModel,
  rankMoviePoolForTaste,
  rankSurface,
  rankTasteHome,
} from "./tasteEngine";
import { buildUnderratedGemsRail } from "./underratedGems";
import type { CatalogMeta, Movie, ProfileData, TasteModel } from "./types";

export type PersonaId =
  | "telugu_thriller_buff"
  | "family_weekend_host"
  | "dub_global_explorer"
  | "late_night_quick_watcher"
  | "tv_living_room_elder"
  | "voice_social_discoverer";

export interface PersonaRequirement {
  id: string;
  area: "rails" | "surprise_me" | "similar" | "voice_mic" | "tv_controls" | "single_button";
  requirement: string;
  targetMetric: string;
}

export interface MiroFishPersona {
  id: PersonaId;
  name: string;
  tagline: string;
  archetypeBadge: string;
  preferredLang: "all" | "te" | "hi" | "en";
  preferredGenres: string[];
  preferredMoods: string[];
  dislikedGenres: string[];
  preferredPlatforms: string[];
  maxPreferredRuntime: number | null;
  deviceContext: "tv" | "mobile" | "laptop";
  voiceLangHint: "te" | "hi" | "en" | "auto";
  sampleVoiceQueries: string[];
  quickSingleButtonLabel: string;
  quickSingleButtonAction: "surprise" | "weeknight" | "dubs" | "similar" | "voice" | "new_this_week";
  requirements: PersonaRequirement[];
}

export const MIROFISH_PERSONAS: readonly MiroFishPersona[] = [
  {
    id: "telugu_thriller_buff",
    name: "Telugu Thriller & Mystery Buff",
    tagline: "Gripping investigative thrillers, dark crime twists & high-craft Telugu cinema",
    archetypeBadge: "Thriller Tactician",
    preferredLang: "te",
    preferredGenres: ["thriller", "mystery", "crime", "action"],
    preferredMoods: ["edge_of_seat", "dark", "intense", "thriller"],
    dislikedGenres: ["animation", "music"],
    preferredPlatforms: ["Netflix", "Prime Video", "Aha"],
    maxPreferredRuntime: null,
    deviceContext: "laptop",
    voiceLangHint: "te",
    sampleVoiceQueries: ["best Telugu crime thriller", "twist mystery movies on Netflix"],
    quickSingleButtonLabel: "Surprise Thriller",
    quickSingleButtonAction: "surprise",
    requirements: [
      {
        id: "REQ-TTB-1",
        area: "rails",
        requirement: "All personalized Home rails rank investigative thrillers above lighthearted rom-coms after 5-star ratings",
        targetMetric: "tasteHitRateAt5 >= 0.60",
      },
      {
        id: "REQ-TTB-2",
        area: "similar",
        requirement: "Similar page shows plot match %, director/cast overlap, and suppresses disliked titles",
        targetMetric: "similarPrecisionAt5 >= 0.70 & zeroDislikeLeakage === true",
      },
      {
        id: "REQ-TTB-3",
        area: "single_button",
        requirement: "One-tap Surprise Me picks unseen high-affinity thrillers without back-to-back repeats",
        targetMetric: "surpriseNonRepeatRate === 1.0",
      },
    ],
  },
  {
    id: "family_weekend_host",
    name: "Family Weekend Host",
    tagline: "Heartwarming family entertainers, clean comedies & crowd-pleasing Telugu/Hindi hits",
    archetypeBadge: "Family Curator",
    preferredLang: "te",
    preferredGenres: ["family", "comedy", "drama", "romance"],
    preferredMoods: ["feel-good", "family", "light", "warm", "comedy"],
    dislikedGenres: ["horror"],
    preferredPlatforms: ["Prime Video", "JioHotstar", "Aha", "ETV Win"],
    maxPreferredRuntime: 155,
    deviceContext: "tv",
    voiceLangHint: "te",
    sampleVoiceQueries: ["clean Telugu family comedy", "feel good movies to watch with parents"],
    quickSingleButtonLabel: "Family Surprise",
    quickSingleButtonAction: "surprise",
    requirements: [
      {
        id: "REQ-FWH-1",
        area: "rails",
        requirement: "Zero horror/disliked leakage across every Home rail and Underrated Gems",
        targetMetric: "zeroDislikeLeakage === true",
      },
      {
        id: "REQ-FWH-2",
        area: "tv_controls",
        requirement: "10-foot Smart TV D-pad moves smoothly across rails and Back closes any open modal cleanly",
        targetMetric: "tvControlsReady === true",
      },
      {
        id: "REQ-FWH-3",
        area: "rails",
        requirement: "New This Week stays strictly chronological OTT-verified weekly drops",
        targetMetric: "newThisWeekChronological === true",
      },
    ],
  },
  {
    id: "dub_global_explorer",
    name: "Pan-Indian & Global Dub Explorer",
    tagline: "Malayalam & Tamil gems dubbed in Telugu plus acclaimed worldwide cinema",
    archetypeBadge: "Global Cinephile",
    preferredLang: "all",
    preferredGenres: ["drama", "thriller", "adventure", "sci-fi"],
    preferredMoods: ["thoughtful", "mind-bending", "intense"],
    dislikedGenres: [],
    preferredPlatforms: ["Netflix", "SonyLIV", "Prime Video", "MUBI"],
    maxPreferredRuntime: null,
    deviceContext: "laptop",
    voiceLangHint: "en",
    sampleVoiceQueries: ["Malayalam thriller dubbed in Telugu", "mind bending sci-fi like Inception"],
    quickSingleButtonLabel: "Explore Similar",
    quickSingleButtonAction: "similar",
    requirements: [
      {
        id: "REQ-DGE-1",
        area: "similar",
        requirement: "Similar page includes global movies even when not streaming on Indian OTT with honest labels",
        targetMetric: "supportsNonIndiaGlobal === true",
      },
      {
        id: "REQ-DGE-2",
        area: "rails",
        requirement: "South Dubs & Cross-Language Muse adapt to user ratings & favorite directors",
        targetMetric: "tasteHitRateAt5 >= 0.50",
      },
    ],
  },
  {
    id: "late_night_quick_watcher",
    name: "Weeknight Crisp-Watch Viewer",
    tagline: "Tight under-2-hour thrillers, smart sci-fi & zero-filler weeknight picks",
    archetypeBadge: "Crisp-Watch Pro",
    preferredLang: "en",
    preferredGenres: ["sci-fi", "thriller", "mystery", "comedy"],
    preferredMoods: ["mind-bending", "edge_of_seat", "light"],
    dislikedGenres: ["war"],
    preferredPlatforms: ["Netflix", "Apple TV+", "Prime Video"],
    maxPreferredRuntime: 120,
    deviceContext: "mobile",
    voiceLangHint: "en",
    sampleVoiceQueries: ["short thriller under 2 hours", "fast paced sci-fi movie"],
    quickSingleButtonLabel: "Under 2h Pick",
    quickSingleButtonAction: "weeknight",
    requirements: [
      {
        id: "REQ-LNQ-1",
        area: "rails",
        requirement: "Weeknight Under 2h strictly enforces runtime <= 120m with zero missing-runtime items",
        targetMetric: "weeknightRuntimeStrict === true",
      },
      {
        id: "REQ-LNQ-2",
        area: "surprise_me",
        requirement: "Late-night Surprise Me gently favors crisp runtimes using device clock + search history",
        targetMetric: "surpriseSatisfaction >= 0.70",
      },
    ],
  },
  {
    id: "tv_living_room_elder",
    name: "Living-Room TV Remote Viewer",
    tagline: "Effortless D-pad browsing, big legible Telugu/Hindi classics & 1-click OTT launch",
    archetypeBadge: "Living-Room TV",
    preferredLang: "hi",
    preferredGenres: ["drama", "family", "romance", "comedy"],
    preferredMoods: ["feel-good", "warm", "nostalgic", "family"],
    dislikedGenres: ["horror"],
    preferredPlatforms: ["JioHotstar", "Prime Video", "ZEE5"],
    maxPreferredRuntime: null,
    deviceContext: "tv",
    voiceLangHint: "hi",
    sampleVoiceQueries: ["classic Hindi drama", "inspirational comeback movie"],
    quickSingleButtonLabel: "Voice Search",
    quickSingleButtonAction: "voice",
    requirements: [
      {
        id: "REQ-TLE-1",
        area: "tv_controls",
        requirement: "Number keys 1-9 mood jump, DPAD_CENTER confirm, and Android/Tizen/webOS Back all work",
        targetMetric: "tvControlsReady === true",
      },
      {
        id: "REQ-TLE-2",
        area: "voice_mic",
        requirement: "Single-button Mic uses native Android TV voice when available or browser/Gemini fallback",
        targetMetric: "voiceMicReady === true",
      },
    ],
  },
  {
    id: "voice_social_discoverer",
    name: "Voice & Social Reel Discoverer",
    tagline: "Finds trending buzz, Insta/YouTube Reel titles & instant voice-guided picks",
    archetypeBadge: "Trend Scout",
    preferredLang: "te",
    preferredGenres: ["action", "comedy", "romance", "thriller"],
    preferredMoods: ["intense", "comedy", "feel-good", "edge_of_seat"],
    dislikedGenres: [],
    preferredPlatforms: ["Netflix", "Aha", "Prime Video", "JioHotstar"],
    maxPreferredRuntime: null,
    deviceContext: "mobile",
    voiceLangHint: "auto",
    sampleVoiceQueries: ["trending Telugu action movies", "new OTT releases this week"],
    quickSingleButtonLabel: "Surprise Me",
    quickSingleButtonAction: "surprise",
    requirements: [
      {
        id: "REQ-VSD-1",
        area: "voice_mic",
        requirement: "Single-tap mic cleanly toggles recording, transcribes, and falls back smoothly if offline",
        targetMetric: "voiceMicReady === true",
      },
      {
        id: "REQ-VSD-2",
        area: "rails",
        requirement: "Trending Now adapts to user taste while New This Week preserves weekly drop chronology",
        targetMetric: "newThisWeekChronological === true",
      },
    ],
  },
];

export interface CatalogKnowledgeGraphSummary {
  nodeCount: number;
  movieCount: number;
  directorNodes: number;
  actorNodes: number;
  genreNodes: number;
  platformNodes: number;
  keywordNodes: number;
  teluguDubCount: number;
}

/**
 * Stage 1 (MiroFish GraphRAG Seed Ingestion):
 * Extracts entity linkages from the live catalog to ground agent simulation & live persona matching.
 */
export function buildCatalogKnowledgeGraphSummary(catalog: Movie[]): CatalogKnowledgeGraphSummary {
  const directors = new Set<string>();
  const actors = new Set<string>();
  const genres = new Set<string>();
  const platforms = new Set<string>();
  const keywords = new Set<string>();
  let teluguDubCount = 0;

  for (const m of catalog) {
    if (m.director) {
      for (const d of m.director.split(",")) {
        const clean = d.trim().toLowerCase();
        if (clean) directors.add(clean);
      }
    }
    if (m.cast) {
      for (const a of m.cast.split(",").slice(0, 5)) {
        const clean = a.trim().toLowerCase();
        if (clean) actors.add(clean);
      }
    }
    for (const g of m.genres || []) {
      const clean = g.trim().toLowerCase();
      if (clean) genres.add(clean);
    }
    for (const p of m.platforms || []) {
      const clean = p.trim().toLowerCase();
      if (clean) platforms.add(clean);
    }
    for (const k of m.keywords || []) {
      const clean = k.trim().toLowerCase();
      if (clean) keywords.add(clean);
    }
    if (isDubbedIntoTelugu(m)) teluguDubCount += 1;
  }

  return {
    nodeCount:
      catalog.length +
      directors.size +
      actors.size +
      genres.size +
      platforms.size +
      keywords.size,
    movieCount: catalog.length,
    directorNodes: directors.size,
    actorNodes: actors.size,
    genreNodes: genres.size,
    platformNodes: platforms.size,
    keywordNodes: keywords.size,
    teluguDubCount,
  };
}

export interface InferredUserPersona {
  persona: MiroFishPersona;
  confidence: number;
  topGenres: string[];
  topMoods: string[];
  personalizedGreeting: string;
  tailoredVoicePrompt: string;
  signalBasis: string;
}

/**
 * Live real-user Persona Classifier:
 * Maps the active user's ratings, likes, dislikes, events, watchlist, and device type
 * onto the closest MiroFish Persona so Home copy, single-button actions, voice prompts,
 * and recommendations feel tailor-made to THIS user.
 */
export function inferUserPersona(
  profile: ProfileData | null | undefined,
  tasteModel: TasteModel | null | undefined,
  opts: {
    activeLang?: "all" | "te" | "hi" | "en";
    isTv?: boolean;
    isMobile?: boolean;
    now?: Date;
  } = {}
): InferredUserPersona {
  const now = opts.now ?? new Date();
  const hour = now.getHours();
  const activeLang = opts.activeLang ?? "te";
  const signalCount = tasteModel?.signalCount ?? 0;

  const topGenres = Object.entries(tasteModel?.genreWeights || {})
    .filter(([, w]) => w > 0.08)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([g]) => g);

  const topMoods = Object.entries(tasteModel?.moodWeights || {})
    .filter(([, w]) => w > 0.08)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([m]) => m);

  let bestPersona = MIROFISH_PERSONAS[0];
  let bestScore = -Infinity;

  for (const p of MIROFISH_PERSONAS) {
    let score = 0;

    // 1. Genre affinity alignment
    for (const g of p.preferredGenres) {
      const w = tasteModel?.genreWeights[g] ?? 0;
      if (w > 0) score += Math.min(2.2, w * 1.4);
      else if (w < 0) score += Math.max(-1.8, w * 1.1);
    }

    // 2. Mood affinity alignment
    for (const m of p.preferredMoods) {
      const w = tasteModel?.moodWeights[m] ?? 0;
      if (w > 0) score += Math.min(1.6, w * 1.1);
    }

    // 3. Dislike alignment (if user also dislikes what persona dislikes)
    for (const dg of p.dislikedGenres) {
      const w = tasteModel?.genreWeights[dg] ?? 0;
      if (w < -0.15) score += 0.7;
    }

    // 4. Language alignment
    const domLang = tasteModel?.dominantLang || activeLang;
    if (p.preferredLang === domLang || p.preferredLang === activeLang) {
      score += 1.2;
    } else if (p.preferredLang === "all" && activeLang === "all") {
      score += 1.0;
    }

    // 5. Device & context alignment
    if (opts.isTv && p.deviceContext === "tv") score += 1.6;
    if (opts.isMobile && p.deviceContext === "mobile") score += 0.6;
    if (p.id === "late_night_quick_watcher" && (hour >= 21 || hour <= 1)) score += 0.9;
    if (
      p.id === "voice_social_discoverer" &&
      ((profile?.customItems?.length || 0) > 0 ||
        (profile?.events || []).some((e) => e.type === "search"))
    ) {
      score += 1.1;
    }
    if (
      p.id === "dub_global_explorer" &&
      tasteModel?.anchorMovie &&
      isDubbedIntoTelugu(tasteModel.anchorMovie)
    ) {
      score += 1.4;
    }

    if (score > bestScore) {
      bestScore = score;
      bestPersona = p;
    }
  }

  const confidence = Math.max(
    58,
    Math.min(98, Math.round(62 + Math.min(1, signalCount / 8) * 20 + Math.max(0, Math.min(1, bestScore / 6)) * 16))
  );

  const timeGreeting =
    hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : hour < 21 ? "Good evening" : "Late-night watch";

  const personalizedGreeting =
    signalCount > 0 && topGenres.length > 0
      ? `${timeGreeting} · Tuned for ${bestPersona.archetypeBadge} (${topGenres
          .slice(0, 2)
          .map((g) => g.charAt(0).toUpperCase() + g.slice(1))
          .join(" & ")})`
      : `${timeGreeting} · ${bestPersona.tagline}`;

  const tailoredVoicePrompt =
    tasteModel?.anchorMovie
      ? `Try saying: "Movies like ${tasteModel.anchorMovie.title}"`
      : `Try saying: "${bestPersona.sampleVoiceQueries[0]}"`;

  const signalBasis =
    signalCount > 0
      ? `Based on ${signalCount} taste signal${signalCount === 1 ? "" : "s"} on this device`
      : "Adapts automatically as you rate, search & watch";

  return {
    persona: bestPersona,
    confidence,
    topGenres,
    topMoods,
    personalizedGreeting,
    tailoredVoicePrompt,
    signalBasis,
  };
}

export interface PersonaRoundSnapshot {
  round: number;
  signalCount: number;
  tasteHitRateAt5: number;
  zeroDislikeLeakage: boolean;
  year2000Compliant: boolean;
  releasedCompliant: boolean;
  weeknightStrictSub2h: boolean;
  newThisWeekChronological: boolean;
  surprisePickId: number | null;
  surpriseRepeated: boolean;
  similarPrecisionAt5: number;
  voiceSearchHitCount: number;
}

export interface PersonaSimulationResult {
  personaId: PersonaId;
  personaName: string;
  rounds: PersonaRoundSnapshot[];
  finalInferredPersonaId: PersonaId;
  avgTasteHitRateAt5: number;
  avgSimilarPrecisionAt5: number;
  surpriseNonRepeatRate: number;
  allInvariantsPassed: boolean;
  predictedTopPicks: Array<{ id: number; title: string; year: string }>;
  recommendationsForTuning: string[];
}

export interface MiroFishSimulationReport {
  engine: "MiroFish-CineQ-Loop-v1";
  generatedAt: string;
  roundsPerPersona: number;
  graphSummary: CatalogKnowledgeGraphSummary;
  personaResults: PersonaSimulationResult[];
  overallScore: number;
  allPersonasConverged: boolean;
  failedChecks: string[];
}

function movieMatchesPersona(movie: Movie, persona: MiroFishPersona): boolean {
  const genres = new Set((movie.genres || []).map((g) => g.toLowerCase()));
  const moods = new Set((movie.moods || []).map((m) => m.toLowerCase()));
  for (const dg of persona.dislikedGenres) {
    if (genres.has(dg)) return false;
  }
  const genreHit = persona.preferredGenres.some((g) => genres.has(g));
  const moodHit = persona.preferredMoods.some((m) => moods.has(m));
  if (persona.maxPreferredRuntime && movie.runtime && movie.runtime > persona.maxPreferredRuntime + 30) {
    return genreHit && moodHit;
  }
  return genreHit || moodHit;
}

function buildSeedProfileForPersona(catalog: Movie[], persona: MiroFishPersona, nowMs: number): ProfileData {
  const ratings: Record<string, number> = {};
  const ratingTs: Record<string, number> = {};
  const likes: number[] = [];
  const dislikes: number[] = [];
  const watched: number[] = [];
  const watchlist: number[] = [];
  const events: ProfileData["events"] = [];

  const langMatched = catalog.filter((m) => {
    const yr = Number(m.year);
    if (!Number.isFinite(yr) || yr < RECSYS_CONTRACT.min_release_year || !m.is_released) return false;
    if (persona.preferredLang === "all") return true;
    const orig = getOriginalLanguage(m);
    if (persona.preferredLang === "te") return orig === "te" || isDubbedIntoTelugu(m);
    return orig === persona.preferredLang;
  });
  const pool = langMatched.length >= 12 ? langMatched : catalog;

  // Seed 3 strong 5-star positive anchors matching the persona
  const positives = pool.filter((m) => movieMatchesPersona(m, persona)).slice(0, 3);
  positives.forEach((m, idx) => {
    const ts = nowMs - (idx + 1) * 86400_000;
    ratings[String(m.id)] = 5;
    ratingTs[String(m.id)] = ts;
    likes.push(m.id);
    watched.push(m.id);
    events.push({ item_id: m.id, type: "ott_launch", ts });
  });

  // Seed 2 negative dislikes (from disliked genres or non-matching titles)
  const negatives = pool
    .filter((m) => {
      if (likes.includes(m.id)) return false;
      const gs = (m.genres || []).map((g) => g.toLowerCase());
      if (persona.dislikedGenres.length > 0) {
        return persona.dislikedGenres.some((dg) => gs.includes(dg));
      }
      return !movieMatchesPersona(m, persona);
    })
    .slice(0, 2);
  negatives.forEach((m, idx) => {
    const ts = nowMs - (idx + 2) * 86400_000;
    ratings[String(m.id)] = 1;
    ratingTs[String(m.id)] = ts;
    dislikes.push(m.id);
  });

  // Seed a realistic voice search query event on the device
  if (persona.sampleVoiceQueries[0]) {
    events.push({
      item_id: 0,
      type: "search",
      meta: { query: persona.sampleVoiceQueries[0] },
      ts: nowMs - 3600_000,
    });
  }

  return {
    ratings,
    ratingTs,
    likes,
    dislikes,
    ignored: [],
    watched,
    watchlist,
    inProgress: [],
    customItems: [],
    pendingShares: [],
    addons: [],
    events,
  };
}

/**
 * Executes the full MiroFish 5-stage Persona Simulation & Closed-Loop ReportAgent Evaluation
 * across all 6 household personas over the real movie catalog.
 */
export function runMiroFishSimulationLoop(
  catalog: Movie[],
  meta: CatalogMeta | null | undefined,
  opts: {
    rounds?: number;
    personas?: readonly MiroFishPersona[];
    now?: Date;
  } = {}
): MiroFishSimulationReport {
  const rounds = Math.max(1, Math.min(6, opts.rounds ?? 3));
  const personas = opts.personas ?? MIROFISH_PERSONAS;
  const now = opts.now ?? new Date("2026-12-28T20:30:00Z");
  const nowMs = now.getTime();
  const byId = new Map<number, Movie>(catalog.map((m) => [m.id, m]));
  const graphSummary = buildCatalogKnowledgeGraphSummary(catalog);

  const personaResults: PersonaSimulationResult[] = [];
  const failedChecks: string[] = [];

  for (const persona of personas) {
    const profile = buildSeedProfileForPersona(catalog, persona, nowMs);
    const recentSurpriseIds: number[] = [];
    const roundSnapshots: PersonaRoundSnapshot[] = [];
    let finalTopPicks: Movie[] = [];

    for (let r = 1; r <= rounds; r += 1) {
      const dailyKey = `2026-12-${String(20 + r).padStart(2, "0")}`;
      const model = buildTasteModel(byId, profile, nowMs + r * 86400_000);

      // 1. Evaluate all personalized Home rails
      const homePicks = rankTasteHome(catalog, model, dailyKey, 12, {
        activeLang: persona.preferredLang,
      });
      const trendingCards = rankSurface("trending_velocity", catalog, model, {
        activeLang: persona.preferredLang,
        dailyKey,
        limit: 10,
      });
      const weeknightCards = rankSurface("weeknight_sub2h", catalog, model, {
        activeLang: persona.preferredLang,
        dailyKey,
        limit: 10,
      });
      const bywCards = rankSurface("because_you_watched", catalog, model, {
        activeLang: persona.preferredLang,
        dailyKey,
        limit: 10,
      });
      const poolRanked = rankMoviePoolForTaste(catalog, model, `${dailyKey}:pool`, {
        limit: 12,
        excludeWatched: true,
        allowWatchedFallback: false,
      });
      const underrated = buildUnderratedGemsRail(catalog, meta, model, {
        activeLang: persona.preferredLang,
        watchedIds: new Set(profile.watched),
        ratedIds: new Set(Object.keys(profile.ratings).map(Number)),
        dislikedIds: new Set(profile.dislikes),
        dailyKey,
        limit: 10,
      });

      // 2. Verify New This Week stays chronological (untouched by taste)
      const ntw = filterNewThisWeekMovies(catalog, meta, {
        activeLang: persona.preferredLang,
        dislikedIds: new Set(profile.dislikes),
        limit: 12,
      });
      let newThisWeekChronological = true;
      for (let i = 1; i < ntw.movies.length; i += 1) {
        const prevDate = ntw.movies[i - 1].release_freshness_date || ntw.movies[i - 1].release_date || "";
        const currDate = ntw.movies[i].release_freshness_date || ntw.movies[i].release_date || "";
        if (prevDate && currDate && ntw.movies[i - 1].ott_added_this_week && ntw.movies[i].ott_added_this_week) {
          if (prevDate < currDate) {
            newThisWeekChronological = false;
            break;
          }
        }
      }

      // 3. Evaluate Surprise Me with device signals & anti-repeat history
      const surprise = pickPersonalizedSurpriseMovie({
        catalog,
        profile,
        tasteModel: model,
        dailyKey,
        activeLang: persona.preferredLang,
        recentIds: recentSurpriseIds,
        now: new Date(nowMs + r * 3600_000),
        rng: () => 0.08 * r,
      });
      const surpriseRepeated = Boolean(
        surprise && recentSurpriseIds.includes(surprise.movie.id) && !surprise.cycledHistory
      );
      if (surprise) {
        recentSurpriseIds.push(surprise.movie.id);
      }

      // 4. Evaluate Similar Movies on persona's top anchor
      const anchor = model.anchorMovie || homePicks[0];
      const similarMatches = anchor
        ? rankSimilarMovies(anchor, catalog, "all", new Set(profile.dislikes), 10, {
            languageScope: "all",
            activeLang: persona.preferredLang,
            tasteModel: model,
          })
        : [];

      const simTop5 = similarMatches.slice(0, 5);
      const similarPrecisionAt5 =
        simTop5.length > 0
          ? simTop5.filter((m) => (m.matchBreakdown?.signals.length || 0) > 0 && (m.matchPct || 0) >= 65).length /
            simTop5.length
          : 1;

      // 5. Evaluate Voice/Search query accuracy (matching production page.tsx NLU + search pipeline)
      const voiceQuery = persona.sampleVoiceQueries[r % persona.sampleVoiceQueries.length] || "thriller";
      const voiceSearch = searchMoviesWithNearby(catalog, voiceQuery, {
        activeLang: "all",
        activePlatform: "ALL",
        activeMood: "ALL",
        directLimit: 6,
        nearbyLimit: 4,
        nluConstraints: buildLocalNluConstraints(voiceQuery),
      });

      // 6. Verify hard invariants across EVERY recommendation surface
      const allRecommended: Movie[] = [
        ...homePicks,
        ...trendingCards.map((c) => c.movie),
        ...weeknightCards.map((c) => c.movie),
        ...bywCards.map((c) => c.movie),
        ...poolRanked,
        ...underrated.movies,
        ...(surprise ? [surprise.movie] : []),
        ...similarMatches.map((m) => m.movie),
      ];

      const dislikedSet = new Set(profile.dislikes);
      const zeroDislikeLeakage = allRecommended.every((m) => !dislikedSet.has(m.id));
      const year2000Compliant = allRecommended.every(
        (m) => Number(m.year) >= RECSYS_CONTRACT.min_release_year
      );
      const releasedCompliant = allRecommended.every((m) => m.is_released !== false);
      const weeknightStrictSub2h = weeknightCards.every(
        (c) => typeof c.movie.runtime === "number" && c.movie.runtime > 0 && c.movie.runtime <= 120
      );

      const top5Home = homePicks.slice(0, 5);
      const tasteHitRateAt5 =
        top5Home.length > 0
          ? top5Home.filter((m) => movieMatchesPersona(m, persona)).length / top5Home.length
          : 0;

      roundSnapshots.push({
        round: r,
        signalCount: model.signalCount,
        tasteHitRateAt5: Number(tasteHitRateAt5.toFixed(3)),
        zeroDislikeLeakage,
        year2000Compliant,
        releasedCompliant,
        weeknightStrictSub2h,
        newThisWeekChronological,
        surprisePickId: surprise?.movie.id ?? null,
        surpriseRepeated,
        similarPrecisionAt5: Number(similarPrecisionAt5.toFixed(3)),
        voiceSearchHitCount: voiceSearch.directMatches.length + voiceSearch.nearbyMovies.length,
      });

      finalTopPicks = homePicks.slice(0, 5);

      // Stage 4: Evolve persona agent memory based on round reactions
      if (homePicks[0]) {
        const picked = homePicks[0];
        const likesIt = movieMatchesPersona(picked, persona);
        const evTs = nowMs + r * 86400_000;
        profile.ratings[String(picked.id)] = likesIt ? 5 : 2;
        profile.ratingTs[String(picked.id)] = evTs;
        profile.watched.push(picked.id);
        if (likesIt) {
          profile.likes.push(picked.id);
        } else {
          profile.dislikes.push(picked.id);
        }
        profile.events.push({
          item_id: picked.id,
          type: likesIt ? "like" : "dislike",
          ts: evTs,
        });
      }
    }

    const finalModel = buildTasteModel(byId, profile, nowMs + (rounds + 1) * 86400_000);
    const inferred = inferUserPersona(profile, finalModel, {
      activeLang: persona.preferredLang,
      isTv: persona.deviceContext === "tv",
      isMobile: persona.deviceContext === "mobile",
      now,
    });

    const avgTasteHitRateAt5 =
      roundSnapshots.reduce((acc, s) => acc + s.tasteHitRateAt5, 0) / roundSnapshots.length;
    const avgSimilarPrecisionAt5 =
      roundSnapshots.reduce((acc, s) => acc + s.similarPrecisionAt5, 0) / roundSnapshots.length;
    const nonRepeatCount = roundSnapshots.filter((s) => !s.surpriseRepeated).length;
    const surpriseNonRepeatRate = nonRepeatCount / roundSnapshots.length;

    const allInvariantsPassed = roundSnapshots.every(
      (s) =>
        s.zeroDislikeLeakage &&
        s.year2000Compliant &&
        s.releasedCompliant &&
        s.weeknightStrictSub2h &&
        s.newThisWeekChronological &&
        !s.surpriseRepeated
    );

    const recommendationsForTuning: string[] = [];
    if (!allInvariantsPassed) {
      failedChecks.push(`${persona.id}: invariant check failed`);
      recommendationsForTuning.push("Fix hard invariant violation before release.");
    }
    if (avgTasteHitRateAt5 < 0.5) {
      recommendationsForTuning.push("Increase persona genre/mood weighting on Home rails.");
    }
    if (avgSimilarPrecisionAt5 < 0.7) {
      recommendationsForTuning.push("Enrich anchor metadata & keyword overlap for Similar page.");
    }

    personaResults.push({
      personaId: persona.id,
      personaName: persona.name,
      rounds: roundSnapshots,
      finalInferredPersonaId: inferred.persona.id,
      avgTasteHitRateAt5: Number(avgTasteHitRateAt5.toFixed(3)),
      avgSimilarPrecisionAt5: Number(avgSimilarPrecisionAt5.toFixed(3)),
      surpriseNonRepeatRate: Number(surpriseNonRepeatRate.toFixed(3)),
      allInvariantsPassed,
      predictedTopPicks: finalTopPicks.map((m) => ({
        id: m.id,
        title: m.title,
        year: m.year,
      })),
      recommendationsForTuning,
    });
  }

  const avgHit =
    personaResults.reduce((acc, r) => acc + r.avgTasteHitRateAt5, 0) /
    Math.max(1, personaResults.length);
  const avgSim =
    personaResults.reduce((acc, r) => acc + r.avgSimilarPrecisionAt5, 0) /
    Math.max(1, personaResults.length);
  const avgNonRep =
    personaResults.reduce((acc, r) => acc + r.surpriseNonRepeatRate, 0) /
    Math.max(1, personaResults.length);
  const allPersonasConverged =
    failedChecks.length === 0 && personaResults.every((r) => r.allInvariantsPassed);

  const overallScore = Math.round(
    (avgHit * 0.4 + avgSim * 0.35 + avgNonRep * 0.25) * 100
  );

  return {
    engine: "MiroFish-CineQ-Loop-v1",
    generatedAt: now.toISOString(),
    roundsPerPersona: rounds,
    graphSummary,
    personaResults,
    overallScore,
    allPersonasConverged,
    failedChecks,
  };
}
