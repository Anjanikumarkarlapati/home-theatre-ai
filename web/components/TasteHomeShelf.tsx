"use client";

import React from "react";
import type { Movie, TasteModel } from "@/lib/types";
import { MovieCard } from "./MovieCard";

interface TasteHomeShelfProps {
  model: TasteModel;
  dailyKey: string;
  picks: Movie[];
  ratings: Record<string, number>;
  onOpenMovie: (movie: Movie) => void;
  onResetFilters: () => void;
}

export function TasteHomeShelf({
  model,
  dailyKey,
  picks,
  ratings,
  onOpenMovie,
  onResetFilters,
}: TasteHomeShelfProps) {
  const hasSignals = model.ratedCount > 0 || model.positiveIds.size > 0;

  if (!hasSignals) {
    return (
      <section
        id="ht-taste-onboard"
        className="mt-7 rounded-2xl border border-[#f0ebe1]/12 bg-[#141210] p-5"
      >
        <h2 className="text-lg font-bold text-[#f0ebe1]">Build your Taste Home</h2>
        <p className="mt-1 text-sm text-[#b5ada0]">
          Rate any movie 1–5★ to unlock your personalized Daily Edit and Muse Discoveries shelf.
        </p>
      </section>
    );
  }

  return (
    <section
      id="section-taste-home"
      data-taste-daily={dailyKey}
      className="mt-7 rounded-2xl border border-[#c9a461]/25 bg-[#141210] p-4 sm:p-5"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold tracking-tight text-[#f0ebe1] sm:text-xl">
              Movies for your taste
            </h2>
            <span
              id="ht-taste-home-count"
              className="rounded-full border border-[#c9a461]/35 bg-[#1b1916] px-2.5 py-0.5 text-[11px] font-semibold text-[#c9a461]"
            >
              Daily edit · {picks.length} picks
            </span>
          </div>
          <p className="mt-0.5 text-xs text-[#8f877b]">
            Refreshes Daily 00:00 IST
            {model.anchorMovie ? ` · Anchored to ${model.anchorMovie.title}` : ""}
          </p>
        </div>

        {model.dnaTags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {model.dnaTags.map((tag) => (
              <span
                key={tag}
                className="rounded-full bg-[#25221d] px-2.5 py-1 text-[11px] font-medium text-[#f0ebe1]"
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
            className="mt-3 min-h-[40px] rounded-lg bg-[#e66c49] px-4 text-xs font-semibold text-[#0e0d0b]"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div
          id="rail-taste_home"
          className="ht-rail-scroll flex gap-3 overflow-x-auto pb-2"
        >
          {picks.map((mv) => (
            <MovieCard
              key={mv.id}
              movie={mv}
              userRating={ratings[String(mv.id)]}
              badge="Taste"
              onOpen={onOpenMovie}
            />
          ))}
        </div>
      )}
    </section>
  );
}
