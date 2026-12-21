"use client";

import React from "react";
import { MovieRail } from "@/components/MovieRail";
import type { SmartSearchResult } from "@/lib/smartSearch";
import type { Movie } from "@/lib/types";

interface SearchResultsStageProps {
  result: SmartSearchResult;
  ratings: Record<string, number>;
  preferredPlatform?: string;
  onApplyQuery: (q: string) => void;
  onClearSearch: () => void;
  onOpenMovie: (movie: Movie, surface: string, pos: number) => void;
  onDismissMovie?: (movie: Movie) => void;
  onFocusStart?: (surface: string, movieId: number, pos: number) => void;
  onFocusEnd?: (surface: string, movieId: number) => void;
}

export function SearchResultsStage({
  result,
  ratings,
  preferredPlatform,
  onApplyQuery,
  onClearSearch,
  onOpenMovie,
  onDismissMovie,
  onFocusStart,
  onFocusEnd,
}: SearchResultsStageProps) {
  if (!result.normalizedQuery) return null;

  const directMovies = result.directMatches.map((m) => m.movie);
  const directSubtitles = Object.fromEntries(
    result.directMatches.map((m) => [m.movie.id, m.matchReason])
  );

  const nearbyMovies = result.nearbyMovies.map((n) => n.movie);
  const nearbySubtitles = Object.fromEntries(
    result.nearbyMovies.map((n) => [n.movie.id, n.nearbyReason])
  );

  const topSeedTitle = result.directMatches[0]?.movie.title || null;
  const intentTags: string[] = [
    ...result.parsedIntent.years.map(String),
    ...result.parsedIntent.langs.map((l) =>
      l === "te" ? "Telugu" : l === "hi" ? "Hindi" : "English"
    ),
    ...result.parsedIntent.genres.map((g) => g.charAt(0).toUpperCase() + g.slice(1)),
    ...result.parsedIntent.moods.map((m) => m.charAt(0).toUpperCase() + m.slice(1)),
    ...result.parsedIntent.ottKeys.map((k) => k.toUpperCase()),
  ];

  return (
    <section
      id="section-smart-search"
      aria-label="Search results and nearby movies"
      className="mb-7 rounded-2xl border border-[#e66c49]/35 bg-[#141210] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold tracking-tight text-[#f0ebe1] sm:text-xl">
              Search Results for &ldquo;{result.query}&rdquo;
            </h2>
            <span className="rounded-lg border border-[#f0ebe1]/15 bg-[#1b1916] px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-[#c9a461]">
              {result.totalDirectCount} direct · {nearbyMovies.length} nearby
            </span>
          </div>
          {result.didYouMean && (
            <p className="mt-1 text-xs text-[#b5ada0]">
              Showing close spelling matches for{" "}
              <button
                type="button"
                onClick={() => onApplyQuery(result.didYouMean!)}
                className="font-semibold text-[#c9a461] underline decoration-[#c9a461]/50 underline-offset-2 hover:text-[#f0ebe1]"
              >
                {result.didYouMean}
              </button>
            </p>
          )}
          {intentTags.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-widest text-[#8f877b]">
                Detected:
              </span>
              {intentTags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-md border border-[#f0ebe1]/12 bg-[#1b1916] px-2 py-0.5 text-[11px] font-medium text-[#b5ada0]"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onClearSearch}
          className="min-h-[40px] rounded-xl border border-[#f0ebe1]/15 bg-[#1b1916] px-3.5 text-xs font-semibold text-[#f0ebe1] hover:border-[#e66c49]"
        >
          Clear search
        </button>
      </div>

      {directMovies.length > 0 && (
        <MovieRail
          id="section-search-direct"
          railId="rail-search-direct"
          title="Best Matches"
          subtitle="Title, cast, director, plot, and typo-tolerant matches"
          movies={directMovies}
          subtitlesById={directSubtitles}
          ratings={ratings}
          preferredPlatform={preferredPlatform}
          onOpenMovie={(m, pos) => onOpenMovie(m, "search_direct", pos ?? 0)}
          onDismissMovie={onDismissMovie}
          onFocusStart={
            onFocusStart ? (id, pos) => onFocusStart("search_direct", id, pos) : undefined
          }
          onFocusEnd={onFocusEnd ? (id) => onFocusEnd("search_direct", id) : undefined}
        />
      )}

      {nearbyMovies.length > 0 && (
        <MovieRail
          id="section-search-nearby"
          railId="rail-search-nearby"
          title={topSeedTitle ? `Nearby Movies to ${topSeedTitle}` : "Nearby Movies Detected"}
          subtitle="Matched by director, cast, mood, genre, era, story keywords, and Indian OTT availability"
          movies={nearbyMovies}
          badge="Nearby"
          subtitlesById={nearbySubtitles}
          ratings={ratings}
          preferredPlatform={preferredPlatform}
          onOpenMovie={(m, pos) => onOpenMovie(m, "search_nearby", pos ?? 0)}
          onDismissMovie={onDismissMovie}
          onFocusStart={
            onFocusStart ? (id, pos) => onFocusStart("search_nearby", id, pos) : undefined
          }
          onFocusEnd={onFocusEnd ? (id) => onFocusEnd("search_nearby", id) : undefined}
        />
      )}

      {directMovies.length === 0 && nearbyMovies.length === 0 && (
        <div className="mt-4 rounded-xl border border-dashed border-[#f0ebe1]/15 bg-[#1b1916] p-6 text-center">
          <p className="text-sm text-[#b5ada0]">
            No exact or nearby movies matched &ldquo;{result.query}&rdquo; with your current filters.
          </p>
          <button
            type="button"
            onClick={onClearSearch}
            className="mt-3 min-h-[44px] rounded-xl bg-[#e66c49] px-5 text-xs font-semibold text-[#0e0d0b]"
          >
            Reset search
          </button>
        </div>
      )}
    </section>
  );
}
