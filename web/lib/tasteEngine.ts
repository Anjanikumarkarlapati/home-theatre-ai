import { matchesLanguageSelection } from "./artworkSegregation";
import { getCatalogFastIndex, splitPeopleFast } from "./catalogIndex";
import { buildContinueWatchingRail } from "./continueWatchingEngine";
import { matchPlatformFilter, normalizeOttKey } from "./ottPlatforms";
import {
  assessIndianOttAvailability,
  assessMovieQualityAndOutliers,
  INDIAN_OTT_UNAVAILABLE_MSG,
  type CatalogQualityStats,
} from "./outlierDetector";
import { RECSYS_CONTRACT, type SurfaceId } from "./recsysContract";
import type {
  InProgressEntry,
  Movie,
  MusePick,
  ProfileData,
  RankedCard,
  TasteInterestCluster,
  TasteModel,
} from "./types";

const LANG_LABELS: Record<string, string> = {
  te: "Telugu",
  hi: "Hindi",
  en: "English",
  ta: "Tamil",
  ml: "Malayalam",
  kn: "Kannada",
};

/**
 * Returns the daily edit key `YYYY-MM-DD` anchored to IST (Asia/Kolkata, UTC+05:30).
 */
export function tasteDailyKey(now: Date = new Date()): string {
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const d = String(ist.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Deterministic string hash in [0, 1) for daily tie-breaking rotation.
 */
function seededJitter(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function hashPrefix(prefix: string): number {
  let h = 2166136261;
  for (let i = 0; i < prefix.length; i++) {
    h ^= prefix.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h;
}

function seededJitterWithPrefix(prefixHash: number, movieId: number): number {
  let h = prefixHash ^ 58; // ':'
  h = Math.imul(h, 16777619);
  // Mix decimal digits of movieId identically to string hash or fast integer mix
  let n = movieId | 0;
  h ^= n & 0xff;
  h = Math.imul(h, 16777619);
  h ^= (n >>> 8) & 0xff;
  h = Math.imul(h, 16777619);
  h ^= (n >>> 16) & 0xff;
  h = Math.imul(h, 16777619);
  h ^= (n >>> 24) & 0xff;
  h = Math.imul(h, 16777619);
  return ((h >>> 0) % 10000) / 10000;
}

/**
 * Exponential recency decay driven by `shared/recsys_contract.json`:
 * - `long`: 180-day half-life with 0.55 floor (explicit ratings / long-term taste)
 * - `short`: 45-day half-life with 0.20 floor (session / short-term drift)
 */
export function ratingRecencyWeight(
  tsMs: number | undefined,
  nowMs: number = Date.now(),
  kind: "long" | "short" = "long"
): number {
  const halfLife =
    kind === "short"
      ? RECSYS_CONTRACT.recency_half_life_days_short
      : RECSYS_CONTRACT.recency_half_life_days_long;
  const floor =
    kind === "short"
      ? RECSYS_CONTRACT.recency_floor_short
      : RECSYS_CONTRACT.recency_floor_long;

  if (!tsMs || tsMs <= 0) return Math.max(floor, 0.7);
  const ageDays = Math.max(0, (nowMs - tsMs) / (1000 * 60 * 60 * 24));
  return Math.max(floor, Math.min(1.0, Math.pow(0.5, ageDays / halfLife)));
}

export function buildTasteModel(
  moviesById: Map<number, Movie>,
  data: ProfileData,
  nowMs: number = Date.now()
): TasteModel {
  const genreWeights: Record<string, number> = {};
  const moodWeights: Record<string, number> = {};
  const langWeights: Record<string, number> = {};
  const directorWeights: Record<string, number> = {};
  const actorWeights: Record<string, number> = {};
  const platformWeights: Record<string, number> = {};
  const keywordWeights: Record<string, number> = {};

  const positiveIds = new Set<number>(data.likes);
  const negativeIds = new Set<number>(data.dislikes);
  const abandonedIds = new Set<number>(
    (data.abandoned || []).filter((id) => !positiveIds.has(id) && !(String(id) in (data.ratings || {})))
  );
  // Unified exclusion contract: My List (watchlist) & abandoned drop-offs are excluded from discovery rails
  // while watchlist remains an active positive taste signal and abandoned acts as soft negative repulsion.
  const excludedIds = new Set<number>([
    ...data.dislikes,
    ...data.ignored,
    ...data.watched,
    ...(data.watchlist || []),
    ...abandonedIds,
  ]);

  let anchorMovie: Movie | null = null;
  let anchorScore = -1;
  let ratedCount = 0;
  let signalCount = 0;
  const positiveAnchors: Array<{ movie: Movie; strength: number; ts: number }> = [];
  const rawGenrePos: Record<string, number> = {};
  const rawLangPos: Record<string, number> = {};
  const rawEraPos: Record<string, number> = {};

  const recordPositiveForDistribution = (mv: Movie, strength: number, ts: number) => {
    positiveAnchors.push({ movie: mv, strength, ts });
    for (const g of mv.genres || []) {
      const k = g.trim().toLowerCase();
      if (k) rawGenrePos[k] = (rawGenrePos[k] || 0) + strength;
    }
    const lang = (mv.original_language || mv.lang_code || "").trim().toLowerCase();
    if (lang) rawLangPos[lang] = (rawLangPos[lang] || 0) + strength;
    const yr = Number(mv.year);
    if (Number.isFinite(yr) && yr >= 2000) {
      const decade = `${Math.floor(yr / 10) * 10}s`;
      rawEraPos[decade] = (rawEraPos[decade] || 0) + strength;
    }
  };

  const bump = (bucket: Record<string, number>, key: string, delta: number) => {
    const k = key.trim().toLowerCase();
    if (!k) return;
    bucket[k] = (bucket[k] || 0) + delta;
  };

  const bumpLeadActors = (mv: Movie, weight: number) => {
    const leads = splitPeopleFast(mv.cast).slice(0, 3);
    leads.forEach((actor, idx) => {
      const rankDecay = idx === 0 ? 1.0 : idx === 1 ? 0.75 : 0.5;
      bump(actorWeights, actor, weight * rankDecay);
    });
  };

  const bumpKeywords = (mv: Movie, weight: number) => {
    if (!Array.isArray(mv.keywords) || mv.keywords.length === 0) return;
    const cap = Math.min(8, mv.keywords.length);
    for (let i = 0; i < cap; i++) {
      const kw = mv.keywords[i]?.trim().toLowerCase();
      if (kw && kw.length >= 3) {
        keywordWeights[kw] = (keywordWeights[kw] || 0) + weight;
      }
    }
  };

  const bumpMoviePlatforms = (mv: Movie, weight: number) => {
    const ott = assessIndianOttAvailability(mv);
    for (const key of ott.indianKeys) {
      bump(platformWeights, key, weight);
    }
  };

  // 1. Explicit 1-5 star ratings
  for (const [idStr, rawStars] of Object.entries(data.ratings)) {
    const mid = Number(idStr);
    const stars = Number(rawStars);
    if (!Number.isInteger(mid) || !Number.isFinite(stars) || stars < 1) continue;
    ratedCount += 1;
    signalCount += 1;
    excludedIds.add(mid);
    const mv = moviesById.get(mid);
    const recency = ratingRecencyWeight(data.ratingTs[idStr], nowMs, "long");

    if (stars >= 4) {
      positiveIds.add(mid);
      const strength = (stars === 5 ? 1.5 : 1.0) * recency;
      if (mv) {
        if (strength > anchorScore) {
          anchorScore = strength;
          anchorMovie = mv;
        }
        recordPositiveForDistribution(mv, strength, data.ratingTs[idStr] || 0);
        mv.genres.forEach((g) => bump(genreWeights, g, strength));
        mv.moods.forEach((m) => bump(moodWeights, m, strength * 1.1));
        if (mv.lang_code) bump(langWeights, mv.lang_code, strength * 0.8);
        if (mv.director) bump(directorWeights, mv.director, strength * 1.4);
        bumpLeadActors(mv, strength * 1.05);
        bumpKeywords(mv, strength * 0.55);
        bumpMoviePlatforms(mv, strength * 0.45);
      }
    } else if (stars <= 2) {
      negativeIds.add(mid);
      const penalty = (stars === 1 ? -1.4 : -0.8) * recency;
      if (mv) {
        mv.genres.forEach((g) => bump(genreWeights, g, penalty * 0.6));
        mv.moods.forEach((m) => bump(moodWeights, m, penalty * 0.7));
        if (mv.director) bump(directorWeights, mv.director, penalty);
        bumpLeadActors(mv, penalty * 0.55);
        bumpKeywords(mv, penalty * 0.35);
      }
    }
  }

  // 2. Explicit likes
  for (const mid of data.likes) {
    excludedIds.add(mid);
    if (String(mid) in data.ratings) continue;
    signalCount += 1;
    const mv = moviesById.get(mid);
    if (!mv) continue;
    if (0.85 > anchorScore) {
      anchorScore = 0.85;
      anchorMovie = mv;
    }
    recordPositiveForDistribution(mv, 0.85, 0);
    mv.genres.forEach((g) => bump(genreWeights, g, 0.8));
    mv.moods.forEach((m) => bump(moodWeights, m, 0.9));
    if (mv.lang_code) bump(langWeights, mv.lang_code, 0.5);
    bumpLeadActors(mv, 0.7);
    bumpKeywords(mv, 0.4);
    bumpMoviePlatforms(mv, 0.35);
  }

  // 3. Explicit dislikes (hard negative repulsion)
  for (const mid of data.dislikes) {
    if (String(mid) in data.ratings) continue;
    signalCount += 1;
    const mv = moviesById.get(mid);
    if (!mv) continue;
    mv.genres.forEach((g) => bump(genreWeights, g, -0.65));
    mv.moods.forEach((m) => bump(moodWeights, m, -0.75));
    if (mv.director) bump(directorWeights, mv.director, -0.8);
    bumpLeadActors(mv, -0.45);
    bumpKeywords(mv, -0.35);
  }

  // 3b. Abandoned / dropped-early OTT views (<10m completion -> soft negative repulsion)
  for (const mid of abandonedIds) {
    if (negativeIds.has(mid)) continue;
    signalCount += 1;
    const mv = moviesById.get(mid);
    if (!mv) continue;
    mv.genres.forEach((g) => bump(genreWeights, g, -0.45));
    mv.moods.forEach((m) => bump(moodWeights, m, -0.5));
    if (mv.director) bump(directorWeights, mv.director, -0.35);
    bumpLeadActors(mv, -0.3);
    bumpKeywords(mv, -0.25);
  }

  // 4. Implicit dev/offline signals: Watchlist (strong positive intent)
  for (const mid of data.watchlist || []) {
    if (negativeIds.has(mid)) continue;
    const mv = moviesById.get(mid);
    if (!mv) continue;
    signalCount += 1;
    if (0.75 > anchorScore) {
      anchorScore = 0.75;
      anchorMovie = mv;
    }
    recordPositiveForDistribution(mv, 0.65, 0);
    mv.genres.forEach((g) => bump(genreWeights, g, 0.65));
    mv.moods.forEach((m) => bump(moodWeights, m, 0.75));
    if (mv.lang_code) bump(langWeights, mv.lang_code, 0.45);
    if (mv.director) bump(directorWeights, mv.director, 0.5);
    bumpLeadActors(mv, 0.55);
    bumpMoviePlatforms(mv, 0.5);
  }

  // 5. Implicit dev/offline signals: OTT launches / Continue Watching (strong movie + OTT signal)
  for (const entry of data.inProgress || []) {
    if (negativeIds.has(entry.movie_id)) continue;
    const mv = moviesById.get(entry.movie_id);
    const recency = ratingRecencyWeight(entry.launched_at, nowMs, "short");
    const platKey = normalizeOttKey(entry.platform);
    if (platKey !== "other") {
      bump(platformWeights, platKey, 1.1 * recency);
    }
    if (!mv) continue;
    signalCount += 1;
    const strength = 0.9 * recency;
    if (strength > anchorScore) {
      anchorScore = strength;
      anchorMovie = mv;
    }
    mv.genres.forEach((g) => bump(genreWeights, g, strength * 0.75));
    mv.moods.forEach((m) => bump(moodWeights, m, strength * 0.85));
    if (mv.lang_code) bump(langWeights, mv.lang_code, strength * 0.55);
    bumpLeadActors(mv, strength * 0.6);
  }

  // 6. Implicit signals: Watched titles not explicitly disliked or low-rated
  for (const mid of data.watched || []) {
    if (negativeIds.has(mid) || String(mid) in data.ratings) continue;
    const mv = moviesById.get(mid);
    if (!mv) continue;
    signalCount += 1;
    if (0.55 > anchorScore) {
      anchorScore = 0.55;
      anchorMovie = mv;
    }
    recordPositiveForDistribution(mv, 0.45, 0);
    mv.genres.forEach((g) => bump(genreWeights, g, 0.45));
    mv.moods.forEach((m) => bump(moodWeights, m, 0.5));
    if (mv.lang_code) bump(langWeights, mv.lang_code, 0.35);
    bumpLeadActors(mv, 0.3);
    bumpMoviePlatforms(mv, 0.25);
  }

  // 7. Recent local behavioral sequence (Meta Reels short-term session momentum)
  const recentEvents = (data.events || []).slice(-60);
  const recentPositiveWindow = recentEvents.slice(-10);
  for (const ev of recentEvents) {
    const isUltraRecent = recentPositiveWindow.includes(ev);
    const seqMultiplier = isUltraRecent ? 1.35 : 1.0;
    if (ev.type === "ott_launch") {
      const plat = typeof ev.meta?.platform === "string" ? ev.meta.platform : "";
      const pk = normalizeOttKey(plat);
      if (pk !== "other") {
        bump(platformWeights, pk, 0.65 * seqMultiplier * ratingRecencyWeight(ev.ts, nowMs, "short"));
      }
    } else if (
      (ev.type === "movie_open" || ev.type === "watchlist") &&
      ev.item_id > 0 &&
      !negativeIds.has(ev.item_id)
    ) {
      const mv = moviesById.get(ev.item_id);
      if (!mv) continue;
      const baseW = ev.type === "watchlist" ? 0.35 : 0.2;
      const w = baseW * seqMultiplier * ratingRecencyWeight(ev.ts, nowMs, "short");
      signalCount += 1;
      mv.genres.forEach((g) => bump(genreWeights, g, w));
      mv.moods.forEach((m) => bump(moodWeights, m, w * 1.1));
      if (mv.lang_code) bump(langWeights, mv.lang_code, w * 0.6);
      bumpLeadActors(mv, w * 0.5);
      bumpMoviePlatforms(mv, w * 0.4);
    }
  }

  const topKey = (bucket: Record<string, number>): string | null => {
    let best: string | null = null;
    let bestVal = 0;
    for (const [k, v] of Object.entries(bucket)) {
      if (v > bestVal) {
        bestVal = v;
        best = k;
      }
    }
    return best;
  };

  const dominantGenre = topKey(genreWeights);
  const dominantMood = topKey(moodWeights);
  const dominantLang = topKey(langWeights);
  const dominantPlatform = topKey(platformWeights);

  const dnaTags: string[] = [];
  Object.entries(moodWeights)
    .filter(([, v]) => v > 0.25)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .forEach(([k]) => dnaTags.push(k.charAt(0).toUpperCase() + k.slice(1)));
  Object.entries(genreWeights)
    .filter(([, v]) => v > 0.25)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .forEach(([k]) => {
      const lbl = k.charAt(0).toUpperCase() + k.slice(1);
      if (!dnaTags.includes(lbl)) dnaTags.push(lbl);
    });

  const normalizeDist = (raw: Record<string, number>): Record<string, number> => {
    const entries = Object.entries(raw).filter(([, v]) => v > 0);
    const total = entries.reduce((sum, [, v]) => sum + v, 0);
    if (total <= 0) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of entries) {
      out[k] = Number((v / total).toFixed(4));
    }
    return out;
  };

  const genreDistribution = normalizeDist(rawGenrePos);
  const langDistribution = normalizeDist(rawLangPos);
  const eraDistribution = normalizeDist(rawEraPos);

  // MIND / ComiRec-inspired Multi-Interest Taste Clusters (up to 4 distinct personas)
  const positiveGenresRanked = Object.entries(genreWeights)
    .filter(([, w]) => w > 0.35)
    .sort((a, b) => b[1] - a[1]);
  const interestClusters: TasteInterestCluster[] = [];
  const usedClusterAnchors = new Set<number>();
  for (const [gKey, gWeight] of positiveGenresRanked) {
    if (interestClusters.length >= 4) break;
    const matchingPos = positiveAnchors
      .filter((p) => (p.movie.genres || []).some((g) => g.toLowerCase() === gKey))
      .sort((a, b) => b.strength - a.strength || b.ts - a.ts);
    const bestAnchor =
      matchingPos.find((p) => !usedClusterAnchors.has(p.movie.id))?.movie ||
      matchingPos[0]?.movie ||
      null;
    if (bestAnchor) usedClusterAnchors.add(bestAnchor.id);

    const clusterMoodCounts: Record<string, number> = {};
    const clusterGenreCounts: Record<string, number> = { [gKey]: gWeight };
    for (const p of matchingPos.slice(0, 8)) {
      for (const m of p.movie.moods || []) {
        const mk = m.toLowerCase();
        if ((moodWeights[mk] || 0) > 0) {
          clusterMoodCounts[mk] = (clusterMoodCounts[mk] || 0) + p.strength;
        }
      }
      for (const g2 of p.movie.genres || []) {
        const g2k = g2.toLowerCase();
        if (g2k !== gKey && (genreWeights[g2k] || 0) > 0.25) {
          clusterGenreCounts[g2k] = (clusterGenreCounts[g2k] || 0) + p.strength * 0.45;
        }
      }
    }
    const topClusterMoods = Object.entries(clusterMoodCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([k]) => k);
    const topClusterGenres = Object.entries(clusterGenreCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([k]) => k);
    const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/[_-]+/g, " ");
    const label = topClusterMoods[0]
      ? `${cap(topClusterMoods[0])} ${cap(gKey)}`
      : cap(gKey);
    interestClusters.push({
      id: `cluster_${gKey}`,
      label,
      genres: topClusterGenres,
      moods: topClusterMoods,
      langCode: bestAnchor?.lang_code || null,
      weight: Number(gWeight.toFixed(3)),
      anchorMovie: bestAnchor,
      movieIds: matchingPos.map((p) => p.movie.id),
    });
  }

  // TiSASRec-inspired recent positive sequence (last 5 positive/watched/opened titles)
  const recentSequenceIds: number[] = [];
  const seqSeen = new Set<number>();
  for (let i = recentEvents.length - 1; i >= 0 && recentSequenceIds.length < 5; i--) {
    const ev = recentEvents[i];
    if (
      ev.item_id > 0 &&
      !negativeIds.has(ev.item_id) &&
      !abandonedIds.has(ev.item_id) &&
      !seqSeen.has(ev.item_id) &&
      (ev.type === "like" ||
        ev.type === "watch" ||
        ev.type === "ott_launch" ||
        (ev.type === "rate" && Number(ev.value) >= 4))
    ) {
      seqSeen.add(ev.item_id);
      recentSequenceIds.push(ev.item_id);
    }
  }
  if (recentSequenceIds.length < 5) {
    const byRecency = [...positiveAnchors].sort((a, b) => b.ts - a.ts || b.strength - a.strength);
    for (const p of byRecency) {
      if (recentSequenceIds.length >= 5) break;
      if (!seqSeen.has(p.movie.id)) {
        seqSeen.add(p.movie.id);
        recentSequenceIds.push(p.movie.id);
      }
    }
  }

  const topDirectors = Object.entries(directorWeights)
    .filter(([, w]) => w >= 0.65)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, weight]) => ({ name, weight: Number(weight.toFixed(3)) }));

  return {
    anchorMovie,
    genreWeights,
    moodWeights,
    langWeights,
    directorWeights,
    actorWeights,
    platformWeights,
    keywordWeights,
    positiveIds,
    negativeIds,
    abandonedIds,
    excludedIds,
    ratedCount,
    signalCount,
    dominantGenre,
    dominantMood,
    dominantLang,
    dominantPlatform,
    dnaTags: dnaTags.slice(0, 4),
    interestClusters,
    genreDistribution,
    langDistribution,
    eraDistribution,
    recentSequenceIds,
    topDirectors,
  };
}

/**
 * MACR / PDA Counterfactual Popularity Propensity in [0, 1].
 * Estimates how heavily a movie is driven by mainstream OTT hype & vote volume
 * so personal taste signals can actively de-bias against generic platform promotion.
 */
export function computePopularityPropensity(
  movie: Movie,
  _stats?: CatalogQualityStats
): number {
  const votes = Math.max(0, Number(movie.vote_count) || 0);
  const logVotes = Math.log1p(votes);
  // Typical Indian + global catalog spans ~20 to ~25,000 votes (log1p ~3.0 to ~10.1)
  const medianVotes = 320;
  const refHigh = Math.log1p(Math.max(4000, medianVotes * 18));
  const votePropensity = Math.max(0, Math.min(1, (logVotes - Math.log1p(40)) / Math.max(1, refHigh - Math.log1p(40))));
  const promoBoost = movie.is_new ? 0.08 : 0;
  const socialBoost =
    movie.buzz_source === "live" && typeof movie.social?.velocity_score === "number" && movie.social.velocity_score > 1.2
      ? 0.08
      : 0;
  return Math.max(0, Math.min(1, votePropensity * 0.88 + promoBoost + socialBoost));
}

export function tasteHomeScore(
  movie: Movie,
  model: TasteModel,
  dailyKey: string,
  opts?: {
    stats?: CatalogQualityStats;
    preferredPlatform?: string | null;
    entry?: ReturnType<typeof getCatalogFastIndex>["entries"][number];
    dailyPrefixHash?: number;
    /** Override MACR anti-hype counterfactual penalty strength (default auto-scales with user signals). */
    antiHypeStrength?: number;
  }
): number {
  const entry = opts?.entry;
  const qa = entry ? entry.quality : assessMovieQualityAndOutliers(movie, opts?.stats);
  const ott =
    entry && (!opts?.preferredPlatform || opts.preferredPlatform === "ALL")
      ? entry.ott
      : assessIndianOttAvailability(movie, opts?.preferredPlatform);

  let affinity = 0;
  let strongPersonalCraftMatch = false;
  const genresLower = entry ? entry.genresLower : movie.genres.map((g) => g.toLowerCase());
  const moodsLower = entry ? entry.moodsLower : movie.moods.map((m) => m.toLowerCase());
  for (let i = 0; i < genresLower.length; i++) affinity += model.genreWeights[genresLower[i]] || 0;
  for (let i = 0; i < moodsLower.length; i++) affinity += (model.moodWeights[moodsLower[i]] || 0) * 1.15;
  if (movie.lang_code) {
    const langKey = entry ? entry.origLang : movie.lang_code.toLowerCase();
    affinity += (model.langWeights[langKey] || model.langWeights[movie.lang_code.toLowerCase()] || 0) * 0.45;
  }
  if (movie.director) {
    const dirs = entry ? entry.directorListLower : splitPeopleFast(movie.director).map((d) => d.toLowerCase());
    if (dirs.length > 0) {
      let dirBest = 0;
      for (let i = 0; i < dirs.length; i++) {
        const dw = model.directorWeights[dirs[i]] || 0;
        if (Math.abs(dw) > Math.abs(dirBest)) dirBest = dw;
      }
      if (dirBest >= 0.75) strongPersonalCraftMatch = true;
      affinity += dirBest * 1.25;
    } else {
      const dw = model.directorWeights[movie.director.toLowerCase()] || 0;
      if (dw >= 0.75) strongPersonalCraftMatch = true;
      affinity += dw * 1.25;
    }
  }
  if (model.actorWeights && movie.cast) {
    let actorAff = 0;
    const castLower = entry ? entry.castListLower : splitPeopleFast(movie.cast).map((c) => c.toLowerCase());
    const maxCast = Math.min(3, castLower.length);
    for (let i = 0; i < maxCast; i++) {
      actorAff += model.actorWeights[castLower[i]] || 0;
    }
    if (actorAff >= 0.9) strongPersonalCraftMatch = true;
    affinity += Math.max(-1.2, Math.min(1.8, actorAff * 0.95));
  }

  // Thematic keyword DNA affinity (rewards fine-grained plot themes beyond coarse genre)
  if (model.keywordWeights && entry && entry.keywordSet.size > 0) {
    let kwAff = 0;
    for (const kw of entry.keywordSet) {
      const w = model.keywordWeights[kw];
      if (w) kwAff += w;
    }
    if (kwAff >= 0.65) strongPersonalCraftMatch = true;
    if (kwAff !== 0) {
      affinity += Math.max(-0.6, Math.min(1.1, kwAff * 0.45));
    }
  }

  // MIND / ComiRec Multi-Interest Max-Cluster Affinity (preserves secondary taste niches)
  let maxClusterBoost = 0;
  if (model.interestClusters && model.interestClusters.length > 0) {
    for (let c = 0; c < model.interestClusters.length; c++) {
      const cl = model.interestClusters[c];
      let cMatch = 0;
      for (let g = 0; g < cl.genres.length; g++) {
        if (genresLower.includes(cl.genres[g])) cMatch += 0.55;
      }
      for (let m = 0; m < cl.moods.length; m++) {
        if (moodsLower.includes(cl.moods[m])) cMatch += 0.45;
      }
      if (cMatch > maxClusterBoost) maxClusterBoost = cMatch;
    }
    maxClusterBoost = Math.min(0.14, maxClusterBoost * 0.11);
  }

  // Add learned Indian OTT platform affinity
  let platAffinity = 0;
  for (let i = 0; i < ott.indianKeys.length; i++) {
    const pw = model.platformWeights[ott.indianKeys[i]] || 0;
    if (pw > platAffinity) platAffinity = pw;
  }
  affinity += Math.min(1.2, platAffinity * 0.45);

  // Normalize affinity smoothly into [0, 1]
  const normAff = 1 / (1 + Math.exp(-affinity * 0.55));
  const band = RECSYS_CONTRACT.daily_rotation_band_width;
  const jitter =
    opts?.dailyPrefixHash !== undefined
      ? seededJitterWithPrefix(opts.dailyPrefixHash, movie.id)
      : seededJitter(`${dailyKey}:${movie.id}`);
  const daily = (jitter - 0.5) * band;
  const freshBonus = movie.is_new ? 0.03 : 0;

  // MACR / PDA Counterfactual Anti-Hype Popularity Debiasing:
  // Actively discounts mainstream OTT-promoted popularity bias when user has real taste signals,
  // while sparing titles with genuine personal craft/theme resonance.
  const defaultLambda =
    model.signalCount >= 4 ? 0.22 : model.signalCount >= 2 ? 0.14 : 0.04;
  const lambdaHype = opts?.antiHypeStrength ?? defaultLambda;
  const popPropensity = computePopularityPropensity(movie, opts?.stats);
  const craftShield = strongPersonalCraftMatch && normAff >= 0.7 ? 0.55 : 1.0;
  const antiHypeAdjustment = -lambdaHype * popPropensity * craftShield;

  // Prefer movies genuinely streaming on Indian OTTs over unavailable theatrical-only titles
  const indianOttAdjustment = ott.availableInIndia ? 0.09 : -0.14;

  // Weight shift: for users with real taste signals, prioritize true-taste affinity over generic quality/hype
  const tasteWeight = model.signalCount >= 3 ? 0.56 : 0.48;
  const qualityWeight = model.signalCount >= 3 ? 0.36 : 0.44;

  return (
    qa.calibratedQuality * qualityWeight +
    normAff * tasteWeight +
    maxClusterBoost +
    antiHypeAdjustment +
    freshBonus +
    indianOttAdjustment +
    daily
  );
}

/**
 * Steck KL-Calibrated MMR selector limiting repeated primary genres, matching the user's
 * real historical genre/language distribution `p(g)` (preventing 100% dominance by one genre),
 * AND enforcing the contract director fatigue cap (`maxPerDirector <= 2` per rail).
 */
export function calibratedMmr(
  candidates: Array<{ movie: Movie; score: number }>,
  limit: number = 20,
  opts?: {
    maxPerDirector?: number;
    targetGenreDist?: Record<string, number>;
    targetLangDist?: Record<string, number>;
    calibrationWeight?: number;
  }
): Movie[] {
  const maxPerDirector = opts?.maxPerDirector ?? RECSYS_CONTRACT.director_fatigue_cap_per_rail;
  const targetGenreDist = opts?.targetGenreDist;
  const targetLangDist = opts?.targetLangDist;
  const hasGenreCalibration = Boolean(targetGenreDist && Object.keys(targetGenreDist).length >= 2);
  const hasLangCalibration = Boolean(targetLangDist && Object.keys(targetLangDist).length >= 2);
  const calWeight = opts?.calibrationWeight ?? 0.16;

  const n = candidates.length;
  if (n === 0 || limit <= 0) return [];

  const sorted = [...candidates].sort((a, b) => b.score - a.score || a.movie.id - b.movie.id);
  const dirsList = new Array<string[]>(n);
  const pgs = new Array<string>(n);
  const lgs = new Array<string>(n);
  for (let i = 0; i < n; i++) {
    const m = sorted[i].movie;
    dirsList[i] = m.director ? splitPeopleFast(m.director).map((d) => d.toLowerCase()) : [];
    pgs[i] = (m.genres[0] || "").toLowerCase();
    lgs[i] = (m.original_language || m.lang_code || "").toLowerCase();
  }

  const used = new Uint8Array(n);
  const selected: Movie[] = [];
  const genreCounts: Record<string, number> = {};
  const langCounts: Record<string, number> = {};
  const directorCounts: Record<string, number> = {};
  let firstUnpicked = 0;

  while (selected.length < limit) {
    while (firstUnpicked < n && used[firstUnpicked]) firstUnpicked += 1;
    if (firstUnpicked >= n) break;

    let bestIdx = -1;
    let bestScore = -Infinity;
    let scanned = 0;
    const nextTotal = selected.length + 1;

    // Pass 1: inspect top 48 unpicked candidates respecting director fatigue cap across all co-directors
    for (let i = firstUnpicked; i < n && scanned < 48; i++) {
      if (used[i]) continue;
      scanned += 1;
      const dirs = dirsList[i];
      if (dirs.length > 0 && maxPerDirector > 0 && dirs.some((d) => (directorCounts[d] || 0) >= maxPerDirector)) {
        continue;
      }
      const pg = pgs[i];
      const lg = lgs[i];
      const basePenalty =
        (pg ? (genreCounts[pg] || 0) * 0.065 : 0) +
        (lg ? (langCounts[lg] || 0) * 0.025 : 0);

      // Steck Calibration marginal gain: reward genres/languages currently under-represented vs user's real history
      let steckAdjustment = 0;
      if (hasGenreCalibration && pg && targetGenreDist) {
        const targetP = targetGenreDist[pg] || 0;
        const currentQ = (genreCounts[pg] || 0) / nextTotal;
        const deficit = targetP - currentQ;
        steckAdjustment += Math.max(-0.14, Math.min(0.18, deficit * calWeight * 1.4));
      }
      if (hasLangCalibration && lg && targetLangDist) {
        const targetL = targetLangDist[lg] || 0;
        const currentL = (langCounts[lg] || 0) / nextTotal;
        const deficitL = targetL - currentL;
        steckAdjustment += Math.max(-0.08, Math.min(0.12, deficitL * calWeight));
      }

      const adj = sorted[i].score - basePenalty + steckAdjustment;
      if (adj > bestScore) {
        bestScore = adj;
        bestIdx = i;
      }
    }

    // Check outside initial window for any uncapped director before stopping
    if (bestIdx === -1 && maxPerDirector > 0) {
      for (let i = firstUnpicked; i < n; i++) {
        if (used[i]) continue;
        const dirs = dirsList[i];
        if (dirs.length === 0 || !dirs.some((d) => (directorCounts[d] || 0) >= maxPerDirector)) {
          bestIdx = i;
          break;
        }
      }
    }

    if (bestIdx === -1) break;

    used[bestIdx] = 1;
    selected.push(sorted[bestIdx].movie);
    const pg = pgs[bestIdx];
    const lg = lgs[bestIdx];
    const dirs = dirsList[bestIdx];
    if (pg) genreCounts[pg] = (genreCounts[pg] || 0) + 1;
    if (lg) langCounts[lg] = (langCounts[lg] || 0) + 1;
    for (let d = 0; d < dirs.length; d++) {
      directorCounts[dirs[d]] = (directorCounts[dirs[d]] || 0) + 1;
    }
  }

  return selected;
}

export interface RankFilterOptions {
  activePlatform?: string;
  activeLang?: "all" | "te" | "hi" | "en";
  activeMood?: string;
  /** Optional IDs already shown in higher-priority Home rails to avoid cross-rail duplication */
  seenIds?: Set<number>;
  /** Optional client/Neon semantic centroid similarity boosts in [0, 1] keyed by tmdb_id */
  semanticBoostById?: Record<number, number> | null;
}

/**
 * Multi-Interest Taste Clustering:
 * Extracts up to 3 distinct top positive genre interests from `TasteModel` so multi-genre
 * users receive balanced "Custom Made For You" coverage instead of one dominant genre
 * crowding out secondary interests.
 */
export function extractMultiInterestClusters(model: TasteModel, maxClusters: number = 3): string[] {
  const entries = Object.entries(model.genreWeights || {})
    .filter(([, w]) => w > 0.35)
    .sort((a, b) => b[1] - a[1]);
  return entries.slice(0, maxClusters).map(([g]) => g.toLowerCase());
}

function passesActiveFilters(mv: Movie, opts?: RankFilterOptions, entry?: ReturnType<typeof getCatalogFastIndex>["entries"][number]): boolean {
  if (!opts) return true;
  if (opts.activePlatform && opts.activePlatform !== "ALL") {
    if (!matchPlatformFilter(mv.platforms, opts.activePlatform)) return false;
  }
  const activeLang = opts.activeLang ?? "all";
  if (activeLang !== "all" && !matchesLanguageSelection(mv, activeLang)) {
    return false;
  }
  if (opts.activeMood && opts.activeMood !== "ALL") {
    const target = opts.activeMood.toLowerCase();
    if (entry) {
      if (!entry.moodSet.has(target)) return false;
    } else if (!mv.moods.some((m) => m.toLowerCase() === target)) {
      return false;
    }
  }
  return true;
}

export function rankTasteHome(
  catalog: Movie[],
  model: TasteModel,
  dailyKey: string = tasteDailyKey(),
  limit: number = 20,
  filters?: RankFilterOptions
): Movie[] {
  const fastIdx = getCatalogFastIndex(catalog);
  const dedupedEntries = fastIdx.getDedupedEntries(
    filters?.activeLang && filters.activeLang !== "all" ? filters.activeLang : model.dominantLang
  );
  const stats = fastIdx.qualityStats;
  const dailyPrefixHash = hashPrefix(dailyKey);
  const semanticBoostById = filters?.semanticBoostById ?? null;
  const clusters = extractMultiInterestClusters(model, 3);
  const secondaryClusters = clusters.length >= 2 ? new Set(clusters.slice(1)) : null;

  const scored: Array<{ movie: Movie; score: number }> = [];
  for (let i = 0; i < dedupedEntries.length; i++) {
    const entry = dedupedEntries[i];
    const mv = entry.movie;
    if (entry.yearNum < RECSYS_CONTRACT.min_release_year || !mv.is_released) continue;
    if (model.excludedIds.has(mv.id) || model.negativeIds.has(mv.id)) continue;
    if (filters?.seenIds && filters.seenIds.has(mv.id)) continue;
    if (!passesActiveFilters(mv, filters, entry)) continue;
    let score = tasteHomeScore(mv, model, dailyKey, {
      stats,
      preferredPlatform: filters?.activePlatform,
      entry,
      dailyPrefixHash,
    });
    if (semanticBoostById) {
      const sem = semanticBoostById[mv.id];
      if (typeof sem === "number" && sem > 0) {
        score += Math.min(1, sem) * 1.15;
      }
    }
    if (secondaryClusters && mv.genres.some((g) => secondaryClusters.has(g.toLowerCase()))) {
      score += 0.22;
    }
    scored.push({ movie: mv, score });
  }
  return calibratedMmr(scored, limit, {
    maxPerDirector: RECSYS_CONTRACT.surface_configs.home.max_per_director,
    targetGenreDist: model.genreDistribution,
    targetLangDist: model.langDistribution,
  });
}

/**
 * Client-side Personal Recommendations engine matching `recsys_models/muse_agent.py`.
 * Hard invariants:
 * - Zero leakage of rated, liked, watched, skipped, ignored, or disliked IDs
 * - year >= 2000 and is_released == true
 * - Statistical outlier damping via Empirical Bayes + MAD Z-score
 * - Accurate Indian OTT attribution (and exact unavailable notice when not on Indian OTTs)
 */
export function computeMuseDiscoveries(
  catalog: Movie[],
  model: TasteModel,
  topRankedIds: Set<number> = new Set(),
  limit: number = 8,
  filters?: RankFilterOptions
): MusePick[] {
  if (limit <= 0 || catalog.length === 0) return [];

  const prefLang =
    filters?.activeLang && filters.activeLang !== "all"
      ? filters.activeLang
      : model.dominantLang;
  const fastIdx = getCatalogFastIndex(catalog);
  const deduped = fastIdx.getDeduped(prefLang);
  const stats = fastIdx.qualityStats;
  const anchor = model.anchorMovie;
  const anchorGenres = new Set((anchor?.genres || []).map((g) => g.toLowerCase()));
  const anchorMoods = new Set((anchor?.moods || []).map((m) => m.toLowerCase()));
  const anchorDir = (anchor?.director || "").toLowerCase();
  const dominantLang = model.dominantLang;
  const dominantGenre = model.dominantGenre;

  const scored: MusePick[] = [];
  for (const mv of deduped) {
    const entry = fastIdx.entryById.get(mv.id);
    const yr = entry ? entry.yearNum : Number(mv.year);
    if (!Number.isFinite(yr) || yr < RECSYS_CONTRACT.min_release_year || !mv.is_released) continue;
    if (model.excludedIds.has(mv.id) || model.negativeIds.has(mv.id)) continue;
    if (!passesActiveFilters(mv, filters)) continue;

    const qa = entry ? entry.quality : assessMovieQualityAndOutliers(mv, stats);
    const ott =
      entry && (!filters?.activePlatform || filters.activePlatform === "ALL")
        ? entry.ott
        : assessIndianOttAvailability(mv, filters?.activePlatform);

    const mvGenres = entry ? entry.genresLower : mv.genres.map((g) => g.toLowerCase());
    const mvMoods = entry ? entry.moodsLower : mv.moods.map((m) => m.toLowerCase());
    const mvLang = (mv.lang_code || "").toLowerCase();

    let bridgeScore = 0;
    const bridgeTags: string[] = [];
    if (anchor) {
      if (anchorDir && (mv.director || "").toLowerCase() === anchorDir) {
        bridgeScore += 0.4;
        bridgeTags.push("craft");
      }
      const sharedMoods = mvMoods.filter((m) => anchorMoods.has(m));
      if (sharedMoods.length > 0) {
        bridgeScore += Math.min(0.4, 0.22 * sharedMoods.length);
        bridgeTags.push("mood");
      }
      const sharedGenres = mvGenres.filter((g) => anchorGenres.has(g));
      if (sharedGenres.length > 0) {
        bridgeScore += Math.min(0.25, 0.12 * sharedGenres.length);
        if (bridgeTags.length === 0) bridgeTags.push("energy");
      }
    }
    bridgeScore = Math.min(1, bridgeScore);

    const isCrossLang = Boolean(dominantLang && mvLang && mvLang !== dominantLang);
    const novelGenres = mvGenres.filter((g) => g !== dominantGenre);
    const noveltyScore = anchor
      ? Math.min(1, (isCrossLang ? 0.5 : 0.1) + (novelGenres.length > 0 ? 0.4 : 0.05))
      : 0.55;
    const exploreNudge = topRankedIds.has(mv.id) ? -0.06 : 0.08;
    const ottBoost = ott.availableInIndia ? 0.1 : -0.14;

    const total = Math.max(
      0,
      Math.min(
        1,
        0.42 * qa.calibratedQuality +
          0.28 * bridgeScore +
          0.26 * noveltyScore +
          exploreNudge +
          ottBoost
      )
    );

    const langLabel = LANG_LABELS[mvLang] || mvLang.toUpperCase();
    const genreLabel = novelGenres[0] || mvGenres[0] || "Pick";
    const capGenre = genreLabel.charAt(0).toUpperCase() + genreLabel.slice(1);
    const dnaPhrase = bridgeTags.length > 0 ? bridgeTags.slice(0, 2).join(" & ") : "tone & craft";
    const domLabel = dominantGenre
      ? dominantGenre.charAt(0).toUpperCase() + dominantGenre.slice(1)
      : "usual picks";

    let prefix = `Acclaimed ${capGenre} pick`;
    if (isCrossLang && langLabel) {
      prefix = `${langLabel} ${capGenre}`;
    } else if (dominantGenre && novelGenres.length > 0) {
      prefix = `Beyond ${domLabel} (${capGenre})`;
    }

    const shortAnchor = anchor
      ? anchor.title.length <= 28
        ? anchor.title
        : `${anchor.title.slice(0, 25).trimEnd()}...`
      : null;

    const ottPhrase = ott.availableInIndia
      ? `On ${ott.primaryShortLabel}`
      : INDIAN_OTT_UNAVAILABLE_MSG;

    const museReason = ott.availableInIndia
      ? shortAnchor
        ? `${ottPhrase} · ${prefix} matching ${dnaPhrase} of ${shortAnchor}`
        : `${ottPhrase} · ${prefix} for your watchlist`
      : INDIAN_OTT_UNAVAILABLE_MSG;

    scored.push({
      movie: mv,
      score: Number(total.toFixed(5)),
      noveltyScore: Number(noveltyScore.toFixed(4)),
      bridgeScore: Number(bridgeScore.toFixed(4)),
      anchorId: anchor ? anchor.id : null,
      anchorTitle: anchor ? anchor.title : null,
      museReason,
      availableInIndia: ott.availableInIndia,
      primaryOtt: ott.primaryShortLabel,
      availabilityMessage: ott.availabilityMessage,
    });
  }

  scored.sort(
    (a, b) => b.score - a.score || b.noveltyScore - a.noveltyScore || a.movie.id - b.movie.id
  );

  // Greedy diversity across languages, primary genres, and directors
  const maxDir = RECSYS_CONTRACT.surface_configs.muse.max_per_director;
  const selected: MusePick[] = [];
  const remaining = [...scored];
  const usedLangs: Record<string, number> = {};
  const usedGenres: Record<string, number> = {};
  const usedDirs: Record<string, number> = {};

  while (remaining.length > 0 && selected.length < limit) {
    let bestPos = -1;
    let bestAdj = -Infinity;
    const windowSize = Math.min(remaining.length, Math.max(limit * 6, 40));
    for (let i = 0; i < windowSize; i++) {
      const c = remaining[i];
      const dir = (c.movie.director || "").trim().toLowerCase();
      if (dir && maxDir > 0 && (usedDirs[dir] || 0) >= maxDir) continue;
      const lg = (c.movie.lang_code || "").toLowerCase();
      const pg = (c.movie.genres[0] || "").toLowerCase();
      const adj =
        c.score -
        (lg ? (usedLangs[lg] || 0) * 0.14 : 0) -
        (pg ? (usedGenres[pg] || 0) * 0.12 : 0);
      if (adj > bestAdj) {
        bestAdj = adj;
        bestPos = i;
      }
    }
    if (bestPos === -1) break;
    const pick = remaining.splice(bestPos, 1)[0];
    const lg = (pick.movie.lang_code || "").toLowerCase();
    const pg = (pick.movie.genres[0] || "").toLowerCase();
    const dir = (pick.movie.director || "").trim().toLowerCase();
    if (lg) usedLangs[lg] = (usedLangs[lg] || 0) + 1;
    if (pg) usedGenres[pg] = (usedGenres[pg] || 0) + 1;
    if (dir) usedDirs[dir] = (usedDirs[dir] || 0) + 1;
    selected.push(pick);
  }

  return selected;
}

export interface RankSurfaceOptions {
  limit?: number;
  dailyKey?: string;
  preferredLang?: string | null;
  activePlatform?: string;
  activeLang?: "all" | "te" | "hi" | "en";
  activeMood?: string;
  inProgressIds?: number[];
  inProgressEntries?: InProgressEntry[];
  profileData?: ProfileData;
  nowMs?: number;
  topRankedIds?: Set<number>;
  /** Optional cross-rail seen-set to avoid repeating cards shown in higher Home rails */
  seenIds?: Set<number>;
}

/**
 * 6-stage Meta/Instagram + xAI-inspired per-surface recommendation funnel:
 * 1. Candidate eligibility (year >= 2000, is_released, zero disliked/excluded, OTT/surface filters)
 * 2. Canonical dubbed-vs-original deduplication
 * 3. Surface-specific multi-signal scoring with Empirical Bayes + MAD outlier damping
 * 4. Calibrated MMR + director fatigue cap (<= 2 per director per rail)
 * 5. Deterministic daily rotation tie-breaking
 * 6. Plain-language surface + Indian OTT availability attribution
 */
export const DAILY_TASTE_PICKS_COUNT = 20;

export function rankSurface(
  surface: SurfaceId,
  catalog: Movie[],
  model: TasteModel,
  opts: RankSurfaceOptions = {}
): RankedCard[] {
  const limit = opts.limit ?? DAILY_TASTE_PICKS_COUNT;
  const dailyKey = opts.dailyKey ?? tasteDailyKey();
  const cfg = RECSYS_CONTRACT.surface_configs[surface];
  const minYear = RECSYS_CONTRACT.min_release_year;
  const preferredLang = opts.preferredLang ?? model.dominantLang;
  const filters: RankFilterOptions = {
    activePlatform: opts.activePlatform,
    activeLang: opts.activeLang,
    activeMood: opts.activeMood,
    seenIds: opts.seenIds,
  };

  if (limit <= 0 || catalog.length === 0) return [];

  const fastIdx = getCatalogFastIndex(catalog);

  if (surface === "home") {
    const picks = rankTasteHome(catalog, model, dailyKey, limit, filters);
    const stats = fastIdx.qualityStats;
    return picks.map((movie) => {
      const ott = assessIndianOttAvailability(movie, opts.activePlatform);
      return {
        movie,
        score: Number(
          tasteHomeScore(movie, model, dailyKey, {
            stats,
            preferredPlatform: opts.activePlatform,
          }).toFixed(4)
        ),
        reason: ott.availableInIndia ? ott.availabilityMessage : INDIAN_OTT_UNAVAILABLE_MSG,
        surface,
        availableInIndia: ott.availableInIndia,
        primaryOtt: ott.primaryShortLabel,
        availabilityMessage: ott.availabilityMessage,
      };
    });
  }

  if (surface === "muse") {
    const picks = computeMuseDiscoveries(catalog, model, opts.topRankedIds, limit, filters);
    return picks.map((p) => ({
      movie: p.movie,
      score: p.score,
      reason: p.museReason,
      surface,
      availableInIndia: p.availableInIndia,
      primaryOtt: p.primaryOtt,
      availabilityMessage: p.availabilityMessage,
    }));
  }

  if (surface === "continue_watching") {
    if (opts.profileData) {
      return buildContinueWatchingRail(catalog, opts.profileData, {
        activePlatform: opts.activePlatform,
        nowMs: opts.nowMs,
        limit,
        minYear,
      });
    }
    const ids = opts.inProgressIds || [];
    const entries = opts.inProgressEntries;
    if (entries && entries.length > 0) {
      const syntheticData: ProfileData = {
        ratings: {},
        ratingTs: {},
        likes: [],
        dislikes: Array.from(model.negativeIds),
        ignored: [],
        watched: [],
        watchlist: [],
        inProgress: entries,
        customItems: [],
        pendingShares: [],
        addons: [],
        events: [],
      };
      return buildContinueWatchingRail(catalog, syntheticData, {
        activePlatform: opts.activePlatform,
        nowMs: opts.nowMs,
        limit,
        minYear,
      });
    }
    if (ids.length === 0) return [];
    const byId = fastIdx.byId;
    const cards: RankedCard[] = [];
    for (let i = 0; i < ids.length && cards.length < limit; i++) {
      const mv = byId.get(ids[i]);
      if (!mv) continue;
      const yr = Number(mv.year);
      if (!Number.isFinite(yr) || yr < minYear || !mv.is_released) continue;
      // Never drop watchlisted or positively rated movies from Continue Watching;
      // exclude only explicit negative signals (disliked / ignored / <=2★).
      if (model.negativeIds.has(mv.id)) continue;
      const ott = assessIndianOttAvailability(mv, opts.activePlatform);
      cards.push({
        movie: mv,
        score: Number((1 - i * 0.02).toFixed(4)),
        reason: ott.availableInIndia ? `Resume on ${ott.primaryShortLabel}` : INDIAN_OTT_UNAVAILABLE_MSG,
        surface,
        availableInIndia: ott.availableInIndia,
        primaryOtt: ott.primaryShortLabel,
        availabilityMessage: ott.availabilityMessage,
      });
    }
    return cards;
  }

  const dedupedEntries = fastIdx.getDedupedEntries(preferredLang);
  const stats = fastIdx.qualityStats;
  const dailyPrefixHash = hashPrefix(dailyKey);
  const defaultPlat = !opts.activePlatform || opts.activePlatform === "ALL";

  if (surface === "weeknight_sub2h") {
    const maxRuntime = cfg.strict_max_runtime ?? 120;
    const scored: Array<{ movie: Movie; score: number }> = [];
    for (let i = 0; i < dedupedEntries.length; i++) {
      const entry = dedupedEntries[i];
      const mv = entry.movie;
      if (entry.yearNum < minYear || !mv.is_released) continue;
      if (model.excludedIds.has(mv.id) || model.negativeIds.has(mv.id)) continue;
      if (!passesActiveFilters(mv, filters, entry)) continue;
      // Strict contract: exclude missing/null/<=0 runtime AND runtime > 120
      if (
        typeof mv.runtime !== "number" ||
        !Number.isFinite(mv.runtime) ||
        mv.runtime <= 0 ||
        mv.runtime > maxRuntime
      ) {
        continue;
      }
      const base = tasteHomeScore(mv, model, dailyKey, {
        stats,
        preferredPlatform: opts.activePlatform,
        entry,
        dailyPrefixHash,
      });
      const paceBonus = Math.max(0, Math.min(1, (maxRuntime - mv.runtime) / 45)) * 0.12;
      scored.push({ movie: mv, score: base + paceBonus });
    }
    const picked = calibratedMmr(scored, limit, { maxPerDirector: cfg.max_per_director });
    const scoreMap = new Map(scored.map((s) => [s.movie.id, s.score]));
    return picked.map((movie) => {
      const entry = fastIdx.entryById.get(movie.id);
      const ott = entry && defaultPlat ? entry.ott : assessIndianOttAvailability(movie, opts.activePlatform);
      return {
        movie,
        score: Number((scoreMap.get(movie.id) || 0).toFixed(4)),
        reason: ott.availableInIndia
          ? `${movie.runtime} min · On ${ott.primaryShortLabel}`
          : INDIAN_OTT_UNAVAILABLE_MSG,
        surface,
        availableInIndia: ott.availableInIndia,
        primaryOtt: ott.primaryShortLabel,
        availabilityMessage: ott.availabilityMessage,
      };
    });
  }

  if (surface === "trending_velocity") {
    const tasteWeight =
      model.signalCount >= 3 ? 0.38 : model.signalCount >= 1 ? 0.3 : 0.22;
    const scored: Array<{ movie: Movie; score: number }> = [];
    for (let i = 0; i < dedupedEntries.length; i++) {
      const entry = dedupedEntries[i];
      const mv = entry.movie;
      if (entry.yearNum < minYear || !mv.is_released) continue;
      if (model.excludedIds.has(mv.id) || model.negativeIds.has(mv.id)) continue;
      if (!passesActiveFilters(mv, filters, entry)) continue;

      const qa = entry.quality;
      const ott = defaultPlat ? entry.ott : assessIndianOttAvailability(mv, opts.activePlatform);
      const vel = typeof mv.social?.velocity_score === "number" ? mv.social.velocity_score : null;
      const badge = mv.social?.trend_badge ?? null;
      const hasLiveBuzz = mv.buzz_source === "live" || vel !== null;
      const rawVel = vel !== null ? Math.max(-1, Math.min(3, vel)) : 0;
      const velNorm = vel !== null ? 1 / (1 + Math.exp(-rawVel * 1.1)) : 0.45;
      const badgeBoost = badge === "rising" ? 0.22 : badge === "falling" ? -0.1 : 0;
      const fresh = mv.is_new ? 0.12 : (mv.freshness || 0) * 0.08;
      const taste = tasteHomeScore(mv, model, dailyKey, {
        stats,
        preferredPlatform: opts.activePlatform,
        entry,
        dailyPrefixHash,
      });
      const ottBoost = ott.availableInIndia ? 0.08 : -0.12;

      const s =
        (hasLiveBuzz ? velNorm * 0.44 : 0.18) +
        badgeBoost +
        taste * tasteWeight +
        qa.calibratedQuality * 0.22 +
        fresh +
        ottBoost;
      scored.push({ movie: mv, score: s });
    }
    const picked = calibratedMmr(scored, limit, { maxPerDirector: cfg.max_per_director });
    const scoreMap = new Map(scored.map((s) => [s.movie.id, s.score]));
    return picked.map((movie) => {
      const badge = movie.social?.trend_badge;
      const entry = fastIdx.entryById.get(movie.id);
      const ott = entry && defaultPlat ? entry.ott : assessIndianOttAvailability(movie, opts.activePlatform);
      const reason = !ott.availableInIndia
        ? INDIAN_OTT_UNAVAILABLE_MSG
        : badge === "rising"
          ? `Rising this week · On ${ott.primaryShortLabel}`
          : movie.is_new
            ? `Fresh on ${ott.primaryShortLabel}`
            : `Popular on ${ott.primaryShortLabel}`;
      return {
        movie,
        score: Number((scoreMap.get(movie.id) || 0).toFixed(4)),
        reason,
        surface,
        availableInIndia: ott.availableInIndia,
        primaryOtt: ott.primaryShortLabel,
        availabilityMessage: ott.availabilityMessage,
      };
    });
  }

  if (surface === "because_you_watched") {
    const anchor = model.anchorMovie;
    if (!anchor) return [];

    const anchorEntry = fastIdx.entryById.get(anchor.id);
    const anchorGenres = anchorEntry ? anchorEntry.genreSet : new Set(anchor.genres.map((g) => g.toLowerCase()));
    const anchorMoods = anchorEntry ? anchorEntry.moodSet : new Set(anchor.moods.map((m) => m.toLowerCase()));
    const anchorDirs = anchorEntry
      ? new Set(anchorEntry.directorListLower)
      : new Set(splitPeopleFast(anchor.director).map((d) => d.toLowerCase()));
    const anchorActors = new Set(
      String(anchor.cast || "")
        .split(",")
        .map((c) => c.trim().toLowerCase())
        .filter((c) => c.length > 2)
        .slice(0, 5)
    );
    const anchorKeywords = new Set(
      (anchor.keywords || []).map((k) => k.trim().toLowerCase()).filter(Boolean)
    );
    const anchorLang = (anchor.lang_code || "").toLowerCase();
    const bywPrefixHash = hashPrefix(`${dailyKey}:byw`);

    const scored: Array<{ movie: Movie; score: number }> = [];
    for (let i = 0; i < dedupedEntries.length; i++) {
      const entry = dedupedEntries[i];
      const mv = entry.movie;
      if (mv.id === anchor.id) continue;
      if (entry.yearNum < minYear || !mv.is_released) continue;
      if (model.excludedIds.has(mv.id) || model.negativeIds.has(mv.id)) continue;
      if (!passesActiveFilters(mv, filters, entry)) continue;

      let sim = 0;
      for (let g = 0; g < entry.genresLower.length; g++) {
        if (anchorGenres.has(entry.genresLower[g])) sim += 0.28;
      }
      for (let m = 0; m < entry.moodsLower.length; m++) {
        if (anchorMoods.has(entry.moodsLower[m])) sim += 0.32;
      }
      if (anchorDirs.size > 0 && entry.directorListLower.some((d) => anchorDirs.has(d))) {
        sim += 0.45;
      }
      if (anchorActors.size > 0 && entry.castListLower.length > 0) {
        let sharedCast = 0;
        for (let a = 0; a < entry.castListLower.length; a++) {
          if (anchorActors.has(entry.castListLower[a])) sharedCast += 1;
        }
        if (sharedCast > 0) sim += Math.min(0.42, sharedCast * 0.24);
      }
      if (anchorKeywords.size > 0 && entry.keywordSet.size > 0) {
        let sharedKw = 0;
        for (const kw of entry.keywordSet) {
          if (anchorKeywords.has(kw)) sharedKw += 1;
        }
        if (sharedKw > 0) sim += Math.min(0.36, sharedKw * 0.12);
      }
      if (anchorLang && (mv.lang_code || "").toLowerCase() === anchorLang) {
        sim += 0.12;
      }
      if (sim <= 0.15) continue;

      const qa = entry.quality;
      const ott = defaultPlat ? entry.ott : assessIndianOttAvailability(mv, opts.activePlatform);
      const daily = (seededJitterWithPrefix(bywPrefixHash, mv.id) - 0.5) * 0.04;
      const ottBoost = ott.availableInIndia ? 0.08 : -0.12;
      const taste = tasteHomeScore(mv, model, dailyKey, {
        stats,
        preferredPlatform: opts.activePlatform,
        entry,
        dailyPrefixHash,
      });
      scored.push({
        movie: mv,
        score: Math.min(1.65, sim) * 0.52 + taste * 0.24 + qa.calibratedQuality * 0.28 + ottBoost + daily,
      });
    }

    const picked = calibratedMmr(scored, limit, { maxPerDirector: cfg.max_per_director });
    const scoreMap = new Map(scored.map((s) => [s.movie.id, s.score]));
    return picked.map((movie) => {
      const entry = fastIdx.entryById.get(movie.id);
      const ott = entry && defaultPlat ? entry.ott : assessIndianOttAvailability(movie, opts.activePlatform);
      return {
        movie,
        score: Number((scoreMap.get(movie.id) || 0).toFixed(4)),
        reason: ott.availableInIndia
          ? `On ${ott.primaryShortLabel} · Because you liked ${anchor.title}`
          : INDIAN_OTT_UNAVAILABLE_MSG,
        surface,
        availableInIndia: ott.availableInIndia,
        primaryOtt: ott.primaryShortLabel,
        availabilityMessage: ott.availabilityMessage,
      };
    });
  }

  return [];
}

export interface RankMoviePoolOptions {
  activePlatform?: string;
  limit?: number;
  /** Exclude watched/rated/watchlist items (default true). Disliked/ignored are ALWAYS excluded. */
  excludeWatched?: boolean;
  /** Allow unseen-empty curated rails (e.g. Classics/Upcoming) to backfill with non-disliked items. */
  allowWatchedFallback?: boolean;
  /** Allow unreleased upcoming OTT titles (only for Upcoming on OTT rail). */
  allowUnreleased?: boolean;
  /** Extra IDs to strictly suppress (e.g. profile.ignored). */
  ignoredIds?: Set<number>;
  /** Extra per-movie boost (e.g., freshness boost for Just Added). */
  extraBonus?: (movie: Movie) => number;
}

/**
 * Ranks any curated Home rail pool (Just Added, Top Picks, Classics, South Dubs, Upcoming)
 * according to the user's Taste DNA, ratings, likes, dislikes, and Indian OTT availability.
 * Strictly enforces year >= 2000 and zero disliked/ignored leakage.
 */
export function rankMoviePoolForTaste(
  movies: Movie[],
  model: TasteModel,
  dailyKey: string = tasteDailyKey(),
  opts: RankMoviePoolOptions = {}
): Movie[] {
  if (!movies || movies.length === 0) return [];
  const minYear = RECSYS_CONTRACT.min_release_year;
  const excludeWatched = opts.excludeWatched ?? true;
  const allowWatchedFallback = opts.allowWatchedFallback ?? true;
  const allowUnreleased = opts.allowUnreleased ?? false;
  const ignoredIds = opts.ignoredIds;

  const fastIdx = getCatalogFastIndex(movies);
  const stats = fastIdx.qualityStats;
  const dailyPrefixHash = hashPrefix(dailyKey);

  const unseenScored: Array<{ movie: Movie; score: number }> = [];
  const watchedFallback: Array<{ movie: Movie; score: number }> = [];
  const seen = new Set<number>();

  for (let i = 0; i < movies.length; i++) {
    const mv = movies[i];
    if (!mv || !Number.isFinite(mv.id) || seen.has(mv.id)) continue;
    seen.add(mv.id);

    const yr = Number(mv.year);
    if (!Number.isFinite(yr) || yr < minYear) continue;
    if (!allowUnreleased && !mv.is_released) continue;
    if (model.negativeIds.has(mv.id)) continue;
    if (ignoredIds && ignoredIds.has(mv.id)) continue;

    const entry = fastIdx.entryById.get(mv.id);
    const baseScore = tasteHomeScore(mv, model, dailyKey, {
      stats,
      preferredPlatform: opts.activePlatform,
      entry,
      dailyPrefixHash,
    });
    const bonus = opts.extraBonus ? opts.extraBonus(mv) : 0;
    const total = baseScore + bonus;

    if (excludeWatched && model.excludedIds.has(mv.id)) {
      if (allowWatchedFallback) {
        watchedFallback.push({ movie: mv, score: total - 0.15 });
      }
      continue;
    }
    unseenScored.push({ movie: mv, score: total });
  }

  const targetLimit = opts.limit ?? Math.max(unseenScored.length, watchedFallback.length);
  const maxPerDirector = RECSYS_CONTRACT.surface_configs.home.max_per_director;

  if (opts.limit && unseenScored.length >= Math.min(4, opts.limit)) {
    return calibratedMmr(unseenScored, opts.limit, { maxPerDirector });
  }

  const primary =
    unseenScored.length > 0
      ? opts.limit
        ? calibratedMmr(unseenScored, opts.limit, { maxPerDirector })
        : [...unseenScored].sort((a, b) => b.score - a.score || a.movie.id - b.movie.id).map((s) => s.movie)
      : [];

  if (!allowWatchedFallback || watchedFallback.length === 0 || primary.length >= targetLimit) {
    return primary;
  }

  const remaining = targetLimit - primary.length;
  const fallback =
    opts.limit
      ? calibratedMmr(watchedFallback, remaining, { maxPerDirector })
      : [...watchedFallback].sort((a, b) => b.score - a.score || a.movie.id - b.movie.id).map((s) => s.movie);

  return [...primary, ...fallback].slice(0, targetLimit);
}

/**
 * OTT-Inspired Rail 1 (Anti-Hype Counterfactual Discovery):
 * "Hidden Gems Below the Hype" — High Bayesian craft quality + strong personal taste fit
 * with aggressive MACR popularity debiasing (`antiHypeStrength: 0.44`) to escape mainstream promo titles.
 */
export function rankAntiHypeHiddenGems(
  catalog: Movie[],
  model: TasteModel,
  dailyKey: string = tasteDailyKey(),
  limit: number = 14,
  filters?: RankFilterOptions
): Movie[] {
  const fastIdx = getCatalogFastIndex(catalog);
  const dedupedEntries = fastIdx.getDedupedEntries(
    filters?.activeLang && filters.activeLang !== "all" ? filters.activeLang : model.dominantLang
  );
  const stats = fastIdx.qualityStats;
  const dailyPrefixHash = hashPrefix(`${dailyKey}:gems`);
  const scored: Array<{ movie: Movie; score: number }> = [];

  for (let i = 0; i < dedupedEntries.length; i++) {
    const entry = dedupedEntries[i];
    const mv = entry.movie;
    if (entry.yearNum < RECSYS_CONTRACT.min_release_year || !mv.is_released) continue;
    if (model.excludedIds.has(mv.id) || model.negativeIds.has(mv.id)) continue;
    if (filters?.seenIds && filters.seenIds.has(mv.id)) continue;
    if (!passesActiveFilters(mv, filters, entry)) continue;
    // Must be genuinely acclaimed (quality floor) and not a mega-blockbuster
    if (entry.quality.calibratedQuality < 0.56) continue;
    const propensity = computePopularityPropensity(mv, stats);
    if (propensity > 0.78) continue;

    const base = tasteHomeScore(mv, model, dailyKey, {
      stats,
      preferredPlatform: filters?.activePlatform,
      entry,
      dailyPrefixHash,
      antiHypeStrength: 0.44,
    });
    const gemBonus = (1 - propensity) * 0.16 + (entry.quality.calibratedQuality - 0.55) * 0.25;
    scored.push({ movie: mv, score: base + gemBonus });
  }

  return calibratedMmr(scored, limit, {
    maxPerDirector: 2,
    targetGenreDist: model.genreDistribution,
    targetLangDist: model.langDistribution,
  });
}

/**
 * OTT-Inspired Rail 2 (Prime Video "Included With Your Subscriptions"):
 * "Included on Your OTTs Tonight" — Strictly filtered to user's connected/frequently-used
 * Indian OTT subscriptions (Netflix, Prime Video, JioHotstar, Apple TV+, etc.), ranked by True-Taste Anti-Hype.
 */
export function rankIncludedOnUserOtts(
  catalog: Movie[],
  model: TasteModel,
  connectedOtts: string[] = [],
  dailyKey: string = tasteDailyKey(),
  limit: number = 14,
  filters?: RankFilterOptions
): { ottLabels: string[]; movies: Movie[] } {
  const ottKeySet = new Set<string>();
  for (const raw of connectedOtts) {
    const k = normalizeOttKey(raw);
    if (k && k !== "other") ottKeySet.add(k);
  }
  // Also learn user's active OTTs from platformWeights
  const learnedKeys = Object.entries(model.platformWeights || {})
    .filter(([, w]) => w >= 0.4)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([k]) => k);
  for (const k of learnedKeys) {
    if (k && k !== "other") ottKeySet.add(k);
  }
  if (ottKeySet.size === 0) {
    // Priority household OTT defaults: Netflix, Prime Video, JioHotstar, Apple TV+
    ottKeySet.add("netflix");
    ottKeySet.add("prime");
    ottKeySet.add("hotstar");
    ottKeySet.add("appletv");
  }

  const fastIdx = getCatalogFastIndex(catalog);
  const dedupedEntries = fastIdx.getDedupedEntries(
    filters?.activeLang && filters.activeLang !== "all" ? filters.activeLang : model.dominantLang
  );
  const stats = fastIdx.qualityStats;
  const dailyPrefixHash = hashPrefix(`${dailyKey}:myotts`);
  const scored: Array<{ movie: Movie; score: number }> = [];

  for (let i = 0; i < dedupedEntries.length; i++) {
    const entry = dedupedEntries[i];
    const mv = entry.movie;
    if (entry.yearNum < RECSYS_CONTRACT.min_release_year || !mv.is_released) continue;
    if (model.excludedIds.has(mv.id) || model.negativeIds.has(mv.id)) continue;
    if (filters?.seenIds && filters.seenIds.has(mv.id)) continue;
    if (!passesActiveFilters(mv, filters, entry)) continue;
    if (!entry.ott.availableInIndia) continue;
    if (!entry.ott.indianKeys.some((k) => ottKeySet.has(k))) continue;

    const score = tasteHomeScore(mv, model, dailyKey, {
      stats,
      preferredPlatform: filters?.activePlatform,
      entry,
      dailyPrefixHash,
      antiHypeStrength: 0.24,
    });
    scored.push({ movie: mv, score });
  }

  const labelMap: Record<string, string> = {
    netflix: "Netflix",
    prime: "Prime Video",
    hotstar: "JioHotstar",
    appletv: "Apple TV+",
    zee5: "ZEE5",
    sonyliv: "SonyLIV",
    aha: "aha",
    jiocinema: "JioCinema",
  };
  const ottLabels = Array.from(ottKeySet)
    .slice(0, 4)
    .map((k) => labelMap[k] || k.toUpperCase());

  return {
    ottLabels,
    movies: calibratedMmr(scored, limit, {
      maxPerDirector: 2,
      targetGenreDist: model.genreDistribution,
      targetLangDist: model.langDistribution,
    }),
  };
}

/**
 * OTT-Inspired Rail 3 (Apple TV+ "Director & Auteur Spotlight"):
 * Highlights a filmmaker the user clearly loves (or a top acclaimed director matching their taste)
 * along with their acclaimed works in the catalog.
 */
export function rankDirectorSpotlight(
  catalog: Movie[],
  model: TasteModel,
  dailyKey: string = tasteDailyKey(),
  limit: number = 10,
  filters?: RankFilterOptions
): { director: string; movies: Movie[] } | null {
  const fastIdx = getCatalogFastIndex(catalog);
  const dedupedEntries = fastIdx.getDedupedEntries(
    filters?.activeLang && filters.activeLang !== "all" ? filters.activeLang : model.dominantLang
  );
  const stats = fastIdx.qualityStats;
  const dailyPrefixHash = hashPrefix(`${dailyKey}:auteur`);

  // Candidate directors: first user's positively weighted directors, then top matching directors
  const candidateDirs = (model.topDirectors || []).map((d) => d.name);

  for (const dirLower of candidateDirs) {
    const matches: Array<{ movie: Movie; score: number }> = [];
    let displayDir = "";
    for (let i = 0; i < dedupedEntries.length; i++) {
      const entry = dedupedEntries[i];
      const mv = entry.movie;
      if (entry.yearNum < RECSYS_CONTRACT.min_release_year || !mv.is_released) continue;
      if (model.negativeIds.has(mv.id)) continue;
      if (!passesActiveFilters(mv, filters, entry)) continue;
      const idx = entry.directorListLower.indexOf(dirLower);
      if (idx === -1) continue;
      if (!displayDir) displayDir = entry.directorList[idx] || mv.director || dirLower;
      const unseenBonus = model.excludedIds.has(mv.id) ? -0.18 : 0.14;
      const score =
        tasteHomeScore(mv, model, dailyKey, {
          stats,
          preferredPlatform: filters?.activePlatform,
          entry,
          dailyPrefixHash,
        }) + unseenBonus;
      matches.push({ movie: mv, score });
    }
    if (matches.length >= 2) {
      matches.sort((a, b) => b.score - a.score || a.movie.id - b.movie.id);
      return {
        director: displayDir,
        movies: matches.slice(0, limit).map((m) => m.movie),
      };
    }
  }
  return null;
}

/**
 * OTT-Inspired Rail 4 (Netflix "Watch It Again" Comfort Revisit):
 * Surfaces the user's highest-rated (4-5★) and explicitly liked titles that are safe to revisit
 * (never disliked, never abandoned), ordered by fondness and revisit readiness.
 */
export function rankComfortRevisit(
  catalog: Movie[],
  model: TasteModel,
  profileData: ProfileData,
  limit: number = 12,
  filters?: RankFilterOptions
): Movie[] {
  const fastIdx = getCatalogFastIndex(catalog);
  const scored: Array<{ movie: Movie; score: number }> = [];
  const candidateIds = new Set<number>([
    ...profileData.likes,
    ...Object.entries(profileData.ratings || {})
      .filter(([, s]) => Number(s) >= 4)
      .map(([id]) => Number(id)),
  ]);

  const nowMs = Date.now();
  for (const id of candidateIds) {
    if (model.negativeIds.has(id) || model.abandonedIds?.has(id)) continue;
    const entry = fastIdx.entryById.get(id);
    if (!entry) continue;
    const mv = entry.movie;
    if (entry.yearNum < RECSYS_CONTRACT.min_release_year || !mv.is_released) continue;
    if (!passesActiveFilters(mv, filters, entry)) continue;
    const stars = Number(profileData.ratings?.[String(id)] || 0);
    const ts = Number(profileData.ratingTs?.[String(id)] || 0);
    const ageDays = ts > 0 ? Math.max(0, (nowMs - ts) / 86_400_000) : 45;
    // Older 5-star favorites get higher revisit readiness than something rated 1 hour ago
    const revisitReadiness = Math.min(1.0, ageDays / 45);
    const ottBoost = entry.ott.availableInIndia ? 0.25 : 0;
    const score = (stars === 5 ? 1.8 : stars === 4 ? 1.25 : 1.0) + revisitReadiness * 0.45 + ottBoost;
    scored.push({ movie: mv, score });
  }

  scored.sort((a, b) => b.score - a.score || a.movie.id - b.movie.id);
  return scored.slice(0, limit).map((s) => s.movie);
}

/**
 * Multi-Interest Cluster #2 "Because You Loved [Anchor 2]":
 * Gives users with diverse tastes a dedicated second anchor rail (e.g., if primary anchor is
 * a dark crime thriller, secondary rail spotlights their feel-good comedy/sci-fi cluster).
 */
export function rankSecondaryBecauseYouLoved(
  catalog: Movie[],
  model: TasteModel,
  dailyKey: string = tasteDailyKey(),
  limit: number = 14,
  filters?: RankFilterOptions
): { anchor: Movie; clusterLabel: string; movies: Movie[] } | null {
  const clusters = model.interestClusters || [];
  const primaryId = model.anchorMovie?.id ?? -1;
  const secondary = clusters.find((c) => c.anchorMovie && c.anchorMovie.id !== primaryId);
  if (!secondary?.anchorMovie) return null;

  const altModel: TasteModel = {
    ...model,
    anchorMovie: secondary.anchorMovie,
  };
  const cards = rankSurface("because_you_watched", catalog, altModel, {
    limit,
    dailyKey,
    activePlatform: filters?.activePlatform,
    activeLang: filters?.activeLang,
    activeMood: filters?.activeMood,
    seenIds: filters?.seenIds,
  });
  if (cards.length < 3) return null;
  return {
    anchor: secondary.anchorMovie,
    clusterLabel: secondary.label,
    movies: cards.map((c) => c.movie),
  };
}


