/**
 * Anti-Popularity Sequential Next-Watch Predictor for Home Rails & Choose Movie Stage.
 *
 * Combines:
 * 1. Markov Last-5 Transition Affinity (genre, mood, director, era flow from the user's 5 most recent positive movies)
 * 2. Empirical-Bayes Taste DNA (`tasteHomeScore`)
 * 3. Language-Calibrated Inverse-Popularity Novelty (`1 - normalizedLogVotes` so mega-blockbusters never drown hidden gems)
 * 4. Connected OTT Subscription Bonus (`connectedOtts` from user preferences)
 * 5. Hard Safety Filters: strictly excludes watched, disliked, ignored, <= 2★ rated, unreleased, and < 2000 movies.
 */

import { getOriginalLanguage, matchesLanguageSelection } from "./artworkSegregation";
import { getCatalogFastIndex, type PrecomputedMovieEntry } from "./catalogIndex";
import { normalizeOttKey } from "./ottPlatforms";
import { assessIndianOttAvailability } from "./outlierDetector";
import { RECSYS_CONTRACT } from "./recsysContract";
import { buildTasteModel, tasteDailyKey, tasteHomeScore } from "./tasteEngine";
import type { Movie, ProfileData, TasteModel } from "./types";

export type ChooseMoodKey =
  | "any"
  | "thriller"
  | "comedy"
  | "feelgood"
  | "emotional"
  | "action";

export type ChooseRuntimeKey = "any" | "under_120" | "120_150";

export interface NextWatchOptions {
  profile?: ProfileData | null;
  tasteModel?: TasteModel | null;
  connectedOtts?: string[];
  activeLang?: "all" | "te" | "hi" | "en";
  activePlatform?: string;
  onlyConnectedOtts?: boolean;
  mood?: ChooseMoodKey;
  runtimeBucket?: ChooseRuntimeKey;
  excludeIds?: Set<number>;
  dailyKey?: string;
  limit?: number;
}

export interface NextWatchCandidate {
  movie: Movie;
  score: number;
  matchPct: number;
  noveltyScore: number;
  markovScore: number;
  ottBoost: number;
  reason: string;
  signals: string[];
}

const LANG_VOTE_CEILING: Record<string, number> = {
  en: 12000,
  hi: 2600,
  te: 900,
  ta: 900,
  ml: 900,
  kn: 700,
};

/**
 * Language-calibrated inverse-popularity novelty in [0, 1].
 * Rewards quality films off the beaten path instead of letting high-vote blockbusters monopolize top slots.
 */
export function computeLanguageInversePopularityNovelty(movie: Movie): number {
  const votes = Math.max(0, Number(movie.vote_count || 0));
  const orig = getOriginalLanguage(movie) || "en";
  const cap = LANG_VOTE_CEILING[orig] ?? 1500;
  if (votes <= 0) return 0.62;
  const normLogVotes = Math.min(1, Math.log1p(votes) / Math.log1p(cap));
  // Keep a quality floor so ultra-obscure low-rated entries don't win purely on low votes
  const quality = Math.min(1, Math.max(0, (Number(movie.score_num || 0) || 6.5) / 10));
  const rawNovelty = 1 - normLogVotes;
  return Number((rawNovelty * (0.55 + 0.45 * quality)).toFixed(4));
}

/**
 * Extracts the user's chronological last-5 positively watched / highly-rated movies.
 */
export function extractLast5PositiveMovies(
  profile: ProfileData | null | undefined,
  byId: Map<number, Movie>
): Movie[] {
  if (!profile) return [];
  const negativeIds = new Set<number>([
    ...(profile.dislikes || []),
    ...(profile.ignored || []),
    ...(profile.abandoned || []),
  ]);
  for (const [rawId, stars] of Object.entries(profile.ratings || {})) {
    const id = Number(rawId);
    if (Number.isInteger(id) && id > 0 && Number(stars) <= 2) {
      negativeIds.add(id);
    }
  }

  // Normalize timestamps into milliseconds so ratingTs (ms) and event ts (s or ms) sort cleanly.
  const toMs = (raw: number | undefined): number => {
    const n = Number(raw || 0);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return n < 1e11 ? n * 1000 : n;
  };

  const timed: Array<{ id: number; ts: number }> = [];

  for (const [rawId, stars] of Object.entries(profile.ratings || {})) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0 || Number(stars) < 4 || negativeIds.has(id)) continue;
    const ts = toMs(profile.ratingTs?.[rawId]);
    timed.push({ id, ts });
  }

  for (const ev of profile.events || []) {
    if (!ev.item_id || negativeIds.has(ev.item_id)) continue;
    if (ev.type === "ott_launch" || ev.type === "like" || ev.type === "watchlist") {
      timed.push({ id: ev.item_id, ts: toMs(ev.ts) });
    }
  }

  for (const ip of profile.inProgress || []) {
    if (ip.movie_id && !negativeIds.has(ip.movie_id)) {
      timed.push({ id: ip.movie_id, ts: toMs(ip.launched_at) });
    }
  }

  // Fallback to watched & likes tail when timestamps are sparse (strictly excluding negative items)
  // Interleave tail positions symmetrically so untimestamped likes do not unconditionally bury watched items.
  const watchedTail = (profile.watched || []).slice(-6);
  const likesTail = (profile.likes || []).slice(-6);
  watchedTail.forEach((id, idx) => {
    if (!negativeIds.has(id)) timed.push({ id, ts: (idx + 1) * 2 });
  });
  likesTail.forEach((id, idx) => {
    if (!negativeIds.has(id)) timed.push({ id, ts: (idx + 1) * 2 - 1 });
  });

  timed.sort((a, b) => b.ts - a.ts);

  const out: Movie[] = [];
  const seen = new Set<number>();
  for (const entry of timed) {
    if (seen.has(entry.id) || negativeIds.has(entry.id)) continue;
    const mv = byId.get(entry.id);
    if (!mv) continue;
    seen.add(entry.id);
    out.push(mv);
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * Sequential Markov transition affinity from the user's last-5 positive watches.
 * Exponentially weights the most recent movie highest while rewarding genre/mood/director/era continuity.
 */
export function computeMarkovLast5Transition(
  candidate: Movie,
  last5: readonly Movie[]
): { score: number; anchorTitle: string | null } {
  if (!last5 || last5.length === 0) return { score: 0, anchorTitle: null };

  const cGenres = new Set((candidate.genres || []).map((g) => g.toLowerCase()));
  const cMoods = new Set((candidate.moods || []).map((m) => m.toLowerCase()));
  const cDir = (candidate.director || "").trim().toLowerCase();
  const cCast = new Set(
    (candidate.cast || "")
      .split(",")
      .slice(0, 4)
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean)
  );
  const cKeywords = new Set((candidate.keywords || []).slice(0, 8).map((k) => k.toLowerCase()));
  const cYear = Number(String(candidate.year || "").slice(0, 4)) || 2020;

  let weightedSum = 0;
  let weightTotal = 0;
  let bestAnchorTitle: string | null = null;
  let bestAnchorContribution = 0;

  for (let i = 0; i < last5.length; i += 1) {
    const prev = last5[i];
    const stepDecay = Math.pow(0.76, i);
    const pGenres = new Set((prev.genres || []).map((g) => g.toLowerCase()));
    const pMoods = new Set((prev.moods || []).map((m) => m.toLowerCase()));
    const pDir = (prev.director || "").trim().toLowerCase();
    const pYear = Number(String(prev.year || "").slice(0, 4)) || 2020;

    let gInter = 0;
    for (const g of cGenres) if (pGenres.has(g)) gInter += 1;
    const gUnion = cGenres.size + pGenres.size - gInter;
    const genreJacc = gUnion > 0 ? gInter / gUnion : 0;

    let mInter = 0;
    for (const m of cMoods) if (pMoods.has(m)) mInter += 1;
    const mUnion = cMoods.size + pMoods.size - mInter;
    const moodJacc = mUnion > 0 ? mInter / mUnion : 0;

    let castHit = 0;
    if (cCast.size > 0 && prev.cast) {
      for (const a of prev.cast.split(",").slice(0, 4)) {
        const clean = a.trim().toLowerCase();
        if (clean && cCast.has(clean)) {
          castHit = 1;
          break;
        }
      }
    }

    let kwJacc = 0;
    if (cKeywords.size > 0 && Array.isArray(prev.keywords) && prev.keywords.length > 0) {
      let kwInter = 0;
      const pKws = prev.keywords.slice(0, 8);
      for (const kw of pKws) {
        if (cKeywords.has(kw.toLowerCase())) kwInter += 1;
      }
      const kwUnion = cKeywords.size + pKws.length - kwInter;
      kwJacc = kwUnion > 0 ? kwInter / kwUnion : 0;
    }

    const dirMatch = cDir && pDir && cDir === pDir ? 1 : 0;
    const eraProx = Math.max(0, 1 - Math.abs(cYear - pYear) / 15);

    // Active-feature weight normalization so sparse-metadata regional gems aren't artificially penalized
    let rawSum = 0.38 * genreJacc + 0.06 * eraProx;
    let activeW = 0.38 + 0.06;
    if (cMoods.size > 0 && pMoods.size > 0) {
      rawSum += 0.22 * moodJacc;
      activeW += 0.22;
    }
    if (cDir && pDir) {
      rawSum += 0.16 * dirMatch;
      activeW += 0.16;
    }
    if (cCast.size > 0 && prev.cast) {
      rawSum += 0.10 * castHit;
      activeW += 0.10;
    }
    if (cKeywords.size > 0 && Array.isArray(prev.keywords) && prev.keywords.length > 0) {
      rawSum += 0.08 * kwJacc;
      activeW += 0.08;
    }
    const stepAffinity = Math.min(1, activeW > 0 ? rawSum / activeW : 0);
    const contrib = stepAffinity * stepDecay;
    weightedSum += contrib;
    weightTotal += stepDecay;

    if (contrib > bestAnchorContribution && stepAffinity >= 0.32) {
      bestAnchorContribution = contrib;
      bestAnchorTitle = prev.title;
    }
  }

  return {
    score: weightTotal > 0 ? Number((weightedSum / weightTotal).toFixed(4)) : 0,
    anchorTitle: bestAnchorTitle,
  };
}

/**
 * Bonus when a movie is available on at least one of the user's connected Indian OTT subscriptions.
 */
export function computeConnectedOttBonus(
  movie: Movie,
  connectedOtts?: readonly string[]
): { bonus: number; matchedPlatform: string | null } {
  if (!connectedOtts || connectedOtts.length === 0) {
    return { bonus: 0, matchedPlatform: null };
  }
  const connectedKeys = new Set(connectedOtts.map((p) => normalizeOttKey(p)).filter(Boolean));
  if (connectedKeys.size === 0) return { bonus: 0, matchedPlatform: null };

  for (const plat of movie.platforms || []) {
    const key = normalizeOttKey(plat);
    if (key && connectedKeys.has(key)) {
      return { bonus: 0.14, matchedPlatform: plat };
    }
  }
  return { bonus: 0, matchedPlatform: null };
}

function matchesMoodBucket(movie: Movie, mood: ChooseMoodKey): boolean {
  if (mood === "any") return true;
  const genres = (movie.genres || []).map((g) => g.toLowerCase());
  const moods = (movie.moods || []).map((m) => m.toLowerCase());
  if (mood === "thriller") {
    return (
      genres.some((g) => g === "thriller" || g === "mystery" || g === "crime") ||
      moods.some((m) => m === "thriller" || m === "edge_of_seat")
    );
  }
  if (mood === "comedy") {
    return (
      (genres.includes("comedy") || moods.includes("comedy")) &&
      !genres.includes("horror") &&
      !moods.includes("horror") &&
      !moods.includes("dark")
    );
  }
  if (mood === "feelgood") {
    return (
      !genres.includes("horror") &&
      !moods.includes("horror") &&
      (moods.some((m) => m === "family" || m === "romance" || m === "feel-good" || m === "warm" || m === "light" || m === "cozy") ||
        genres.some((g) => g === "family" || g === "romance"))
    );
  }
  if (mood === "emotional") {
    return (
      genres.includes("drama") ||
      genres.includes("romance") ||
      moods.some((m) => m === "romance" || m === "family" || m === "emotional" || m === "sad" || m === "thoughtful")
    );
  }
  if (mood === "action") {
    return (
      genres.some((g) => g === "action" || g === "adventure" || g === "sci-fi" || g === "science fiction") ||
      moods.some((m) => m === "adventure")
    );
  }
  return true;
}

function matchesRuntimeBucket(movie: Movie, bucket: ChooseRuntimeKey): boolean {
  if (bucket === "any") return true;
  const rt = Number(movie.runtime || 0);
  if (!Number.isFinite(rt) || rt <= 0) return false;
  if (bucket === "under_120") return rt <= 122;
  if (bucket === "120_150") return rt > 115 && rt <= 155;
  return true;
}

/**
 * Ranks unseen next-watch candidates combining sequential last-5 Markov flow,
 * Taste DNA, anti-popularity novelty, and connected OTT subscriptions.
 */
export function rankNextWatchCandidates(
  catalog: Movie[],
  opts: NextWatchOptions = {}
): NextWatchCandidate[] {
  if (!catalog || catalog.length === 0) return [];
  const activeLang = opts.activeLang ?? "all";
  const activePlatform = opts.activePlatform ?? "ALL";
  const mood = opts.mood ?? "any";
  const runtimeBucket = opts.runtimeBucket ?? "any";
  const dailyKey = opts.dailyKey ?? tasteDailyKey();
  const limit = opts.limit ?? 30;
  const connectedOtts = opts.connectedOtts ?? [];

  const fastIdx = getCatalogFastIndex(catalog);
  const byId = fastIdx.byId;
  const stats = fastIdx.qualityStats;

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
  const profile = opts.profile ?? fallbackProfile;
  const model = opts.tasteModel ?? buildTasteModel(byId, profile);
  const last5 = extractLast5PositiveMovies(profile, byId);

  const blockedIds = new Set<number>([
    ...model.negativeIds,
    ...(profile.dislikes || []),
    ...(profile.ignored || []),
    ...(profile.abandoned || []),
    ...(profile.watched || []),
    ...(opts.excludeIds ? Array.from(opts.excludeIds) : []),
  ]);
  for (const [rawId, stars] of Object.entries(profile.ratings || {})) {
    const id = Number(rawId);
    if (Number.isInteger(id) && id > 0 && Number(stars) <= 2) {
      blockedIds.add(id);
    }
  }

  const connectedKeys = new Set(connectedOtts.map((p) => normalizeOttKey(p)).filter(Boolean));
  const minYear = RECSYS_CONTRACT.min_release_year;
  const results: NextWatchCandidate[] = [];

  for (let i = 0; i < fastIdx.entries.length; i += 1) {
    const entry: PrecomputedMovieEntry = fastIdx.entries[i];
    const mv = entry.movie;
    if (entry.yearNum < minYear || mv.is_released === false) continue;
    if (blockedIds.has(mv.id)) continue;
    if (activeLang !== "all" && !matchesLanguageSelection(mv, activeLang)) continue;
    if (!matchesMoodBucket(mv, mood)) continue;
    if (!matchesRuntimeBucket(mv, runtimeBucket)) continue;

    const ott = assessIndianOttAvailability(
      mv,
      activePlatform !== "ALL" ? activePlatform : undefined
    );
    if (activePlatform !== "ALL") {
      const targetKey = normalizeOttKey(activePlatform);
      if (targetKey && targetKey !== "other" && !ott.indianKeys.includes(targetKey)) continue;
    }

    const { bonus: ottBoost, matchedPlatform } = computeConnectedOttBonus(mv, connectedOtts);
    if (opts.onlyConnectedOtts && connectedKeys.size > 0 && !matchedPlatform) {
      continue;
    }

    const tasteScore = tasteHomeScore(mv, model, dailyKey, {
      stats,
      preferredPlatform: activePlatform,
      entry,
    });
    const markov = computeMarkovLast5Transition(mv, last5);
    const noveltyScore = computeLanguageInversePopularityNovelty(mv);

    // Negative genre veto when user strongly dislikes a genre
    let negativeVeto = 0;
    if (model.signalCount >= 2) {
      for (const g of entry.genresLower) {
        const w = model.genreWeights[g] || 0;
        if (w < -0.45) negativeVeto += Math.max(-0.35, w * 0.25);
      }
    }

    const total =
      0.44 * tasteScore +
      0.24 * markov.score +
      0.20 * noveltyScore +
      ottBoost +
      (ott.availableInIndia ? 0.05 : -0.08) +
      negativeVeto;

    const signals: string[] = [];
    if (markov.anchorTitle) signals.push(`Follows ${markov.anchorTitle}`);
    if (noveltyScore >= 0.45) signals.push("Under-the-radar gem");
    if (matchedPlatform) signals.push(`On your ${matchedPlatform}`);
    else if (ott.availableInIndia && ott.primaryShortLabel) {
      signals.push(`On ${ott.primaryShortLabel}`);
    }
    if (mv.runtime && mv.runtime > 0 && mv.runtime <= 122) {
      signals.push(`Crisp ${mv.runtime}m`);
    }

    const reason =
      markov.anchorTitle
        ? `Strong next-watch flow after ${markov.anchorTitle}${matchedPlatform ? ` · ready on ${matchedPlatform}` : ""}`
        : noveltyScore >= 0.48
          ? `High-craft hidden gem calibrated to your taste${matchedPlatform ? ` · on ${matchedPlatform}` : ""}`
          : matchedPlatform
            ? `Top unseen match waiting on your ${matchedPlatform}`
            : "Calibrated to your taste profile & quality floor";

    const matchPct = Math.max(
      64,
      Math.min(98, Math.round(64 + Math.max(0, Math.min(1, (total - 0.16) / 0.74)) * 34))
    );

    results.push({
      movie: mv,
      score: Number(total.toFixed(4)),
      matchPct,
      noveltyScore,
      markovScore: markov.score,
      ottBoost,
      reason,
      signals: signals.slice(0, 3),
    });
  }

  results.sort((a, b) => b.score - a.score || a.movie.id - b.movie.id);

  // Enforce canonical director_fatigue_cap_per_rail (<= 2 per director) for clean rail diversity
  const maxPerDirector = RECSYS_CONTRACT.director_fatigue_cap_per_rail;
  const dirCounts = new Map<string, number>();
  const diverse: NextWatchCandidate[] = [];
  for (const cand of results) {
    const dir = (cand.movie.director || "").split(",")[0]?.trim().toLowerCase() || "";
    if (dir) {
      const count = dirCounts.get(dir) || 0;
      if (count >= maxPerDirector) continue;
      dirCounts.set(dir, count + 1);
    }
    diverse.push(cand);
    if (diverse.length >= limit) break;
  }
  return diverse;
}
