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
  isCompactViewport?: boolean;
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
  isCompactViewport = false,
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
      className="mt-10 border-t border-white/[0.08] pt-7 sm:mt-12 lg:mt-14"
    >
      <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
        <div>
          <div className="mb-1 text-xs font-medium text-[#46D369]">
            For you · credibility-checked
          </div>
          <h2 className="ht-section-title font-semibold text-white">
            Your Personal Recommendations
          </h2>
          <p className="mt-1 text-xs text-[#8C8C8C] sm:text-[13px]">
            Tailored movie and Indian OTT picks calibrated for your taste
          </p>
        </div>
      </div>

      {/* Recommended Indian OTT platform selector */}
      {recommendedOtts.length > 0 && onSelectPlatform && (
        <div className="mb-5">
          <div className="mb-2 text-xs font-medium text-[#8C8C8C]">
            Recommended streaming apps for you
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
                  className={`inline-flex min-h-[44px] shrink-0 items-center gap-2.5 rounded-xl px-3.5 text-left transition-colors ${
                    selected
                      ? "bg-[#E6B84C] text-[#09090B]"
                      : "bg-[#181818] text-white ring-1 ring-white/[0.08] hover:bg-[#232323]"
                  }`}
                >
                  <OttLogo platform={ott.platform} size={20} />
                  <span className="flex flex-col">
                    <span className="text-xs font-semibold leading-tight">{ott.shortLabel}</span>
                    <span className={`text-xs ${selected ? "text-white/85" : "text-[#8C8C8C]"}`}>
                      {ott.movieCount} picks
                    </span>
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
          className="ht-rail-scroll flex snap-x snap-mandatory gap-4 overflow-x-auto pb-4 pt-2 sm:gap-5"
        >
          {picks.map((pick, idx) => (
            <MovieCard
              key={pick.movie.id}
              movie={pick.movie}
              isCompactViewport={isCompactViewport}
              preferredPlatform={activePlatform}
              userRating={ratings[String(pick.movie.id)]}
              subtitle={pick.museReason}
              onOpen={(m) => onOpenMovie(m, idx)}
              onDismiss={onDismissMovie}
              onFocusStart={onFocusStart ? (id) => onFocusStart(id, idx) : undefined}
              onFocusEnd={onFocusEnd}
            />
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-white/15 bg-[#181818] p-5 text-center">
          <p className="text-sm text-[#B3B3B3]">
            No personal recommendations found on {activePlatform}.
          </p>
          {onSelectPlatform && activePlatform !== "ALL" && (
            <button
              type="button"
              onClick={() => onSelectPlatform("ALL")}
              className="mt-3 min-h-[44px] rounded-xl bg-[#E6B84C] px-5 text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63]"
            >
              Show All Platforms
            </button>
          )}
        </div>
      )}
    </section>
  );
}
