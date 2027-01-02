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
      className="mb-7 rounded-2xl border border-white/[0.12] bg-[#0D0D0D] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="ht-section-title font-semibold text-white">
              Results for &ldquo;{result.query}&rdquo;
            </h2>
            <span className="text-xs font-medium tabular-nums text-[#B3B3B3]">
              {result.totalDirectCount} direct · {nearbyMovies.length} nearby
            </span>
          </div>
          {result.didYouMean && (
            <p className="mt-1 text-xs text-[#B3B3B3]">
              Showing close spelling matches for{" "}
              <button
                type="button"
                onClick={() => onApplyQuery(result.didYouMean!)}
                className="font-semibold text-[#F5C518] underline decoration-[#F5C518]/50 underline-offset-2 hover:text-white"
              >
                {result.didYouMean}
              </button>
            </p>
          )}
          {intentTags.length > 0 && (
            <p className="mt-1.5 text-xs text-[#B3B3B3]">
              <span className="text-[#8C8C8C]">Parsed filters: </span>
              <span className="font-medium text-white/90">{intentTags.join(" · ")}</span>
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClearSearch}
          className="min-h-[44px] rounded-xl bg-[#232323] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#2d2d2d]"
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
        <p className="mt-2 text-xs text-[#F5C518]" role="status">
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
                <h3 className="text-sm font-bold text-[#F5C518]">
                  Found Online ({remoteSearch.external_items.length})
                </h3>
                <p className="text-xs text-[#B3B3B3]">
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
                    className="flex items-center gap-3 rounded-xl border border-[#F5C518]/30 bg-[#181818] p-2.5 text-left hover:border-[#F5C518]"
                  >
                    {posterUrl ? (
                      <img
                        src={posterUrl}
                        alt={item.title}
                        width={44}
                        height={64}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="h-16 w-11 shrink-0 rounded-md object-cover"
                      />
                    ) : (
                      <div className="flex h-16 w-11 shrink-0 items-center justify-center rounded-md bg-[#232323] text-xs text-[#8C8C8C]">
                        Film
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-bold text-[#FFFFFF]">
                        {item.title} {item.year ? `(${item.year})` : ""}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-[#F5C518]">
                        {item.platforms.length > 0
                          ? `India OTT: ${item.platforms.join(", ")}`
                          : "Search on streaming apps"}
                      </p>
                      <span className="mt-1 inline-block rounded bg-[#F5C518]/15 px-1.5 py-0.5 text-xs font-semibold text-[#F5C518]">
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
          <div className="mt-4 rounded-xl border border-dashed border-[#FFFFFF]/15 bg-[#181818] p-6 text-center">
            <p className="text-sm text-[#F5C518]">
              {remoteSearch && !remoteSearch.found && remoteSearch.message
                ? remoteSearch.message
                : `No movie with the name "${result.query}" or a similar title could be found in your current catalog.`}
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              {onOpenAssistant && (
                <button
                  type="button"
                  onClick={onOpenAssistant}
                  className="min-h-[44px] rounded-xl border border-[#F5C518]/45 bg-[#0D0D0D] px-4 text-xs font-semibold text-[#F5C518] hover:border-[#F5C518]"
                >
                  Ask Gemini Assistant
                </button>
              )}
              <button
                type="button"
                onClick={onClearSearch}
                className="min-h-[44px] rounded-xl bg-[#E6B84C] px-5 text-xs font-semibold text-[#09090B]"
              >
                Reset search
              </button>
            </div>
          </div>
        )}
    </section>
  );
}
