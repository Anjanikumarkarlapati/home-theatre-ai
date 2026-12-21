"use client";

import React from "react";
import { launchOttDeepLink } from "@/lib/tvBridge";
import type { Movie } from "@/lib/types";

interface HeroSpotlightProps {
  movie: Movie | null;
  onOpenDetails: (movie: Movie) => void;
}

/**
 * Hero Spotlight strictly capped at 2 CTAs: `Play on <OTT>` and `Details`.
 * Full-bleed artwork extends outside TV safe margins.
 */
export function HeroSpotlight({ movie, onOpenDetails }: HeroSpotlightProps) {
  if (!movie) return null;
  const primaryAction = movie.actions[0];
  const playLabel = primaryAction ? `Play on ${primaryAction.platform}` : "Watch Trailer";
  const playUrl = primaryAction?.launch_url || movie.trailer_url || "";
  const backdrop = movie.backdrop_url || movie.poster_url || "";

  return (
    <section
      id="ht-hero"
      className="relative overflow-hidden rounded-2xl border border-[#f0ebe1]/10 bg-[#141210]"
    >
      {backdrop && (
        <img
          src={backdrop}
          alt=""
          aria-hidden="true"
          className="absolute inset-0 h-full w-full object-cover opacity-45"
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-r from-[#0e0d0b] via-[#0e0d0b]/82 to-[#0e0d0b]/25" />
      <div className="relative z-10 flex min-h-[260px] max-w-2xl flex-col justify-end p-5 sm:min-h-[320px] sm:p-8 lg:min-h-[360px]">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs font-medium text-[#c9a461]">
          <span className="rounded-full border border-[#c9a461]/40 bg-[#0e0d0b]/80 px-2.5 py-0.5 uppercase tracking-wider">
            Featured
          </span>
          <span className="text-[#f0ebe1]">{movie.year}</span>
          {movie.score && <span className="text-[#63b58b]">{movie.score}</span>}
          {movie.platforms[0] && (
            <span className="text-[#b5ada0]">{movie.platforms[0]}</span>
          )}
        </div>

        <h1 className="text-2xl font-bold tracking-tight text-[#f0ebe1] sm:text-4xl">
          {movie.title}
        </h1>
        <p className="mt-2 line-clamp-2 text-sm text-[#b5ada0] sm:text-base">
          {movie.why || movie.overview}
        </p>

        {/* Exactly 2 Hero CTAs per BUTTON_PLACEMENT_MANUAL */}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          {playUrl && (
            <button
              type="button"
              onClick={() => launchOttDeepLink(primaryAction?.package, playUrl)}
              className="min-h-[48px] rounded-xl bg-[#e66c49] px-5 text-sm font-semibold text-[#0e0d0b] transition-colors hover:bg-[#f07e5d]"
            >
              {playLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenDetails(movie)}
            className="min-h-[48px] rounded-xl border border-[#f0ebe1]/25 bg-[#1b1916] px-5 text-sm font-semibold text-[#f0ebe1] transition-colors hover:border-[#f0ebe1]/60 hover:bg-[#25221d]"
          >
            Details
          </button>
        </div>
      </div>
    </section>
  );
}
