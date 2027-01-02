"use client";

import React, { memo, useState } from "react";
import { OttLogo } from "@/components/OttLogo";
import {
  formatDubbedLabel,
  resolveMovieArtwork,
  type MovieDerivedEntry,
} from "@/lib/artworkSegregation";
import {
  formatAccessType,
  normalizeOttKey,
  resolveMovieOttActions,
} from "@/lib/ottPlatforms";
import {
  assessIndianOttAvailability,
  INDIAN_OTT_UNAVAILABLE_MSG,
} from "@/lib/outlierDetector";
import { useCardParallax } from "@/lib/useApplePhysics";
import type { Movie } from "@/lib/types";

export type MovieCardVariant = "poster" | "landscape";

interface MovieCardProps {
  movie: Movie;
  variant?: MovieCardVariant;
  rankNumber?: number;
  derived?: MovieDerivedEntry;
  preferredPlatform?: string;
  userRating?: number;
  inWatchlist?: boolean;
  subtitle?: string;
  badge?: string;
  showProgress?: boolean;
  fluidWidth?: boolean;
  isCompactViewport?: boolean;
  onOpen: (movie: Movie) => void;
  onQuickToggleWatchlist?: (movie: Movie) => void;
  onQuickRate?: (movie: Movie, stars: number) => void;
  onDismiss?: (movie: Movie) => void;
  onFocusStart?: (movieId: number) => void;
  onFocusEnd?: (movieId: number) => void;
}

/**
 * Apple TV media card implementing Artwork Tiers 2, 3, and 4:
 * - Tier 2 ("landscape" 16:9): Continue Watching Still Frame with ambient pillarbox fallback
 * - Tier 3 ("poster" 2:3): Theatrical poster discovery card with unboxed caption below
 * - Tier 4 (rankNumber): Editorial Top Chart numeral paired with 2:3 poster
 * Modality-isolated GPU-only animations (cached-rect cursor tilt, TV dual halo, touch compress).
 */
function MovieCardInner({
  movie,
  variant = "poster",
  rankNumber,
  derived,
  preferredPlatform,
  userRating,
  inWatchlist = false,
  subtitle,
  badge,
  showProgress = false,
  fluidWidth = false,
  isCompactViewport = false,
  onOpen,
  onQuickToggleWatchlist,
  onDismiss,
  onFocusStart,
  onFocusEnd,
}: MovieCardProps) {
  const [posterFailed, setPosterFailed] = useState(false);
  const [watchlistPop, setWatchlistPop] = useState(false);
  const parallax = useCardParallax<HTMLButtonElement>(variant === "landscape" ? 3.5 : 4.5);

  const isLandscape = variant === "landscape";
  const tier = isLandscape ? "still_frame" : rankNumber ? "chart_poster" : "theatrical_poster";
  const artwork = resolveMovieArtwork(movie, tier, isCompactViewport);

  const ott = derived && !preferredPlatform
    ? {
        availableInIndia: derived.availableInIndia,
        primaryPlatform: derived.primaryOtt,
        primaryShortLabel: derived.primaryOtt,
        message: derived.availabilityMessage,
      }
    : assessIndianOttAvailability(movie, preferredPlatform);

  const primaryAction = ott.availableInIndia
    ? resolveMovieOttActions(movie).find(
        (action) => normalizeOttKey(action.platform) === normalizeOttKey(ott.primaryPlatform || "")
      )
    : null;
  const accessType = formatAccessType(primaryAction?.access);
  const dubLabel = derived ? derived.dubLabel : formatDubbedLabel(movie);

  const widthStyle = fluidWidth
    ? undefined
    : {
        width: isLandscape ? "var(--still-card-w)" : "var(--poster-card-w)",
      };

  const progressPct = showProgress ? 28 + ((Math.abs(movie.id) * 17) % 52) : 0;
  const initials = movie.title
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] || "")
    .join("")
    .toUpperCase();

  return (
    <div
      className={`group/card relative shrink-0 snap-start ${fluidWidth ? "w-full" : ""} ${
        rankNumber ? "flex items-end gap-1.5" : ""
      }`}
      style={widthStyle}
    >
      {rankNumber && (
        <span
          aria-hidden="true"
          className="ht-tabular pointer-events-none select-none pb-12 text-[52px] font-bold leading-none tracking-[-0.06em] text-[#E6B84C]/30 sm:text-[64px]"
        >
          {rankNumber}
        </span>
      )}

      <div className="relative min-w-0 flex-1">
        <button
          type="button"
          data-movie-id={movie.id}
          data-rail-item="true"
          data-card-variant={variant}
          data-artwork-tier={tier}
          data-focus-group="rail"
          data-indian-ott={ott.availableInIndia ? ott.primaryShortLabel || "yes" : "unavailable"}
          onClick={() => onOpen(movie)}
          onFocus={() => onFocusStart?.(movie.id)}
          onBlur={() => onFocusEnd?.(movie.id)}
          onMouseEnter={() => onFocusStart?.(movie.id)}
          onMouseLeave={() => onFocusEnd?.(movie.id)}
          onPointerEnter={parallax.onPointerEnter}
          onPointerMove={parallax.onPointerMove}
          onPointerLeave={parallax.onPointerLeave}
          aria-label={`${movie.title}${movie.year ? ` (${movie.year})` : ""}${movie.score ? `, rated ${movie.score.split(" ")[0]}` : ""}${ott.availableInIndia && ott.primaryShortLabel ? `, on ${ott.primaryShortLabel}` : ""}`}
          className="ht-card ht-card-focus relative flex h-full w-full cursor-pointer flex-col rounded-[14px] text-left"
        >
          {/* Artwork tile with locked aspect ratio & zero layout shift */}
          <div
            className={`relative w-full overflow-hidden rounded-[12px] bg-[#131317] ring-1 ring-[#F5F2EB]/[0.09] transition-shadow duration-200 group-hover/card:ring-[#E6B84C]/40 ${artwork.aspectClass}`}
          >
            {/* Compositor-only TV dual focus halo */}
            <div aria-hidden="true" className="ht-card-halo" />

            {artwork.src && !posterFailed ? (
              artwork.needsPillarbox ? (
                /* Real Apple TV aspect-mismatch fallback: ambient pillarbox, zero stretching */
                <div className="relative flex h-full w-full items-center justify-center bg-[#101012]">
                  <img
                    src={artwork.src}
                    alt={movie.title}
                    width={isLandscape ? 320 : 200}
                    height={isLandscape ? 180 : 300}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() => setPosterFailed(true)}
                    className="h-full w-auto max-w-full object-contain"
                  />
                </div>
              ) : (
                <img
                  src={artwork.src}
                  alt={movie.title}
                  width={isLandscape ? 320 : 200}
                  height={isLandscape ? 180 : 300}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => setPosterFailed(true)}
                  className={`ht-card-img h-full w-full object-cover transition-transform duration-300 ${artwork.objectPosition}`}
                />
              )
            ) : (
              /* Clean typographic monogram poster fallback */
              <div
                className="flex h-full w-full flex-col items-center justify-center bg-[#131317] p-4 text-center"
                style={{
                  backgroundImage:
                    "radial-gradient(ellipse 85% 70% at 50% 25%, rgba(230, 184, 76, 0.12), transparent 72%)",
                }}
              >
                <span className="ht-tabular text-2xl font-bold tracking-tight text-[#E6B84C]/55">
                  {initials || "CQ"}
                </span>
                <span className="mt-2 line-clamp-2 text-xs font-semibold text-[#F5F2EB]">
                  {movie.title}
                </span>
                <span className="ht-tabular mt-1 text-[11px] text-[#A6A29A]">{movie.year}</span>
              </div>
            )}

            {/* Subtle bottom contrast scrim on 16:9 Continue Watching Still Frames */}
            {isLandscape && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-20"
                style={{
                  backgroundImage:
                    "linear-gradient(to top, rgba(9, 9, 11, 0.88), rgba(9, 9, 11, 0.34) 55%, transparent)",
                }}
              />
            )}

            {/* Overhead radial specular sheen */}
            <div aria-hidden="true" className="ht-card-sheen" />

            {/* Embedded progress bar on Continue Watching cards */}
            {showProgress && (
              <div
                aria-hidden="true"
                className="absolute inset-x-3 bottom-3 h-1 overflow-hidden rounded-full bg-white/25"
              >
                <div
                  className="h-full rounded-full bg-[#E6B84C]"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            )}

            {isLandscape && ott.availableInIndia && ott.primaryPlatform && (
              <div className="pointer-events-none absolute bottom-6 left-3 flex items-center gap-1.5 text-xs font-medium text-white/95 drop-shadow">
                <OttLogo platform={ott.primaryPlatform} size={14} className="shrink-0" />
                <span className="truncate">{ott.primaryShortLabel}</span>
              </div>
            )}

            {badge && (
              <span
                data-card-badge={badge}
                className={`pointer-events-none absolute z-10 rounded-md px-2 py-0.5 text-[11px] font-bold tracking-[0.02em] shadow ${
                  isLandscape
                    ? onQuickToggleWatchlist
                      ? "left-12 top-2"
                      : "left-2 top-2"
                    : "bottom-2 left-2"
                } ${
                  badge === "Today"
                    ? "bg-[#E6B84C] text-[#09090B]"
                    : badge === "This Week"
                      ? "bg-[#F5C518] text-[#111111]"
                      : "bg-[#111111]/92 text-white ring-1 ring-white/25"
                }`}
              >
                {badge}
              </span>
            )}

            {userRating && userRating > 0 && (
              <span className="ht-tabular absolute right-2 top-2 rounded-md bg-[#E6B84C] px-1.5 py-0.5 text-xs font-bold text-[#09090B] shadow">
                {userRating}★
              </span>
            )}

            {movie.collection_name && (
              <span
                className="ht-tv-only-flex pointer-events-none absolute bottom-2 right-2 z-10 items-center rounded-md border border-[#F5C518]/65 bg-[#09090D]/92 px-2 py-0.5 text-[11px] font-bold uppercase tracking-[0.06em] text-[#F5C518]"
                aria-label={`Franchise: ${movie.collection_name}`}
              >
                Franchise
              </span>
            )}
          </div>

          {/* Clean unboxed Netflix/Meta metadata caption strictly below artwork */}
          <div className="ht-card-caption mt-2.5 flex flex-1 flex-col px-0.5">
            <h3 className="ht-card-title line-clamp-1 text-[14.5px] font-semibold tracking-[-0.01em] text-[#F5F2EB] sm:text-[15.5px]">
              {movie.title}
            </h3>

            <div className="ht-card-meta mt-0.5 flex items-center gap-1.5 text-xs text-[#C2BEB6]">
              <span className="ht-tabular">{showProgress ? "Resume" : movie.year}</span>
              {showProgress && movie.runtime ? (
                <>
                  <span aria-hidden="true" className="text-[#8E8A82]">·</span>
                  <span className="ht-tabular">{movie.runtime} min</span>
                </>
              ) : (
                movie.score && (
                  <>
                    <span aria-hidden="true" className="text-[#8E8A82]">·</span>
                    <span className="ht-tabular font-semibold text-[#38C976]">
                      {movie.score.split(" ")[0]}
                    </span>
                  </>
                )
              )}
              {!dubLabel && (
                <>
                  <span aria-hidden="true" className="text-[#8E8A82]">·</span>
                  <span className="uppercase">{movie.lang_code}</span>
                </>
              )}
              {!showProgress && movie.runtime ? (
                <span className="ht-tv-only-inline ht-tabular text-[#D4D4D8]">
                  · {movie.runtime >= 60 ? `${Math.floor(movie.runtime / 60)}h ${movie.runtime % 60}m` : `${movie.runtime}m`}
                </span>
              ) : null}
            </div>

            {dubLabel && (
              <p className="ht-card-meta mt-0.5 line-clamp-1 text-xs font-medium text-[#F5F2EB]/85">
                {dubLabel}
              </p>
            )}

            {!isLandscape &&
              (ott.availableInIndia && ott.primaryPlatform ? (
                <div className="ht-card-meta mt-1 flex items-center gap-1.5 text-xs text-[#C2BEB6]">
                  <OttLogo platform={ott.primaryPlatform} size={14} className="shrink-0" />
                  <span className="min-w-0 truncate text-[#F5F2EB]/90">{ott.primaryShortLabel}</span>
                  {accessType && (
                    <span className="hidden truncate text-[#A6A29A] sm:inline">· {accessType}</span>
                  )}
                </div>
              ) : (
                <p
                  className="ht-card-meta mt-1 line-clamp-1 text-xs font-medium text-[#E6B84C]"
                  data-ott-unavailable="true"
                >
                  {INDIAN_OTT_UNAVAILABLE_MSG}
                </p>
              ))}

            {subtitle && subtitle !== INDIAN_OTT_UNAVAILABLE_MSG && (
              <p className="ht-card-meta mt-1 line-clamp-1 text-xs text-[#A6A29A]">
                {subtitle}
              </p>
            )}
          </div>
        </button>

        {/* Watchlist quick-action button (hidden in Smart TV mode where D-pad uses full detail view) */}
        {onQuickToggleWatchlist && (
          <button
            type="button"
            aria-label={inWatchlist ? `Remove ${movie.title} from Watchlist` : `Add ${movie.title} to Watchlist`}
            title={inWatchlist ? "Saved in Watchlist" : "Add to Watchlist"}
            onClick={(e) => {
              e.stopPropagation();
              setWatchlistPop(true);
              window.setTimeout(() => setWatchlistPop(false), 280);
              onQuickToggleWatchlist(movie);
            }}
            className={`ht-card-quick-action absolute left-2 top-2 z-20 flex h-11 w-11 items-center justify-center rounded-full backdrop-blur-md ring-1 transition-[transform,background-color,color,opacity] duration-200 active:scale-90 sm:h-10 sm:w-10 pointer-coarse:h-11 pointer-coarse:w-11 ${
              watchlistPop ? "ht-pop-active " : ""
            }${
              inWatchlist
                ? "bg-[#34D399]/92 text-[#07150F] ring-[#A7F3D0]/70 shadow-[0_6px_18px_rgba(52,211,153,0.35)]"
                : "bg-black/72 text-white/95 ring-white/28 hover:bg-[#F5C518] hover:text-black hover:ring-[#FDE68A] pointer-fine:opacity-0 pointer-fine:group-hover/card:opacity-100 pointer-fine:focus:opacity-100"
            }`}
          >
            {inWatchlist ? (
              <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
                <path d="M4.5 10.5l3.5 3.5 7.5-8" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
                <path d="M10 4.5v11M4.5 10h11" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
              </svg>
            )}
          </button>
        )}

        {onDismiss && (
          <button
            type="button"
            aria-label={`Not interested in ${movie.title}`}
            title="Not interested"
            onClick={(e) => {
              e.stopPropagation();
              onDismiss(movie);
            }}
            className="ht-card-quick-action absolute right-1.5 top-1.5 z-20 flex h-11 w-11 items-center justify-center rounded-full bg-black/80 text-sm font-semibold text-white opacity-0 ring-1 ring-white/25 transition-opacity hover:bg-[#E6B84C] hover:text-[#09090B] focus:opacity-100 group-hover/card:opacity-100 sm:h-10 sm:w-10 pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:opacity-85"
          >
            ×
          </button>
        )}
      </div>
    </div>
  );
}

export const MovieCard = memo(MovieCardInner);
