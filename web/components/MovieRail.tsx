"use client";

import React, { useRef, useState } from "react";
import type { MovieDerivedEntry } from "@/lib/artworkSegregation";
import { useMagneticHover } from "@/lib/useApplePhysics";
import type { Movie } from "@/lib/types";
import { MovieCard, type MovieCardVariant } from "./MovieCard";

interface MovieRailProps {
  id: string;
  railId: string;
  title: string;
  subtitle?: string;
  accentColor?: string;
  initialVisibleCount?: number;
  onViewAll?: () => void;
  movies: Movie[];
  variant?: MovieCardVariant;
  numbered?: boolean;
  derivedIndex?: Map<number, MovieDerivedEntry>;
  watchlistIds?: Set<number>;
  headerAccessory?: React.ReactNode;
  preferredPlatform?: string;
  subtitlesById?: Record<number, string>;
  badge?: string;
  badgesById?: Record<number, string>;
  emptyMessage?: string;
  showProgress?: boolean;
  ratings: Record<string, number>;
  onOpenMovie: (movie: Movie, position?: number) => void;
  onQuickToggleWatchlist?: (movie: Movie) => void;
  onDismissMovie?: (movie: Movie) => void;
  onFocusStart?: (movieId: number, position: number) => void;
  onFocusEnd?: (movieId: number) => void;
}

export function MovieRail({
  id,
  railId,
  title,
  subtitle,
  accentColor,
  initialVisibleCount = 8,
  onViewAll,
  movies,
  variant = "poster",
  numbered = false,
  derivedIndex,
  watchlistIds,
  headerAccessory,
  preferredPlatform,
  subtitlesById,
  badge,
  badgesById,
  emptyMessage,
  showProgress = false,
  ratings,
  onOpenMovie,
  onQuickToggleWatchlist,
  onDismissMovie,
  onFocusStart,
  onFocusEnd,
}: MovieRailProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const leftMag = useMagneticHover<HTMLButtonElement>(2.5);
  const rightMag = useMagneticHover<HTMLButtonElement>(2.5);

  if (movies.length === 0 && !emptyMessage) return null;

  const isLandscape = variant === "landscape";

  const scrollBy = (dir: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(400, el.clientWidth * 0.8), behavior: "smooth" });
  };

  const visibleMovies = expanded ? movies : movies.slice(0, initialVisibleCount);
  const canViewAll = movies.length > initialVisibleCount || Boolean(onViewAll && movies.length > 0);

  return (
    <section id={id} className="ht-rail-cv mt-9 sm:mt-11 lg:mt-13">
      <div className="mb-3.5 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 flex items-start gap-2.5">
          {accentColor && (
            <span
              aria-hidden="true"
              className="mt-1 h-5 w-1 shrink-0 rounded-full"
              style={{ backgroundColor: accentColor }}
            />
          )}
          <div className="min-w-0">
            <h2 className="ht-section-title truncate font-semibold text-white">
              {title}
            </h2>
            {subtitle && (
              <p className="ht-tabular mt-1 truncate text-xs text-[#8C8C8C] sm:text-[13px]">
                {subtitle}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          {headerAccessory}

          {canViewAll && (
            <button
              type="button"
              data-view-all-rail={railId}
              onClick={() => (onViewAll ? onViewAll() : setExpanded((v) => !v))}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.05] px-3.5 text-xs font-semibold text-white transition-colors hover:border-white/30 hover:bg-white/[0.12] pointer-fine:min-h-[34px]"
            >
              {accentColor && (
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: accentColor }}
                />
              )}
              <span>{expanded && !onViewAll ? "Show Less" : `View All (${movies.length})`}</span>
            </button>
          )}

          {/* Fine-pointer magnetic glass scroll paddles */}
          {!expanded && (
            <div className="hidden items-center gap-1.5 pointer-fine:flex">
              <button
                type="button"
                aria-label={`Scroll ${title} left`}
                onClick={() => scrollBy(-1)}
                {...leftMag}
                className="ht-glass-elevated ht-magnetic flex h-9 w-9 items-center justify-center rounded-full border text-base text-white hover:bg-[#2d2d2d]/90"
              >
                ‹
              </button>
              <button
                type="button"
                aria-label={`Scroll ${title} right`}
                onClick={() => scrollBy(1)}
                {...rightMag}
                className="ht-glass-elevated ht-magnetic flex h-9 w-9 items-center justify-center rounded-full border text-base text-white hover:bg-[#2d2d2d]/90"
              >
                ›
              </button>
            </div>
          )}
        </div>
      </div>

      {movies.length === 0 ? (
        <div
          id={railId}
          data-rail-id={railId}
          className="rounded-2xl border border-dashed border-white/15 bg-[#0D0D0D] px-5 py-6 text-sm text-[#B3B3B3]"
        >
          {emptyMessage}
        </div>
      ) : expanded ? (
        <div
          id={railId}
          data-rail-id={railId}
          className={
            isLandscape
              ? "grid grid-cols-1 gap-x-5 gap-y-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
              : "grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
          }
        >
          {visibleMovies.map((mv, idx) => (
            <MovieCard
              key={mv.id}
              movie={mv}
              variant={variant}
              rankNumber={numbered ? idx + 1 : undefined}
              derived={derivedIndex?.get(mv.id)}
              inWatchlist={watchlistIds?.has(mv.id)}
              fluidWidth
              preferredPlatform={preferredPlatform}
              userRating={ratings[String(mv.id)]}
              badge={badgesById?.[mv.id] ?? badge}
              showProgress={showProgress}
              subtitle={subtitlesById?.[mv.id]}
              onOpen={(m) => onOpenMovie(m, idx)}
              onQuickToggleWatchlist={onQuickToggleWatchlist}
              onDismiss={onDismissMovie}
              onFocusStart={onFocusStart ? (mid) => onFocusStart(mid, idx) : undefined}
              onFocusEnd={onFocusEnd}
            />
          ))}
        </div>
      ) : (
        <div
          ref={scrollerRef}
          id={railId}
          data-rail-id={railId}
          className="ht-rail-scroll flex gap-4 overflow-x-auto pb-5 pt-2.5 sm:gap-5 lg:gap-6"
        >
          {visibleMovies.map((mv, idx) => (
            <MovieCard
              key={mv.id}
              movie={mv}
              variant={variant}
              rankNumber={numbered ? idx + 1 : undefined}
              derived={derivedIndex?.get(mv.id)}
              inWatchlist={watchlistIds?.has(mv.id)}
              preferredPlatform={preferredPlatform}
              userRating={ratings[String(mv.id)]}
              badge={badgesById?.[mv.id] ?? badge}
              showProgress={showProgress}
              subtitle={subtitlesById?.[mv.id]}
              onOpen={(m) => onOpenMovie(m, idx)}
              onQuickToggleWatchlist={onQuickToggleWatchlist}
              onDismiss={onDismissMovie}
              onFocusStart={onFocusStart ? (mid) => onFocusStart(mid, idx) : undefined}
              onFocusEnd={onFocusEnd}
            />
          ))}
          {!expanded && canViewAll && movies.length > initialVisibleCount && (
            <button
              type="button"
              onClick={() => (onViewAll ? onViewAll() : setExpanded(true))}
              aria-label={`View all ${movies.length} movies in ${title}`}
              className="flex shrink-0 snap-start flex-col items-center justify-center rounded-[14px] border border-dashed border-white/20 bg-white/[0.03] px-5 text-center transition-colors hover:border-white/40 hover:bg-white/[0.08]"
              style={{
                width: isLandscape ? "200px" : "148px",
                minHeight: isLandscape ? "140px" : "210px",
              }}
            >
              <span
                className="mb-2 flex h-10 w-10 items-center justify-center rounded-full text-lg font-bold text-black"
                style={{ backgroundColor: accentColor || "#F5C518" }}
              >
                →
              </span>
              <span className="text-sm font-semibold text-white">View All</span>
              <span className="mt-0.5 text-xs text-[#B3B3B3]">{movies.length} titles</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}
