"use client";

import React, { useState } from "react";
import { OttLogo } from "@/components/OttLogo";
import {
  formatAccessType,
  isSafeHttpsUrl,
  normalizeOttKey,
  resolveMovieOttActions,
} from "@/lib/ottPlatforms";
import {
  assessIndianOttAvailability,
  INDIAN_OTT_UNAVAILABLE_MSG,
} from "@/lib/outlierDetector";
import type { Movie } from "@/lib/types";

interface MovieCardProps {
  movie: Movie;
  preferredPlatform?: string;
  userRating?: number;
  subtitle?: string;
  badge?: string;
  onOpen: (movie: Movie) => void;
  onQuickRate?: (movie: Movie, stars: number) => void;
  onDismiss?: (movie: Movie) => void;
  onFocusStart?: (movieId: number) => void;
  onFocusEnd?: (movieId: number) => void;
}

export function MovieCard({
  movie,
  preferredPlatform,
  userRating,
  subtitle,
  badge,
  onOpen,
  onDismiss,
  onFocusStart,
  onFocusEnd,
}: MovieCardProps) {
  const [posterFailed, setPosterFailed] = useState(false);
  const rawPoster = movie.poster_url || movie.backdrop_url || "";
  const poster = isSafeHttpsUrl(rawPoster) ? rawPoster.trim() : "";
  const trendBadge = movie.social?.trend_badge;
  const ott = assessIndianOttAvailability(movie, preferredPlatform);
  const primaryAction = ott.availableInIndia
    ? resolveMovieOttActions(movie).find(
        (action) => normalizeOttKey(action.platform) === normalizeOttKey(ott.primaryPlatform || "")
      )
    : null;
  const accessType = formatAccessType(primaryAction?.access);

  return (
    <div className="group/card relative w-[148px] shrink-0 snap-start sm:w-[168px] lg:w-[184px]">
      <button
        type="button"
        data-movie-id={movie.id}
        data-focus-group="rail"
        data-indian-ott={ott.availableInIndia ? ott.primaryShortLabel || "yes" : "unavailable"}
        onClick={() => onOpen(movie)}
        onFocus={() => onFocusStart?.(movie.id)}
        onBlur={() => onFocusEnd?.(movie.id)}
        onMouseEnter={() => onFocusStart?.(movie.id)}
        onMouseLeave={() => onFocusEnd?.(movie.id)}
        className="ht-card ht-card-focus flex h-full w-full flex-col overflow-hidden rounded-xl border border-[#f0ebe1]/8 bg-[#1b1916] text-left transition-[transform,border-color] duration-150 hover:border-[#e66c49]/65"
      >
        <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#25221d]">
          {poster && !posterFailed ? (
            <>
              <img
                src={poster}
                alt=""
                loading="lazy"
                decoding="async"
                onError={() => setPosterFailed(true)}
                className="h-full w-full object-cover"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-[#0e0d0b]/75 to-transparent"
              />
            </>
          ) : (
            <div className="flex h-full w-full items-center justify-center p-3 text-center text-sm font-medium text-[#b5ada0]">
              {movie.title}
            </div>
          )}
          {badge && (
            <span className="absolute left-2 top-2 rounded-md bg-[#0e0d0b]/92 px-2 py-0.5 text-xs font-semibold text-[#f2d08a]">
              {badge}
            </span>
          )}
          {trendBadge === "rising" && (
            <span
              title="Rising this week"
              className="absolute bottom-2 left-2 rounded-md bg-[#0e0d0b]/92 px-1.5 py-0.5 text-xs font-bold text-[#63b58b]"
            >
              ▲ Rising
            </span>
          )}
          {trendBadge === "falling" && (
            <span
              title="Cooling down"
              className="absolute bottom-2 left-2 rounded-md bg-[#0e0d0b]/92 px-1.5 py-0.5 text-xs font-bold text-[#b5ada0]"
            >
              ▼ Cooling
            </span>
          )}
          {userRating && userRating > 0 && (
            <span className="absolute right-2 top-2 rounded-md bg-[#e66c49] px-1.5 py-0.5 text-xs font-bold text-[#0e0d0b]">
              {userRating}★
            </span>
          )}
        </div>

        <div className="flex flex-1 flex-col justify-between p-2.5">
          <div>
            <h3 className="line-clamp-1 text-sm font-semibold text-[#f0ebe1]">
              {movie.title}
            </h3>
            <div className="mt-1 flex items-center gap-1 text-xs text-[#b5ada0]">
              <span>{movie.year}</span>
              {movie.score && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#63b58b]">{movie.score.split(" ")[0]}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="uppercase">{movie.lang_code}</span>
            </div>

            {ott.availableInIndia && ott.primaryPlatform ? (
              <>
                <div className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-[#f0ebe1]/90">
                  <OttLogo platform={ott.primaryPlatform} size={14} className="shrink-0" />
                  <span className="min-w-0 truncate">{ott.primaryShortLabel}</span>
                </div>
                <p className="mt-0.5 text-xs leading-snug text-[#8f877b]">
                  {accessType ? `Offer: ${accessType}` : "Offer type not confirmed"}
                </p>
              </>
            ) : (
              <p
                className="mt-1.5 text-xs leading-snug font-medium text-[#f2d08a]"
                data-ott-unavailable="true"
              >
                {INDIAN_OTT_UNAVAILABLE_MSG}
              </p>
            )}
          </div>
          {subtitle && subtitle !== INDIAN_OTT_UNAVAILABLE_MSG && (
            <p className="mt-1.5 line-clamp-2 text-xs leading-snug text-[#b5ada0]">
              {subtitle}
            </p>
          )}
        </div>
      </button>

      {onDismiss && (
        <button
          type="button"
          aria-label={`Not interested in ${movie.title}`}
          title="Not interested"
          onClick={(e) => {
            e.stopPropagation();
            onDismiss(movie);
          }}
          className="absolute right-1.5 top-1.5 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-[#f0ebe1]/20 bg-[#0e0d0b]/85 text-sm font-bold text-[#f0ebe1] opacity-0 transition-opacity hover:border-[#e66c49] hover:text-[#f07e5d] focus:opacity-100 group-hover/card:opacity-100 pointer-coarse:opacity-80"
        >
          ×
        </button>
      )}
    </div>
  );
}
