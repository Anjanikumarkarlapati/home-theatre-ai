"use client";

import React from "react";
import type { Movie, TasteModel } from "@/lib/types";
import { MovieCard } from "./MovieCard";

interface TasteHomeShelfProps {
  model: TasteModel;
  dailyKey: string;
  picks: Movie[];
  preferredPlatform?: string;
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
      className="mt-9 border-t border-[#c9a461]/40 pt-5 sm:mt-11 lg:mt-14"
    >
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="mb-1 flex flex-wrap items-center gap-2 text-xs font-medium text-[#c9a461] tabular-nums">
            <span id="ht-taste-home-count">Daily edit · {picks.length} picks</span>
            {hasSignals && model.anchorMovie && (
              <>
                <span aria-hidden="true" className="text-[#8f877b]">·</span>
                <span className="text-[#b5ada0]">
                  Anchored to {model.anchorMovie.title}
                </span>
              </>
            )}
          </div>
          <h2 className="text-lg font-semibold tracking-[-0.015em] text-[#f0ebe1] sm:text-2xl">
            {hasSignals ? "Movies for your taste" : "Top Indian OTT picks to start your taste"}
          </h2>
          <p className="mt-1 text-xs tabular-nums text-[#8f877b]">
            {hasSignals
              ? "Refreshes daily 00:00 IST"
              : "Open, watchlist, or rate any movie 1–5 to personalize your Daily edit and personal picks"}
          </p>
        </div>

        {model.dnaTags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {model.dnaTags.map((tag) => (
              <span
                key={tag}
                className="rounded-full border border-[#f0ebe1]/10 bg-[#1b1916] px-2.5 py-1 text-[11px] font-medium text-[#b5ada0]"
              >
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>

      {picks.length === 0 ? (
        <div
          id="ht-taste-home-empty"
          className="rounded-xl border border-dashed border-[#f0ebe1]/15 bg-[#1b1916] p-5 text-center"
        >
          <p className="text-sm text-[#b5ada0]">No taste matches under current filters.</p>
          <button
            type="button"
            id="ht-taste-home-reset-filters"
            onClick={onResetFilters}
            className="mt-3 min-h-[44px] rounded-lg bg-[#e66c49] px-4 text-xs font-semibold text-[#0e0d0b]"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div
          id="rail-taste_home"
          data-rail-id="rail-taste_home"
          className="ht-rail-scroll flex gap-3 overflow-x-auto pb-2 pointer-coarse:snap-x pointer-coarse:snap-mandatory scroll-pl-1"
        >
          {picks.map((mv, idx) => (
            <MovieCard
              key={mv.id}
              movie={mv}
              preferredPlatform={preferredPlatform}
              userRating={ratings[String(mv.id)]}
              badge={hasSignals ? "Taste" : "Top Pick"}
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
