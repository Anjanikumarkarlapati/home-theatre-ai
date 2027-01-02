"use client";

import React from "react";
import type { Movie, TasteModel } from "@/lib/types";
import { MovieCard } from "./MovieCard";

interface TasteHomeShelfProps {
  model: TasteModel;
  dailyKey: string;
  picks: Movie[];
  preferredPlatform?: string;
  isCompactViewport?: boolean;
  subtitleOverride?: string;
  ratings: Record<string, number>;
  onOpenMovie: (movie: Movie, position?: number) => void;
  onDismissMovie?: (movie: Movie) => void;
  onFocusStart?: (movieId: number, position: number) => void;
  onFocusEnd?: (movieId: number) => void;
  onResetFilters: () => void;
}

export function TasteHomeShelf({
  model,
  dailyKey,
  picks,
  preferredPlatform,
  isCompactViewport = false,
  subtitleOverride,
  ratings,
  onOpenMovie,
  onDismissMovie,
  onFocusStart,
  onFocusEnd,
  onResetFilters,
}: TasteHomeShelfProps) {
  const hasSignals = model.ratedCount > 0 || model.positiveIds.size > 0 || model.signalCount > 0;

  return (
    <section
      id={hasSignals ? "section-taste-home" : "ht-taste-onboard"}
      data-taste-daily={dailyKey}
      className="mt-10 border-t border-white/[0.08] pt-7 sm:mt-12 lg:mt-14"
    >
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium tabular-nums text-[#E6B84C]">
            <span id="ht-taste-home-count">Daily edit · {picks.length} picks</span>
            {hasSignals && model.anchorMovie && (
              <>
                <span aria-hidden="true" className="text-[#8C8C8C]">·</span>
                <span className="text-[#B3B3B3]">Anchored to {model.anchorMovie.title}</span>
              </>
            )}
          </div>
          <h2 className="ht-section-title font-semibold text-white">
            {hasSignals ? "Movies for your taste" : "Top Indian OTT picks to start your taste"}
          </h2>
          <p className="mt-1 text-xs tabular-nums text-[#8C8C8C] sm:text-[13px]">
            {subtitleOverride ||
              (hasSignals
                ? "Refreshes daily 00:00 IST"
                : "Open, save, or rate any movie 1–5 to personalize your Daily edit")}
          </p>
        </div>

        {/* Clean unboxed taste metadata */}
        {model.dnaTags.length > 0 && (
          <p className="text-xs font-medium text-[#B3B3B3]">
            {model.dnaTags.join(" · ")}
          </p>
        )}
      </div>

      {picks.length === 0 ? (
        <div
          id="ht-taste-home-empty"
          className="rounded-2xl border border-dashed border-white/15 bg-[#181818] p-6 text-center"
        >
          <p className="text-sm text-[#B3B3B3]">No taste matches under current filters.</p>
          <button
            type="button"
            id="ht-taste-home-reset-filters"
            onClick={onResetFilters}
            className="mt-4 min-h-[44px] rounded-xl bg-[#E6B84C] px-5 text-xs font-semibold text-[#09090B] hover:bg-[#F2CA63]"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div
          id="rail-taste_home"
          data-rail-id="rail-taste_home"
          className="ht-rail-scroll flex snap-x snap-mandatory gap-4 overflow-x-auto pb-4 pt-2 sm:gap-5"
        >
          {picks.map((mv, idx) => (
            <MovieCard
              key={mv.id}
              movie={mv}
              isCompactViewport={isCompactViewport}
              preferredPlatform={preferredPlatform}
              userRating={ratings[String(mv.id)]}
              onOpen={(m) => onOpenMovie(m, idx)}
              onDismiss={onDismissMovie}
              onFocusStart={onFocusStart ? (id) => onFocusStart(id, idx) : undefined}
              onFocusEnd={onFocusEnd}
            />
          ))}
        </div>
      )}
    </section>
  );
}
