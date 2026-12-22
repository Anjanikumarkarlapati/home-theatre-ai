"use client";

import React from "react";
import { OttLogo } from "@/components/OttLogo";
import {
  isSafeHttpsUrl,
  getOttActionLabel,
  normalizeOttKey,
  resolveMovieOttActions,
  resolveTrailerUrl,
} from "@/lib/ottPlatforms";
import {
  assessIndianOttAvailability,
  INDIAN_OTT_UNAVAILABLE_MSG,
} from "@/lib/outlierDetector";
import { launchOttDeepLink } from "@/lib/tvBridge";
import type { Movie } from "@/lib/types";

interface HeroSpotlightProps {
  movie: Movie | null;
  preferredPlatform?: string;
  onOpenDetails: (movie: Movie) => void;
  onOttLaunch?: (movie: Movie, platform: string) => void;
}

/**
 * Hero Spotlight strictly capped at 2 CTAs: `Play on <OTT>` (or `Watch Trailer`) and `Details`.
 * Explicitly states Indian OTT availability when a title is not streaming on Indian OTTs.
 */
export function HeroSpotlight({
  movie,
  preferredPlatform,
  onOpenDetails,
  onOttLaunch,
}: HeroSpotlightProps) {
  if (!movie) return null;

  const ott = assessIndianOttAvailability(movie, preferredPlatform);
  const actions = resolveMovieOttActions(movie);
  const primaryAction = ott.availableInIndia
    ? actions.find(
        (a) =>
          a.platform === ott.primaryPlatform ||
          (ott.primaryPlatform && normalizeOttKey(a.platform) === normalizeOttKey(ott.primaryPlatform))
      ) ||
      actions[0] ||
      null
    : null;
  const trailerUrl = resolveTrailerUrl(movie);
  const playLabel = primaryAction ? getOttActionLabel(primaryAction) : "Watch Trailer";
  const playPlatform = primaryAction ? primaryAction.platform : "YouTube";
  const playUrl = primaryAction ? primaryAction.launch_url : trailerUrl;
  const rawBackdrop = movie.backdrop_url || movie.poster_url || "";
  const backdrop = isSafeHttpsUrl(rawBackdrop) ? rawBackdrop.trim() : "";

  return (
    <section
      id="ht-hero"
      className="ht-hero-container ht-hero relative isolate overflow-hidden rounded-2xl border border-[#f0ebe1]/12 bg-[#141210]"
    >
      {backdrop && (
        <img
          src={backdrop}
          alt=""
          aria-hidden="true"
          fetchPriority="high"
          decoding="async"
          className="ht-hero-art absolute inset-0 h-full w-full object-cover object-[center_38%] opacity-70"
        />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0e0d0b]/95 via-[#0e0d0b]/76 to-[#0e0d0b]/10" />
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0e0d0b]/95 via-[#0e0d0b]/25 to-transparent" />
      <div
        className="ht-hero-content relative z-10 flex max-w-2xl flex-col justify-end p-5 sm:p-8 lg:p-10"
        style={{ minHeight: "var(--hero-min-height)" }}
      >
        {/* Clean unboxed editorial metadata line */}
        <div className="mb-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold tabular-nums text-[#b5ada0]">
          <span className="font-semibold text-[#c9a461]">Featured</span>
          <span aria-hidden="true" className="text-[#8f877b]">
            ·
          </span>
          <span className="text-[#f0ebe1]">{movie.year}</span>
          {movie.score && (
            <>
              <span aria-hidden="true" className="text-[#8f877b]">
                ·
              </span>
              <span
                className="inline-flex items-center gap-1 text-[#63b58b]"
                aria-label={`Rating ${movie.score}`}
              >
                <span aria-hidden="true">★</span>
                {movie.score}
              </span>
            </>
          )}
          {ott.availableInIndia && ott.primaryPlatform && (
            <>
              <span aria-hidden="true" className="text-[#8f877b]">
                ·
              </span>
              <span className="inline-flex items-center gap-1.5 text-[#f0ebe1]">
                <OttLogo platform={ott.primaryPlatform} size={16} />
                <span>{ott.primaryShortLabel}</span>
              </span>
            </>
          )}
        </div>

        <h1 className="ht-hero-title font-semibold tracking-tight text-[#f0ebe1]">
          {movie.title}
        </h1>
        <p className="mt-2 line-clamp-2 text-[15px] text-[#b5ada0] sm:text-base">
          {movie.why || movie.overview}
        </p>

        {!ott.availableInIndia && (
          <p className="mt-2 text-xs font-semibold text-[#f2d08a]" data-ott-unavailable="true">
            {INDIAN_OTT_UNAVAILABLE_MSG}
          </p>
        )}

        {/* Exactly 2 Hero CTAs per BUTTON_PLACEMENT_MANUAL */}
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            type="button"
            id="ht-hero-play-btn"
            onClick={() => {
              launchOttDeepLink(
                playPlatform,
                primaryAction?.package,
                primaryAction?.tv_url,
                playUrl
              );
              if (primaryAction?.is_direct) {
                onOttLaunch?.(movie, primaryAction.platform);
              }
            }}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-lg bg-[#e66c49] px-6 text-sm font-semibold text-[#0e0d0b] transition-colors hover:bg-[#f07e5d]"
          >
            <OttLogo platform={playPlatform} size={18} />
            <span>{playLabel}</span>
          </button>
          <button
            type="button"
            id="ht-hero-details-btn"
            onClick={() => onOpenDetails(movie)}
            className="inline-flex min-h-[48px] items-center justify-center rounded-lg border border-[#f0ebe1]/22 bg-[#1b1916] px-6 text-sm font-medium text-[#f0ebe1] transition-colors hover:border-[#f0ebe1]/55 hover:bg-[#25221d]"
          >
            Details
          </button>
        </div>
      </div>
    </section>
  );
}
