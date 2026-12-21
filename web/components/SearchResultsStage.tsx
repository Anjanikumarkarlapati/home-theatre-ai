"use client";

import React from "react";
import { MovieRail } from "@/components/MovieRail";
import type { SmartSearchApiItem, SmartSearchApiResponse } from "@/lib/apiClient";
import { buildFallbackOttUrl, isSafeHttpsUrl } from "@/lib/ottPlatforms";
import type { SmartSearchResult } from "@/lib/smartSearch";
import { launchOttDeepLink } from "@/lib/tvBridge";
import type { Movie } from "@/lib/types";

function resolveSafePosterUrl(raw: string | undefined | null): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (isSafeHttpsUrl(trimmed)) return trimmed;
  if (/^\/[a-zA-Z0-9._-]+$/.test(trimmed)) {
    return `https://image.tmdb.org/t/p/w342${trimmed}`;
  }
  return "";
}

interface SearchResultsStageProps {
  result: SmartSearchResult;
  remoteSearch?: SmartSearchApiResponse | null;
  remoteLoading?: boolean;
  ratings: Record<string, number>;
  preferredPlatform?: string;
  onApplyQuery: (q: string) => void;
  onClearSearch: () => void;
  onOpenMovie: (movie: Movie, surface: string, pos: number) => void;
  onOpenAssistant?: () => void;
  onDismissMovie?: (movie: Movie) => void;
  onFocusStart?: (surface: string, movieId: number, pos: number) => void;
  onFocusEnd?: (surface: string, movieId: number) => void;
}

export function SearchResultsStage({
  result,
  remoteSearch,
  remoteLoading = false,
  ratings,
  preferredPlatform,
  onApplyQuery,
  onClearSearch,
  onOpenMovie,
  onOpenAssistant,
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

      {remoteLoading && (
        <p className="mt-2 text-xs text-[#c9a461]" role="status">
          Searching full database, Gemini AI &amp; internet…
        </p>
      )}

      {!remoteLoading &&
        remoteSearch &&
        remoteSearch.external_items &&
        remoteSearch.external_items.length > 0 && (
          <div id="section-search-online" className="mt-5">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[#c9a461]">
                  Found Online ({remoteSearch.external_items.length})
                </h3>
                <p className="text-[11px] text-[#b5ada0]">
                  Not in your local catalog yet — fetched via AI &amp; TMDB internet search
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {remoteSearch.external_items.map((item: SmartSearchApiItem) => {
                const primaryPlat = item.platforms[0] || "Netflix";
                const ottUrl = buildFallbackOttUrl(
                  primaryPlat,
                  item.title,
                  item.year ? String(item.year) : undefined
                );
                const posterUrl = resolveSafePosterUrl(item.poster_path);
                return (
                  <button
                    key={`ext-${item.tmdb_id}`}
                    type="button"
                    onClick={() => launchOttDeepLink(primaryPlat, undefined, undefined, ottUrl)}
                    className="flex items-center gap-3 rounded-xl border border-[#c9a461]/30 bg-[#1b1916] p-2.5 text-left hover:border-[#c9a461]"
                  >
                    {posterUrl ? (
                      <img
                        src={posterUrl}
                        alt={item.title}
                        className="h-16 w-11 shrink-0 rounded-md object-cover"
                      />
                    ) : (
                      <div className="flex h-16 w-11 shrink-0 items-center justify-center rounded-md bg-[#25221d] text-[10px] text-[#8f877b]">
                        Film
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-bold text-[#f0ebe1]">
                        {item.title} {item.year ? `(${item.year})` : ""}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-[#c9a461]">
                        {item.platforms.length > 0
                          ? `India OTT: ${item.platforms.join(", ")}`
                          : "Search on streaming apps"}
                      </p>
                      <span className="mt-1 inline-block rounded bg-[#c9a461]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#c9a461]">
                        Found online
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

      {directMovies.length === 0 &&
        nearbyMovies.length === 0 &&
        (!remoteSearch || remoteSearch.external_items.length === 0) && (
          <div className="mt-4 rounded-xl border border-dashed border-[#f0ebe1]/15 bg-[#1b1916] p-6 text-center">
            <p className="text-sm text-[#f2d08a]">
              {remoteSearch && !remoteSearch.found && remoteSearch.message
                ? remoteSearch.message
                : `No movie with the name "${result.query}" or a similar title could be found in your current catalog.`}
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              {onOpenAssistant && (
                <button
                  type="button"
                  onClick={onOpenAssistant}
                  className="min-h-[44px] rounded-xl border border-[#c9a461]/45 bg-[#141210] px-4 text-xs font-semibold text-[#c9a461] hover:border-[#c9a461]"
                >
                  Ask Gemini Assistant
                </button>
              )}
              <button
                type="button"
                onClick={onClearSearch}
                className="min-h-[44px] rounded-xl bg-[#e66c49] px-5 text-xs font-semibold text-[#0e0d0b]"
              >
                Reset search
              </button>
            </div>
          </div>
        )}
    </section>
  );
}
