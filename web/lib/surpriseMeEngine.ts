/**
 * Personalized "Surprise Me" Engine — grounded in all device-collected user signals.
 *
 * Uses:
 * - Ratings + recency timestamps (`ratings`, `ratingTs`)
 * - Likes, dislikes, ignored, watched, watchlist, in-progress OTT launches
 * - Device interaction ring buffer (`events`: `movie_open`, `search`, `ott_launch`, `watchlist`)
 * - Locally shared / saved custom items (`customItems` + optional local share history)
 * - Device local clock (gently favors crisp <= 145m pacing on weeknights / late nights)
 * - Per-profile non-repeating recent-rolls ring buffer in `localStorage`
 *   (stores ONLY non-secret movie IDs + timestamps; never secrets/tokens)
 *
 * Hard invariants:
 * - Strictly release year >= 2000 and is_released === true
 * - Zero disliked, ignored, watched, or already-rated movie leakage
 * - Temperature-calibrated top-K weighted sampling so consecutive taps stay accurate AND fresh
 */

import { matchesLanguageSelection } from "./artworkSegregation";
import { getCatalogFastIndex, type PrecomputedMovieEntry } from "./catalogIndex";
import {
  computeConnectedOttBonus,
  computeLanguageInversePopularityNovelty,
} from "./nextWatchPredictor";
import { assessIndianOttAvailability } from "./outlierDetector";
import { matchPlatformFilter, normalizeOttKey } from "./ottPlatforms";
import { RECSYS_CONTRACT } from "./recsysContract";
import {
  buildTasteModel,
  tasteDailyKey,
  tasteHomeScore,
} from "./tasteEngine";
import type { Movie, ProfileData, TasteModel } from "./types";

const SURPRISE_HISTORY_PREFIX = "ht_surprise_history_v1_";
const SHARE_HISTORY_PREFIX = "ht_share_history_v1_";
const MAX_HISTORY_ENTRIES = 24;

export interface SurpriseHistoryEntry {
  movieId: number;
  ts: number;
}

export interface SurprisePickResult {
  movie: Movie;
  reason: string;
  matchPct: number;
  signalsUsed: string[];
  candidatePoolSize: number;
  cycledHistory: boolean;
}

export interface SurpriseMeOptions {
  catalog: Movie[];
  profile: ProfileData | null | undefined;
  profileId?: string;
  tasteModel?: TasteModel | null;
  dailyKey?: string;
  activeLang?: "all" | "te" | "hi" | "en";
  activePlatform?: string;
  activeMood?: string;
  /** Optional user-connected Indian OTT subscriptions for gentle availability boosting. */
  connectedOtts?: string[];
  /** Optional explicit recent IDs (for deterministic tests / SSR). Falls back to device localStorage. */
  recentIds?: number[];
  /** Optional shared movie IDs from device share history (for deterministic tests). */
  sharedMovieIds?: number[];
  /** Optional current clock (for deterministic tests). */
  now?: Date;
  /** Optional RNG returning [0, 1) (for deterministic tests). */
  rng?: () => number;
}

function safeLocalStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Private browsing or blocked storage
  }
  return null;
}

export function loadSurpriseHistory(profileId: string): SurpriseHistoryEntry[] {
  const storage = safeLocalStorage();
  if (!storage || !profileId) return [];
  try {
    const raw = storage.getItem(`${SURPRISE_HISTORY_PREFIX}${profileId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is SurpriseHistoryEntry =>
          entry &&
          typeof entry.movieId === "number" &&
          Number.isFinite(entry.movieId) &&
          typeof entry.ts === "number"
      )
      .slice(-MAX_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

export function recordSurprisePick(
  profileId: string,
  movieId: number,
  nowMs: number = Date.now()
): void {
  const storage = safeLocalStorage();
  if (!storage || !profileId || !Number.isFinite(movieId) || movieId <= 0) return;
  try {
    const existing = loadSurpriseHistory(profileId).filter((e) => e.movieId !== movieId);
    existing.push({ movieId, ts: nowMs });
    const trimmed = existing.slice(-MAX_HISTORY_ENTRIES);
    storage.setItem(`${SURPRISE_HISTORY_PREFIX}${profileId}`, JSON.stringify(trimmed));
  } catch {
    // Ignore quota errors
  }
}

export function clearSurpriseHistory(profileId: string): void {
  const storage = safeLocalStorage();
  if (!storage || !profileId) return;
  try {
    storage.removeItem(`${SURPRISE_HISTORY_PREFIX}${profileId}`);
  } catch {
    // Ignore
  }
}

function loadDeviceSharedMovieIds(profileId?: string): number[] {
  const storage = safeLocalStorage();
  if (!storage || !profileId) return [];
  try {
    const raw = storage.getItem(`${SHARE_HISTORY_PREFIX}${profileId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids: number[] = [];
    for (const item of parsed) {
      const id = Number(item?.movieId ?? item?.movie_id ?? item?.id);
      if (Number.isFinite(id) && id > 0) ids.push(id);
    }
    return ids.slice(-30);
  } catch {
    return [];
  }
}

interface DeviceMicroSignals {
  searchTokens: Set<string>;
  recentGenres: Map<string, number>;
  recentDirectors: Map<string, number>;
  recentActors: Map<string, number>;
  recentPlatforms: Map<string, number>;
  watchlistIds: Set<number>;
  signalLabels: string[];
}

const STOP_SEARCH_TOKENS = new Set([
  "movie",
  "movies",
  "film",
  "films",
  "best",
  "top",
  "good",
  "watch",
  "telugu",
  "hindi",
  "english",
  "tamil",
  "malayalam",
  "dub",
  "dubbed",
  "new",
  "latest",
  "like",
  "similar",
  "with",
  "from",
  "the",
  "and",
  "for",
]);

function extractDeviceMicroSignals(
  profile: ProfileData | null | undefined,
  byId: Map<number, Movie>,
  sharedIds: number[],
  nowMs: number
): DeviceMicroSignals {
  const searchTokens = new Set<string>();
  const recentGenres = new Map<string, number>();
  const recentDirectors = new Map<string, number>();
  const recentActors = new Map<string, number>();
  const recentPlatforms = new Map<string, number>();
  const watchlistIds = new Set<number>(profile?.watchlist || []);
  const signalLabels = new Set<string>();

  const bumpMovieTraits = (mv: Movie, weight: number) => {
    for (const g of mv.genres || []) {
      const k = g.trim().toLowerCase();
      if (k) recentGenres.set(k, (recentGenres.get(k) || 0) + weight);
    }
    if (mv.director) {
      for (const d of mv.director.split(",")) {
        const k = d.trim().toLowerCase();
        if (k) recentDirectors.set(k, (recentDirectors.get(k) || 0) + weight * 1.4);
      }
    }
    if (mv.cast) {
      for (const a of mv.cast.split(",").slice(0, 4)) {
        const k = a.trim().toLowerCase();
        if (k) recentActors.set(k, (recentActors.get(k) || 0) + weight * 0.9);
      }
    }
    for (const p of mv.platforms || []) {
      const k = p.trim().toLowerCase();
      if (k) recentPlatforms.set(k, (recentPlatforms.get(k) || 0) + weight * 0.6);
      const nk = normalizeOttKey(p);
      if (nk && nk !== k) recentPlatforms.set(nk, (recentPlatforms.get(nk) || 0) + weight * 0.6);
    }
  };

  if (profile) {
    if (Object.keys(profile.ratings || {}).length > 0) signalLabels.add("your ratings");
    if ((profile.likes || []).length > 0) signalLabels.add("your likes");
    if (watchlistIds.size > 0) signalLabels.add("your My List");
    if ((profile.dislikes || []).length > 0) signalLabels.add("your dislikes");

    const negativeIds = new Set<number>([
      ...(profile.dislikes || []),
      ...(profile.ignored || []),
      ...(profile.abandoned || []),
    ]);
    for (const [k, stars] of Object.entries(profile.ratings || {})) {
      const id = Number(k);
      if (Number.isInteger(id) && id > 0 && Number(stars) <= 2) negativeIds.add(id);
    }

    // Weight recent in-progress OTT launches strongly (excluding disliked/abandoned titles)
    for (const ip of profile.inProgress || []) {
      if (negativeIds.has(ip.movie_id)) continue;
      const mv = byId.get(ip.movie_id);
      if (mv) {
        bumpMovieTraits(mv, 0.85);
        signalLabels.add("recent OTT launches");
      }
      if (ip.platform) {
        const pk = ip.platform.trim().toLowerCase();
        if (pk) recentPlatforms.set(pk, (recentPlatforms.get(pk) || 0) + 1.2);
        const nk = normalizeOttKey(ip.platform);
        if (nk && nk !== pk) recentPlatforms.set(nk, (recentPlatforms.get(nk) || 0) + 1.2);
      }
    }

    // Weight local device events (searches, card opens, OTT launches, watchlist saves)
    const events = (profile.events || []).slice(-120);
    for (const ev of events) {
      const evMs = ev.ts > 1e12 ? ev.ts : ev.ts * 1000;
      const ageDays = Math.max(0, (nowMs - evMs) / 86400000);
      const decay = Math.max(0.25, Math.pow(0.5, ageDays / 21));

      if (ev.type === "search") {
        const rawQuery = typeof ev.meta?.query === "string" ? ev.meta.query : "";
        const tokens = rawQuery
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, " ")
          .split(/\s+/)
          .filter((t: string) => t.length >= 3 && !STOP_SEARCH_TOKENS.has(t));
        if (tokens.length > 0) {
          for (const t of tokens.slice(0, 6)) searchTokens.add(t);
          signalLabels.add("recent searches");
        }
      } else if (ev.item_id && !negativeIds.has(ev.item_id)) {
        const mv = byId.get(ev.item_id);
        if (!mv) continue;
        if (ev.type === "ott_launch") {
          bumpMovieTraits(mv, 1.0 * decay);
          signalLabels.add("OTT activity");
        } else if (ev.type === "watchlist") {
          bumpMovieTraits(mv, 0.7 * decay);
        } else if (ev.type === "movie_open") {
          bumpMovieTraits(mv, 0.45 * decay);
          signalLabels.add("browsing history");
        }
      }
    }

    // Include custom/shared movies saved on this device
    for (const cm of profile.customItems || []) {
      for (const g of cm.genres || []) {
        const k = g.trim().toLowerCase();
        if (k) recentGenres.set(k, (recentGenres.get(k) || 0) + 0.65);
      }
      signalLabels.add("shared movies");
    }
  }

  for (const sid of sharedIds) {
    const mv = byId.get(sid);
    if (mv) {
      bumpMovieTraits(mv, 0.6);
      signalLabels.add("shared links");
    }
  }

  return {
    searchTokens,
    recentGenres,
    recentDirectors,
    recentActors,
    recentPlatforms,
    watchlistIds,
    signalLabels: Array.from(signalLabels),
  };
}

function buildSurpriseReason(
  movie: Movie,
  model: TasteModel,
  micro: DeviceMicroSignals,
  ottLabel: string,
  availableInIndia: boolean,
  matchedSearchToken: string | null,
  isEveningNudge: boolean
): string {
  const parts: string[] = [];

  if (micro.watchlistIds.has(movie.id)) {
    parts.push("From your My List");
  } else {
    const dir = (movie.director || "").split(",")[0]?.trim();
    if (dir && (model.directorWeights[dir.toLowerCase()] || 0) > 0.35) {
      parts.push(`Director ${dir} matches your top ratings`);
    } else if (matchedSearchToken) {
      parts.push(`Matches your "${matchedSearchToken}" search`);
    } else {
      const topCast = (movie.cast || "")
        .split(",")
        .map((c) => c.trim())
        .find((c) => c && (model.actorWeights[c.toLowerCase()] || 0) > 0.35);
      if (topCast) {
        parts.push(`Features ${topCast} from your favorites`);
      } else {
        const topGenre = (movie.genres || []).find(
          (g) => (model.genreWeights[g.toLowerCase()] || 0) > 0.25
        );
        if (topGenre && model.anchorMovie) {
          parts.push(`${topGenre} pick tuned to ${model.anchorMovie.title}`);
        } else if (topGenre) {
          parts.push(`${topGenre} pick for your taste profile`);
        } else if (model.anchorMovie) {
          parts.push(`Picked because you rated ${model.anchorMovie.title} highly`);
        } else if (isEveningNudge && movie.runtime && movie.runtime <= 135) {
          parts.push(`Crisp ${movie.runtime}m evening pick`);
        } else {
          parts.push("Top unseen gem for your taste");
        }
      }
    }
  }

  if (availableInIndia && ottLabel) {
    parts.push(`On ${ottLabel}`);
  }
  return `Surprise Pick: ${movie.title} · ${parts.join(" · ")}`;
}

/**
 * Picks a fresh, deeply personalized surprise movie using every signal collected
 * on the user's device (ratings, likes/dislikes, events, searches, OTT launches,
 * watchlist, shares, local clock, and recent-roll ring buffer).
 */
export function pickPersonalizedSurpriseMovie(
  opts: SurpriseMeOptions
): SurprisePickResult | null {
  const { catalog, profile } = opts;
  if (!catalog || catalog.length === 0) return null;

  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const dailyKey = opts.dailyKey ?? tasteDailyKey(now);
  const activeLang = opts.activeLang ?? "all";
  const activePlatform = opts.activePlatform ?? "ALL";
  const activeMood = opts.activeMood ?? "ALL";
  const rng = opts.rng ?? Math.random;

  const fastIdx = getCatalogFastIndex(catalog);
  const byId = fastIdx.byId;
  const stats = fastIdx.qualityStats;
  const defaultPlat = activePlatform === "ALL";
  const fallbackProfile: ProfileData = {
    ratings: {},
    ratingTs: {},
    likes: [],
    dislikes: [],
    ignored: [],
    watched: [],
    watchlist: [],
    inProgress: [],
    customItems: [],
    pendingShares: [],
    addons: [],
    events: [],
  };
  const model = opts.tasteModel ?? buildTasteModel(byId, profile ?? fallbackProfile);

  const recentList =
    opts.recentIds ??
    (opts.profileId ? loadSurpriseHistory(opts.profileId).map((e) => e.movieId) : []);
  const recentSet = new Set<number>(recentList);
  const sharedIds =
    opts.sharedMovieIds ?? loadDeviceSharedMovieIds(opts.profileId);

  const micro = extractDeviceMicroSignals(profile, byId, sharedIds, nowMs);

  const blockedIds = new Set<number>([
    ...model.negativeIds,
    ...(profile?.dislikes || []),
    ...(profile?.ignored || []),
    ...(profile?.abandoned || []),
  ]);
  const seenOrRatedIds = new Set<number>([
    ...(profile?.watched || []),
    ...Object.keys(profile?.ratings || {})
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n) && n > 0),
  ]);

  // Evening / weeknight pacing nudge from device local clock
  const localHour = now.getHours();
  const dayOfWeek = now.getDay();
  const isEveningOrWeeknight = localHour >= 21 || (dayOfWeek >= 1 && dayOfWeek <= 4 && localHour >= 19);

  const minYear = RECSYS_CONTRACT.min_release_year;
  interface ScoredSurprise {
    movie: Movie;
    score: number;
    ottLabel: string;
    availableInIndia: boolean;
    matchedSearchToken: string | null;
    wasRecent: boolean;
  }

  const scoreCandidate = (mv: Movie, entry?: PrecomputedMovieEntry): ScoredSurprise => {
    const base = tasteHomeScore(mv, model, dailyKey, {
      stats,
      preferredPlatform: activePlatform,
      entry,
    });
    const ott =
      entry && defaultPlat
        ? entry.ott
        : assessIndianOttAvailability(mv, defaultPlat ? undefined : activePlatform);

    let deviceBoost = 0;

    // 1. Recent device genre / director / actor affinity from opens, OTT launches, shares
    const genresLower = entry ? entry.genresLower : (mv.genres || []).map((g) => g.toLowerCase());
    for (let i = 0; i < genresLower.length; i++) {
      const w = micro.recentGenres.get(genresLower[i]) || 0;
      if (w > 0) deviceBoost += Math.min(0.14, w * 0.045);
    }
    const dirsLower = entry ? entry.directorListLower : (mv.director || "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
    for (let i = 0; i < dirsLower.length; i++) {
      const w = micro.recentDirectors.get(dirsLower[i]) || 0;
      if (w > 0) deviceBoost += Math.min(0.2, w * 0.09);
    }
    const castLower = entry ? entry.castListLower : (mv.cast || "").split(",").slice(0, 4).map((a) => a.trim().toLowerCase()).filter(Boolean);
    const maxCast = Math.min(4, castLower.length);
    for (let i = 0; i < maxCast; i++) {
      const w = micro.recentActors.get(castLower[i]) || 0;
      if (w > 0) deviceBoost += Math.min(0.16, w * 0.07);
    }

    // 2. Favorite OTT app nudge from device launches (matches both raw and normalized Indian OTT keys)
    let bestPlatSignal = 0;
    for (let i = 0; i < ott.indianKeys.length; i++) {
      const w = micro.recentPlatforms.get(ott.indianKeys[i]) || 0;
      if (w > bestPlatSignal) bestPlatSignal = w;
    }
    for (const p of mv.platforms || []) {
      const w = micro.recentPlatforms.get(p.trim().toLowerCase()) || 0;
      if (w > bestPlatSignal) bestPlatSignal = w;
    }
    if (bestPlatSignal > 0) {
      deviceBoost += Math.min(0.12, bestPlatSignal * 0.05);
    }

    // 3. Recent device search-intent boost
    let matchedSearchToken: string | null = null;
    if (micro.searchTokens.size > 0) {
      const hay = entry
        ? `${entry.titleNorm} ${entry.overviewNorm} ${entry.directorNorm} ${genresLower.join(" ")}`
        : `${mv.title} ${(mv.genres || []).join(" ")} ${(mv.keywords || []).join(" ")} ${mv.director || ""} ${mv.cast || ""} ${mv.overview || ""}`.toLowerCase();
      for (const token of micro.searchTokens) {
        if (hay.includes(token)) {
          matchedSearchToken = token;
          deviceBoost += 0.16;
          break;
        }
      }
    }

    // 4. Watchlist ("My List") gentle bonus — users saved these to watch someday!
    if (micro.watchlistIds.has(mv.id)) {
      deviceBoost += 0.14;
    }

    // 5. Device clock pacing nudge (late night / weeknight prefers <= 145m)
    if (isEveningOrWeeknight && typeof mv.runtime === "number" && mv.runtime > 0) {
      if (mv.runtime <= 135) deviceBoost += 0.07;
      else if (mv.runtime > 165) deviceBoost -= 0.05;
    }

    // 6. Strong negative-taste genre suppression if user clearly dislikes a genre
    if (model.signalCount >= 2) {
      for (let i = 0; i < genresLower.length; i++) {
        const gw = model.genreWeights[genresLower[i]] || 0;
        if (gw < -0.5) deviceBoost += Math.max(-0.28, gw * 0.18);
      }
    }

    // 7. Language-calibrated inverse-popularity novelty & Connected OTT subscription nudge
    const noveltyNudge = computeLanguageInversePopularityNovelty(mv) * 0.14;
    const { bonus: connectedOttBonus } = computeConnectedOttBonus(mv, opts.connectedOtts);

    return {
      movie: mv,
      score:
        base +
        deviceBoost +
        noveltyNudge +
        connectedOttBonus * 0.75 +
        (ott.availableInIndia ? 0.06 : -0.1),
      ottLabel: ott.primaryShortLabel || "",
      availableInIndia: ott.availableInIndia,
      matchedSearchToken,
      wasRecent: recentSet.has(mv.id),
    };
  };

  const collectPool = (relaxMoodAndPlatform: boolean): ScoredSurprise[] => {
    const out: ScoredSurprise[] = [];
    const activeMoodLower = activeMood.toLowerCase();
    for (let i = 0; i < fastIdx.entries.length; i++) {
      const entry = fastIdx.entries[i];
      const mv = entry.movie;
      if (entry.yearNum < minYear || !mv.is_released) continue;
      if (blockedIds.has(mv.id) || seenOrRatedIds.has(mv.id)) continue;
      if (activeLang !== "all" && !matchesLanguageSelection(mv, activeLang)) continue;
      if (!relaxMoodAndPlatform) {
        if (activeMood !== "ALL" && !entry.moodSet.has(activeMoodLower)) {
          continue;
        }
        if (!defaultPlat && !matchPlatformFilter(mv.platforms, activePlatform)) {
          continue;
        }
      }
      out.push(scoreCandidate(mv, entry));
    }
    return out;
  };

  let candidates = collectPool(false);
  if (candidates.length === 0) {
    candidates = collectPool(true);
  }
  if (candidates.length === 0) return null;

  // Prefer unseen-in-recent-rolls candidates; cycle cleanly only when every eligible title was rolled
  const freshCandidates = candidates.filter((c) => !c.wasRecent);
  const cycledHistory = freshCandidates.length === 0;
  const activePool = cycledHistory ? candidates : freshCandidates;

  activePool.sort((a, b) => b.score - a.score || a.movie.id - b.movie.id);

  // Sample from a director-diverse top-K personalized shortlist using softmax weighting (temperature = 0.22)
  // so every Surprise Me pick is high-accuracy while still feeling genuinely surprising!
  const maxPerDir = RECSYS_CONTRACT.director_fatigue_cap_per_rail;
  const dirSeen = new Map<string, number>();
  const topK: ScoredSurprise[] = [];
  for (const item of activePool) {
    const d = (item.movie.director || "").split(",")[0]?.trim().toLowerCase() || "";
    if (d) {
      const c = dirSeen.get(d) || 0;
      if (c >= maxPerDir) continue;
      dirSeen.set(d, c + 1);
    }
    topK.push(item);
    if (topK.length >= Math.min(18, activePool.length)) break;
  }
  if (topK.length === 0) topK.push(activePool[0]);
  const maxScore = topK[0].score;
  const temperature = 0.22;
  const weights = topK.map((item, idx) => {
    const rankDecay = Math.pow(0.93, idx);
    return Math.exp((item.score - maxScore) / temperature) * rankDecay;
  });
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);

  const r = Math.min(0.999999, Math.max(0, rng())) * totalWeight;
  let cumulative = 0;
  let chosen = topK[0];
  for (let i = 0; i < topK.length; i++) {
    cumulative += weights[i];
    if (r <= cumulative) {
      chosen = topK[i];
      break;
    }
  }

  const rawPct = Math.round(
    72 + Math.max(0, Math.min(1, (chosen.score - 0.35) / 0.85)) * 26
  );
  const matchPct = Math.max(70, Math.min(98, rawPct));
  const reason = buildSurpriseReason(
    chosen.movie,
    model,
    micro,
    chosen.ottLabel,
    chosen.availableInIndia,
    chosen.matchedSearchToken,
    isEveningOrWeeknight
  );

  return {
    movie: chosen.movie,
    reason,
    matchPct,
    signalsUsed: micro.signalLabels,
    candidatePoolSize: activePool.length,
    cycledHistory,
  };
}
