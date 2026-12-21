"use client";

import React from "react";
import { OttLogo } from "@/components/OttLogo";
import type { RecommendedOttPlatform } from "@/lib/outlierDetector";
import type { Movie, MusePick } from "@/lib/types";
import { MovieCard } from "./MovieCard";

interface MuseDiscoveriesProps {
  picks: MusePick[];
  ratings: Record<string, number>;
  recommendedOtts?: RecommendedOttPlatform[];
  activePlatform?: string;
  onSelectPlatform?: (platform: string) => void;
  onOpenMovie: (movie: Movie, position?: number) => void;
  onDismissMovie?: (movie: Movie) => void;
  onFocusStart?: (movieId: number, position: number) => void;
  onFocusEnd?: (movieId: number) => void;
}

export function MuseDiscoveries({
  picks,
  ratings,
  recommendedOtts = [],
  activePlatform = "ALL",
  onSelectPlatform,
  onOpenMovie,
  onDismissMovie,
  onFocusStart,
  onFocusEnd,
}: MuseDiscoveriesProps) {
  if (picks.length === 0 && recommendedOtts.length === 0) return null;

  return (
    <section
      id="section-muse-discoveries"
      className="mt-7 rounded-2xl border border-[#63b58b]/30 bg-[#141210] p-4 sm:p-5"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-bold tracking-tight text-[#f0ebe1] sm:text-xl">
              Your Personal Recommendations
            </h2>
            <span className="rounded-full border border-[#63b58b]/40 bg-[#1b1916] px-2.5 py-0.5 text-[11px] font-semibold text-[#63b58b]">
              For You
            </span>
          </div>
          <p className="mt-0.5 text-xs text-[#8f877b]">
            Tailored movie &amp; Indian OTT picks calibrated for your taste and credibility-checked against outliers.
          </p>
        </div>
      </div>

      {/* Recommended Indian OTT Platforms for the viewer's taste */}
      {recommendedOtts.length > 0 && onSelectPlatform && (
        <div className="mb-4">
          <div className="mb-2 text-[10px] font-semibold uppercase tracking-widest text-[#8f877b]">
            Recommended Indian OTT Platforms for You
          </div>
          <div className="ht-rail-scroll flex items-center gap-2 overflow-x-auto pb-1">
            {recommendedOtts.map((ott) => {
              const selected =
                activePlatform !== "ALL" &&
                activePlatform.toLowerCase() === ott.filterValue.toLowerCase();
              return (
                <button
                  key={ott.key}
                  type="button"
                  data-recommended-ott={ott.filterValue}
                  onClick={() => onSelectPlatform(selected ? "ALL" : ott.filterValue)}
                  className={`inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl border px-3 text-left transition-colors ${
                    selected
                      ? "border-[#e66c49] bg-[#e66c49]/15 text-[#f0ebe1]"
                      : "border-[#f0ebe1]/12 bg-[#1b1916] text-[#f0ebe1] hover:border-[#63b58b]"
                  }`}
                >
                  <OttLogo platform={ott.platform} size={20} />
                  <span className="flex flex-col">
                    <span className="text-xs font-semibold leading-tight">{ott.shortLabel}</span>
                    <span className="text-[10px] text-[#8f877b]">{ott.movieCount} picks</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {picks.length > 0 ? (
        <div
          id="rail-muse_discoveries"
          data-rail-id="rail-muse_discoveries"
          className="ht-rail-scroll flex gap-3 overflow-x-auto pb-2 pointer-coarse:snap-x pointer-coarse:snap-mandatory scroll-pl-1"
        >
          {picks.map((pick, idx) => (
            <MovieCard
              key={pick.movie.id}
              movie={pick.movie}
              preferredPlatform={activePlatform}
              userRating={ratings[String(pick.movie.id)]}
              badge="For You"
              subtitle={pick.museReason}
              onOpen={(m) => onOpenMovie(m, idx)}
              onDismiss={onDismissMovie}
              onFocusStart={onFocusStart ? (id) => onFocusStart(id, idx) : undefined}
              onFocusEnd={onFocusEnd}
            />
          ))}
        </div>
      ) : (
        <p className="text-xs text-[#b5ada0]">
          No personal recommendations found on {activePlatform}. Try clearing the platform filter.
        </p>
      )}
    </section>
  );
}
