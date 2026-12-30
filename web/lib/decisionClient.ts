/**
 * Client helper for optional calibrated reranking via `/api/recs/decision-rerank`
 * (powered by Gemini Decisions API `gemini-decision-2`).
 *
 * Non-blocking and additive: if the server route is unavailable (e.g., static GitHub Pages
 * build or offline browser), callers cleanly keep the local ratings + Taste DNA ranking.
 */

import { getWebApiUrl } from "./apiClient";
import { getOriginalLanguage, isDubbedMovie } from "./artworkSegregation";
import type { Movie, TasteModel } from "./types";

export interface DecisionRerankItem {
  id: number;
  combinedScore: number;
  rubricScore: number | null;
  rubricNorm: number;
  fitConfidence: number | null;
  categoryFit: number | null;
}

export interface DecisionRerankResult {
  model: string;
  orderedIds: number[];
  ranked: DecisionRerankItem[];
  latencyMs: number;
}

export function buildPersonaSummary(
  model: TasteModel,
  opts?: {
    preferredLang?: string;
    dislikedGenres?: string[];
    dislikedTitles?: string[];
  }
): string {
  const parts: string[] = [];
  if (model.dnaTags.length > 0) parts.push(`Taste DNA: ${model.dnaTags.join(", ")}`);
  if (model.dominantGenre) parts.push(`Top Genre: ${model.dominantGenre}`);
  if (model.dominantMood) parts.push(`Top Mood: ${model.dominantMood}`);
  if (model.dominantLang || opts?.preferredLang) {
    parts.push(`Preferred Language: ${opts?.preferredLang || model.dominantLang}`);
  }
  if (model.anchorMovie) {
    parts.push(`Favorite Anchor: ${model.anchorMovie.title} (${model.anchorMovie.year})`);
  }
  if (model.dominantPlatform) parts.push(`Favorite OTT: ${model.dominantPlatform}`);
  if (opts?.dislikedGenres && opts.dislikedGenres.length > 0) {
    parts.push(`Avoid Genres: ${opts.dislikedGenres.slice(0, 4).join(", ")}`);
  }
  if (opts?.dislikedTitles && opts.dislikedTitles.length > 0) {
    parts.push(`Disliked Examples: ${opts.dislikedTitles.slice(0, 4).join(", ")}`);
  }
  parts.push(`Signals: ${model.ratedCount} star ratings, ${model.signalCount} total interactions`);
  return parts.join(" · ");
}

export interface UserReactionAnchor {
  title: string;
  year: string;
  stars?: number;
  sentiment: "loved" | "liked" | "disliked";
  genres: string[];
  director?: string;
}

/**
 * ReACT-style Adaptive User Behavior Retrieval (AUBR):
 * Dynamically retrieves the most informative past positive (4-5★ / liked) and negative
 * (1-2★ / disliked) movies relative to the candidate pool's genres/directors/moods so
 * the Decisions reranker reasons over real user reactions rather than a flat summary.
 */
export function retrieveRelevantUserReactions(params: {
  candidates: Movie[];
  ratings?: Record<number, number>;
  likes?: number[];
  dislikes?: number[];
  moviesById: Map<number, Movie>;
  maxPositives?: number;
  maxNegatives?: number;
}): {
  anchors: UserReactionAnchor[];
  summary: string;
} {
  const maxPos = params.maxPositives ?? 6;
  const maxNeg = params.maxNegatives ?? 4;
  const candGenres = new Set<string>();
  const candDirectors = new Set<string>();
  for (const c of params.candidates.slice(0, 18)) {
    for (const g of c.genres || []) candGenres.add(g.toLowerCase());
    if (c.director) candDirectors.add(c.director.toLowerCase());
  }

  const posScored: Array<{ anchor: UserReactionAnchor; score: number }> = [];
  const negScored: Array<{ anchor: UserReactionAnchor; score: number }> = [];
  const seen = new Set<number>();

  const scoreOverlap = (m: Movie, baseWeight: number): number => {
    let overlap = 0;
    for (const g of m.genres || []) {
      if (candGenres.has(g.toLowerCase())) overlap += 1;
    }
    if (m.director && candDirectors.has(m.director.toLowerCase())) overlap += 2;
    return baseWeight + overlap * 0.6;
  };

  for (const [rawId, stars] of Object.entries(params.ratings || {})) {
    const id = Number(rawId);
    const mv = params.moviesById.get(id);
    if (!mv || seen.has(id)) continue;
    seen.add(id);
    if (stars >= 4) {
      posScored.push({
        score: scoreOverlap(mv, stars === 5 ? 3.0 : 2.0),
        anchor: {
          title: mv.title,
          year: mv.year || "",
          stars,
          sentiment: stars === 5 ? "loved" : "liked",
          genres: (mv.genres || []).slice(0, 3),
          director: mv.director || undefined,
        },
      });
    } else if (stars > 0 && stars <= 2) {
      negScored.push({
        score: scoreOverlap(mv, stars === 1 ? 3.0 : 2.0),
        anchor: {
          title: mv.title,
          year: mv.year || "",
          stars,
          sentiment: "disliked",
          genres: (mv.genres || []).slice(0, 3),
          director: mv.director || undefined,
        },
      });
    }
  }

  for (const id of params.likes || []) {
    if (seen.has(id)) continue;
    const mv = params.moviesById.get(id);
    if (!mv) continue;
    seen.add(id);
    posScored.push({
      score: scoreOverlap(mv, 1.5),
      anchor: {
        title: mv.title,
        year: mv.year || "",
        sentiment: "liked",
        genres: (mv.genres || []).slice(0, 3),
        director: mv.director || undefined,
      },
    });
  }

  for (const id of params.dislikes || []) {
    if (seen.has(id)) continue;
    const mv = params.moviesById.get(id);
    if (!mv) continue;
    seen.add(id);
    negScored.push({
      score: scoreOverlap(mv, 2.2),
      anchor: {
        title: mv.title,
        year: mv.year || "",
        sentiment: "disliked",
        genres: (mv.genres || []).slice(0, 3),
        director: mv.director || undefined,
      },
    });
  }

  const topPos = posScored.sort((a, b) => b.score - a.score).slice(0, maxPos).map((x) => x.anchor);
  const topNeg = negScored.sort((a, b) => b.score - a.score).slice(0, maxNeg).map((x) => x.anchor);
  const anchors = [...topPos, ...topNeg];

  const lines: string[] = [];
  if (topPos.length > 0) {
    lines.push(
      `User Loved/Liked: ${topPos
        .map(
          (a) =>
            `"${a.title}"${a.stars ? ` (${a.stars}★)` : ""}${a.genres.length ? ` [${a.genres.join("/")}]` : ""}${a.director ? ` dir:${a.director}` : ""}`
        )
        .join("; ")}`
    );
  }
  if (topNeg.length > 0) {
    lines.push(
      `User Disliked/Rejected: ${topNeg
        .map(
          (a) =>
            `"${a.title}"${a.stars ? ` (${a.stars}★)` : ""}${a.genres.length ? ` [${a.genres.join("/")}]` : ""}`
        )
        .join("; ")}`
    );
  }

  return { anchors, summary: lines.join(" | ").slice(0, 1200) };
}

export async function rerankWithDecisionApi(params: {
  movies: Movie[];
  model: TasteModel;
  activeLang: "all" | "te" | "hi" | "en";
  categoryLabel?: string;
  dislikedGenres?: string[];
  dislikedTitles?: string[];
  reactionEvidence?: string;
  signal?: AbortSignal;
}): Promise<DecisionRerankResult | null> {
  if (params.movies.length < 2) return null;
  try {
    const res = await fetch(getWebApiUrl("/api/recs/decision-rerank/"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: params.signal,
      body: JSON.stringify({
        personaSummary: buildPersonaSummary(params.model, {
          preferredLang: params.activeLang !== "all" ? params.activeLang : undefined,
          dislikedGenres: params.dislikedGenres,
          dislikedTitles: params.dislikedTitles,
        }),
        reactionEvidence: params.reactionEvidence || "",
        activeLang: params.activeLang,
        categoryLabel: params.categoryLabel || "",
        candidates: params.movies.slice(0, 18).map((m, idx) => ({
          id: m.id,
          title: m.title,
          year: m.year,
          original_language: getOriginalLanguage(m),
          is_dubbed: isDubbedMovie(m),
          genres: m.genres,
          moods: m.moods,
          director: m.director,
          overview: m.overview,
          baseScore: Math.max(0.2, 1 - idx * 0.03),
        })),
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as DecisionRerankResult;
    if (!Array.isArray(data.orderedIds) || data.orderedIds.length === 0) return null;
    return data;
  } catch {
    return null;
  }
}
