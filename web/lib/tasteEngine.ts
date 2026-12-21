import type { Movie, MusePick, ProfileData, TasteModel } from "./types";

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

/**
 * Exponential recency decay with ~45-day half-life.
 */
export function ratingRecencyWeight(tsMs: number | undefined, nowMs: number = Date.now()): number {
  if (!tsMs || tsMs <= 0) return 0.7;
  const ageDays = Math.max(0, (nowMs - tsMs) / (1000 * 60 * 60 * 24));
  return Math.max(0.35, Math.min(1.0, Math.pow(0.5, ageDays / 45)));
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

  const positiveIds = new Set<number>(data.likes);
  const negativeIds = new Set<number>(data.dislikes);
  const excludedIds = new Set<number>([...data.dislikes, ...data.ignored, ...data.watched]);

  let anchorMovie: Movie | null = null;
  let anchorScore = -1;
  let ratedCount = 0;

  const bump = (bucket: Record<string, number>, key: string, delta: number) => {
    const k = key.trim().toLowerCase();
    if (!k) return;
    bucket[k] = (bucket[k] || 0) + delta;
  };

  for (const [idStr, rawStars] of Object.entries(data.ratings)) {
    const mid = Number(idStr);
    const stars = Number(rawStars);
    if (!Number.isInteger(mid) || !Number.isFinite(stars) || stars < 1) continue;
    ratedCount += 1;
    excludedIds.add(mid);
    const mv = moviesById.get(mid);
    const recency = ratingRecencyWeight(data.ratingTs[idStr], nowMs);

    if (stars >= 4) {
      positiveIds.add(mid);
      const strength = (stars === 5 ? 1.5 : 1.0) * recency;
      if (mv) {
        if (strength > anchorScore) {
          anchorScore = strength;
          anchorMovie = mv;
        }
        mv.genres.forEach((g) => bump(genreWeights, g, strength));
        mv.moods.forEach((m) => bump(moodWeights, m, strength * 1.1));
        if (mv.lang_code) bump(langWeights, mv.lang_code, strength * 0.8);
        if (mv.director) bump(directorWeights, mv.director, strength * 1.4);
      }
    } else if (stars <= 2) {
      negativeIds.add(mid);
      const penalty = (stars === 1 ? -1.4 : -0.8) * recency;
      if (mv) {
        mv.genres.forEach((g) => bump(genreWeights, g, penalty * 0.6));
        mv.moods.forEach((m) => bump(moodWeights, m, penalty * 0.7));
        if (mv.director) bump(directorWeights, mv.director, penalty);
      }
    }
  }

  for (const mid of data.likes) {
    excludedIds.add(mid);
    if (String(mid) in data.ratings) continue;
    const mv = moviesById.get(mid);
    if (!mv) continue;
    if (0.85 > anchorScore) {
      anchorScore = 0.85;
      anchorMovie = mv;
    }
    mv.genres.forEach((g) => bump(genreWeights, g, 0.8));
    mv.moods.forEach((m) => bump(moodWeights, m, 0.9));
    if (mv.lang_code) bump(langWeights, mv.lang_code, 0.5);
  }

  for (const mid of data.dislikes) {
    if (String(mid) in data.ratings) continue;
    const mv = moviesById.get(mid);
    if (!mv) continue;
    mv.genres.forEach((g) => bump(genreWeights, g, -0.5));
    mv.moods.forEach((m) => bump(moodWeights, m, -0.6));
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

  const dnaTags: string[] = [];
  Object.entries(moodWeights)
    .filter(([, v]) => v > 0.3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .forEach(([k]) => dnaTags.push(k.charAt(0).toUpperCase() + k.slice(1)));
  Object.entries(genreWeights)
    .filter(([, v]) => v > 0.3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .forEach(([k]) => {
      const lbl = k.charAt(0).toUpperCase() + k.slice(1);
      if (!dnaTags.includes(lbl)) dnaTags.push(lbl);
    });

  return {
    anchorMovie,
    genreWeights,
    moodWeights,
    langWeights,
    directorWeights,
    positiveIds,
    negativeIds,
    excludedIds,
    ratedCount,
    dominantGenre,
    dominantMood,
    dominantLang,
    dnaTags: dnaTags.slice(0, 4),
  };
}

export function tasteHomeScore(
  movie: Movie,
  model: TasteModel,
  dailyKey: string
): number {
  const quality = Math.max(0, Math.min(1, movie.bayesian_quality || 0.5));
  let affinity = 0;
  for (const g of movie.genres) affinity += model.genreWeights[g.toLowerCase()] || 0;
  for (const m of movie.moods) affinity += (model.moodWeights[m.toLowerCase()] || 0) * 1.15;
  if (movie.lang_code) affinity += (model.langWeights[movie.lang_code.toLowerCase()] || 0) * 0.4;
  if (movie.director) affinity += (model.directorWeights[movie.director.toLowerCase()] || 0) * 1.25;

  // Normalize affinity smoothly into [0, 1]
  const normAff = 1 / (1 + Math.exp(-affinity * 0.55));
  const daily = (seededJitter(`${dailyKey}:${movie.id}`) - 0.5) * 0.08;
  const freshBonus = movie.is_new ? 0.06 : 0;
  return quality * 0.38 + normAff * 0.56 + freshBonus + daily;
}

/**
 * Calibrated MMR selector limiting repeated primary genres so rails stay varied.
 */
export function calibratedMmr(
  candidates: Array<{ movie: Movie; score: number }>,
  limit: number = 20
): Movie[] {
  const remaining = [...candidates].sort((a, b) => b.score - a.score);
  const selected: Movie[] = [];
  const genreCounts: Record<string, number> = {};
  const langCounts: Record<string, number> = {};

  while (remaining.length > 0 && selected.length < limit) {
    const windowSize = Math.min(remaining.length, 40);
    let bestIdx = 0;
    let bestScore = -Infinity;

    for (let i = 0; i < windowSize; i++) {
      const cand = remaining[i];
      const pg = (cand.movie.genres[0] || "").toLowerCase();
      const lg = (cand.movie.lang_code || "").toLowerCase();
      const penalty =
        (pg ? (genreCounts[pg] || 0) * 0.07 : 0) +
        (lg ? (langCounts[lg] || 0) * 0.03 : 0);
      const adj = cand.score - penalty;
      if (adj > bestScore) {
        bestScore = adj;
        bestIdx = i;
      }
    }

    const picked = remaining.splice(bestIdx, 1)[0];
    selected.push(picked.movie);
    const pg = (picked.movie.genres[0] || "").toLowerCase();
    const lg = (picked.movie.lang_code || "").toLowerCase();
    if (pg) genreCounts[pg] = (genreCounts[pg] || 0) + 1;
    if (lg) langCounts[lg] = (langCounts[lg] || 0) + 1;
  }

  return selected;
}

export function rankTasteHome(
  catalog: Movie[],
  model: TasteModel,
  dailyKey: string = tasteDailyKey(),
  limit: number = 20
): Movie[] {
  const scored: Array<{ movie: Movie; score: number }> = [];
  for (const mv of catalog) {
    const yr = Number(mv.year);
    if (!Number.isFinite(yr) || yr < 2000 || !mv.is_released) continue;
    if (model.excludedIds.has(mv.id) || model.negativeIds.has(mv.id)) continue;
    scored.push({ movie: mv, score: tasteHomeScore(mv, model, dailyKey) });
  }
  return calibratedMmr(scored, limit);
}

/**
 * Client-side Muse Serendipity engine matching `recsys_models/muse_agent.py`.
 * Hard invariants:
 * - Zero leakage of rated, liked, watched, skipped, ignored, or disliked IDs
 * - year >= 2000 and is_released == true
 * - Plain-language bridge explanation naming the shared DNA and anchor title
 */
export function computeMuseDiscoveries(
  catalog: Movie[],
  model: TasteModel,
  topRankedIds: Set<number> = new Set(),
  limit: number = 8
): MusePick[] {
  if (limit <= 0 || catalog.length === 0) return [];

  const anchor = model.anchorMovie;
  const anchorGenres = new Set((anchor?.genres || []).map((g) => g.toLowerCase()));
  const anchorMoods = new Set((anchor?.moods || []).map((m) => m.toLowerCase()));
  const anchorDir = (anchor?.director || "").toLowerCase();
  const dominantLang = model.dominantLang;
  const dominantGenre = model.dominantGenre;

  const scored: MusePick[] = [];
  for (const mv of catalog) {
    const yr = Number(mv.year);
    if (!Number.isFinite(yr) || yr < 2000 || !mv.is_released) continue;
    if (model.excludedIds.has(mv.id) || model.negativeIds.has(mv.id)) continue;

    const quality = Math.max(0, Math.min(1, mv.bayesian_quality || 0.5));
    const mvGenres = mv.genres.map((g) => g.toLowerCase());
    const mvMoods = mv.moods.map((m) => m.toLowerCase());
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
      ? Math.min(1, (isCrossLang ? 0.52 : 0.08) + (novelGenres.length > 0 ? 0.42 : 0.05))
      : 0.65;
    const exploreNudge = topRankedIds.has(mv.id) ? -0.06 : 0.08;

    const total = Math.max(
      0,
      Math.min(1, 0.34 * quality + 0.3 * bridgeScore + 0.36 * noveltyScore + exploreNudge)
    );

    const langLabel = LANG_LABELS[mvLang] || mvLang.toUpperCase();
    const genreLabel = (novelGenres[0] || mvGenres[0] || "Pick");
    const capGenre = genreLabel.charAt(0).toUpperCase() + genreLabel.slice(1);
    const dnaPhrase = bridgeTags.length > 0 ? bridgeTags.slice(0, 2).join(" & ") : "tone & craft";
    const domLabel = dominantGenre
      ? dominantGenre.charAt(0).toUpperCase() + dominantGenre.slice(1)
      : "usual picks";

    let prefix = `Unexpected ${capGenre} gem`;
    if (isCrossLang && langLabel) {
      prefix = `Cross-language ${langLabel} ${capGenre}`;
    } else if (dominantGenre && novelGenres.length > 0) {
      prefix = `Beyond your usual ${domLabel} (${capGenre})`;
    }

    const shortAnchor = anchor
      ? anchor.title.length <= 32
        ? anchor.title
        : `${anchor.title.slice(0, 29).trimEnd()}...`
      : null;

    const museReason = shortAnchor
      ? `${prefix} — shares ${dnaPhrase} with ${shortAnchor}`
      : `${prefix} — high-craft discovery outside your main rotation`;

    scored.push({
      movie: mv,
      score: Number(total.toFixed(5)),
      noveltyScore: Number(noveltyScore.toFixed(4)),
      bridgeScore: Number(bridgeScore.toFixed(4)),
      anchorId: anchor ? anchor.id : null,
      anchorTitle: anchor ? anchor.title : null,
      museReason,
    });
  }

  scored.sort((a, b) => b.score - a.score || b.noveltyScore - a.noveltyScore || a.movie.id - b.movie.id);

  // Greedy diversity across languages and primary genres
  const selected: MusePick[] = [];
  const remaining = [...scored];
  const usedLangs: Record<string, number> = {};
  const usedGenres: Record<string, number> = {};

  while (remaining.length > 0 && selected.length < limit) {
    let bestPos = 0;
    let bestAdj = -Infinity;
    const windowSize = Math.min(remaining.length, Math.max(limit * 6, 40));
    for (let i = 0; i < windowSize; i++) {
      const c = remaining[i];
      const lg = (c.movie.lang_code || "").toLowerCase();
      const pg = (c.movie.genres[0] || "").toLowerCase();
      const adj =
        c.score -
        (lg ? (usedLangs[lg] || 0) * 0.16 : 0) -
        (pg ? (usedGenres[pg] || 0) * 0.14 : 0);
      if (adj > bestAdj) {
        bestAdj = adj;
        bestPos = i;
      }
    }
    const pick = remaining.splice(bestPos, 1)[0];
    const lg = (pick.movie.lang_code || "").toLowerCase();
    const pg = (pick.movie.genres[0] || "").toLowerCase();
    if (lg) usedLangs[lg] = (usedLangs[lg] || 0) + 1;
    if (pg) usedGenres[pg] = (usedGenres[pg] || 0) + 1;
    selected.push(pick);
  }

  return selected;
}
