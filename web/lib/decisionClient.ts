/**
 * Client helper for optional calibrated reranking via `/api/recs/decision-rerank`
 * (powered by Gemini Decisions API `gemini-decision-2`).
 *
 * Non-blocking and additive: if the server route is unavailable (e.g., static GitHub Pages
 * build or offline browser), callers cleanly keep the local ratings + Taste DNA ranking.
 */

import { withBasePath } from "./apiClient";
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

export async function rerankWithDecisionApi(params: {
  movies: Movie[];
  model: TasteModel;
  activeLang: "all" | "te" | "hi" | "en";
  categoryLabel?: string;
  dislikedGenres?: string[];
  dislikedTitles?: string[];
  signal?: AbortSignal;
}): Promise<DecisionRerankResult | null> {
  if (params.movies.length < 2) return null;
  try {
    const res = await fetch(withBasePath("/api/recs/decision-rerank/"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: params.signal,
      body: JSON.stringify({
        personaSummary: buildPersonaSummary(params.model, {
          preferredLang: params.activeLang !== "all" ? params.activeLang : undefined,
          dislikedGenres: params.dislikedGenres,
          dislikedTitles: params.dislikedTitles,
        }),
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
