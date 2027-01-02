"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import type { MovieDerivedEntry } from "@/lib/artworkSegregation";
import { splitReelAndViewAll } from "@/lib/categoryRails";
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
  /** Optional explicit disjoint overflow pool for View All (must not overlap movies) */
  overflowMovies?: Movie[];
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
  isCompactViewport?: boolean;
  isTv?: boolean;
  ratings: Record<string, number>;
  onOpenMovie: (movie: Movie, position?: number) => void;
  onQuickToggleWatchlist?: (movie: Movie) => void;
  onDismissMovie?: (movie: Movie) => void;
  onFocusStart?: (movieId: number, position: number) => void;
  onFocusEnd?: (movieId: number) => void;
}

function MovieRailInner({
  id,
  railId,
  title,
  subtitle,
  accentColor,
  initialVisibleCount = 8,
  onViewAll,
  movies,
  overflowMovies,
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
  isCompactViewport = false,
  isTv = false,
  ratings,
  onOpenMovie,
  onQuickToggleWatchlist,
  onDismissMovie,
  onFocusStart,
  onFocusEnd,
}: MovieRailProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const batchSize = isTv ? 12 : 24;
  const [expandedLimit, setExpandedLimit] = useState(batchSize);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const leftMag = useMagneticHover<HTMLButtonElement>(2.5);
  const rightMag = useMagneticHover<HTMLButtonElement>(2.5);

  const { reelItems, viewAllItems } = useMemo(() => {
    if (overflowMovies) {
      const reelIds = new Set(movies.map((m) => m.id));
      return {
        reelItems: movies,
        viewAllItems: overflowMovies.filter((m) => !reelIds.has(m.id)),
      };
    }
    return splitReelAndViewAll(movies, initialVisibleCount);
  }, [movies, overflowMovies, initialVisibleCount]);

  useEffect(() => {
    setExpandedLimit(batchSize);
  }, [batchSize, expanded, viewAllItems.length]);

  useEffect(() => {
    if (!expanded || expandedLimit >= viewAllItems.length) return;
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setExpandedLimit((prev) => Math.min(viewAllItems.length, prev + batchSize));
        }
      },
      { rootMargin: "240px 0px" }
    );
    obs.observe(sentinel);
    return () => obs.disconnect();
  }, [expanded, expandedLimit, viewAllItems.length, batchSize]);

  useEffect(() => {
    if (expanded) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    const el = scrollerRef.current;
    if (!el) return;
    const syncEdges = () => {
      setCanScrollLeft(el.scrollLeft > 8);
      setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 8);
    };
    syncEdges();
    el.addEventListener("scroll", syncEdges, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(syncEdges);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener("scroll", syncEdges);
      ro?.disconnect();
    };
  }, [expanded, reelItems.length, viewAllItems.length]);

  if (movies.length === 0 && !emptyMessage) return null;

  const isLandscape = variant === "landscape";

  const scrollBy = (dir: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(400, el.clientWidth * 0.8), behavior: "smooth" });
  };

  const visibleOverflow = expanded ? viewAllItems.slice(0, expandedLimit) : [];
  const remainingExpanded = expanded ? Math.max(0, viewAllItems.length - visibleOverflow.length) : 0;
  const canViewAll = viewAllItems.length > 0 || Boolean(onViewAll && movies.length > 0);

  return (
    <section id={id} className="ht-rail-cv mt-9 sm:mt-11 lg:mt-13">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="ht-section-title flex items-center gap-2.5 font-semibold tracking-[-0.018em] text-[#F5F2EB]">
            {accentColor && (
              <span
                aria-hidden="true"
                className="h-4 w-1 shrink-0 rounded-full"
                style={{ backgroundColor: accentColor }}
              />
            )}
            <span>{title}</span>
          </h2>
          {subtitle && (
            <p className="ht-rail-subtitle mt-1 text-[13px] leading-snug text-[#A6A29A] sm:text-sm">
              {subtitle}
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          {headerAccessory}

          {canViewAll && (
            <button
              type="button"
              data-view-all-rail={railId}
              onClick={() => (onViewAll ? onViewAll() : setExpanded((v) => !v))}
              className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#E6B84C]/22 bg-[#131317]/80 px-4 text-xs font-semibold text-[#F5F2EB]/92 transition-colors hover:border-[#E6B84C]/55 hover:bg-[#1D1D23] hover:text-[#F2CA63] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] sm:pointer-fine:min-h-[38px]"
            >
              <span>
                {expanded && !onViewAll ? "Show Less" : "View All"}
              </span>
              {(!expanded || onViewAll) && viewAllItems.length > 0 && (
                <span className="ht-tabular text-[#A6A29A]">· +{viewAllItems.length} more</span>
              )}
              <span aria-hidden="true" className="text-sm leading-none text-[#E6B84C]">›</span>
            </button>
          )}

          {/* Fine-pointer magnetic glass scroll paddles */}
          {!expanded && (
            <div className="hidden items-center gap-1.5 sm:pointer-fine:flex">
              <button
                type="button"
                aria-label={`Scroll ${title} left`}
                disabled={!canScrollLeft}
                onClick={() => scrollBy(-1)}
                {...leftMag}
                className="ht-glass-elevated ht-magnetic flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border text-base text-[#F5F2EB] transition-opacity hover:bg-[#26262F]/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] disabled:cursor-default disabled:opacity-30"
              >
                ‹
              </button>
              <button
                type="button"
                aria-label={`Scroll ${title} right`}
                disabled={!canScrollRight}
                onClick={() => scrollBy(1)}
                {...rightMag}
                className="ht-glass-elevated ht-magnetic flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border text-base text-[#F5F2EB] transition-opacity hover:bg-[#26262F]/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] disabled:cursor-default disabled:opacity-30"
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
          className="rounded-2xl border border-dashed border-white/15 bg-[#131317] px-5 py-6 text-sm text-[#C2BEB6]"
        >
          {emptyMessage}
        </div>
      ) : expanded ? (
        <div className="space-y-5">
          <div
            id={railId}
            data-rail-id={railId}
            className={
              isLandscape
                ? "grid grid-cols-1 gap-x-5 gap-y-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
                : "grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
            }
          >
            {visibleOverflow.map((mv, idx) => (
              <MovieCard
                key={mv.id}
                movie={mv}
                variant={variant}
                rankNumber={numbered ? reelItems.length + idx + 1 : undefined}
                derived={derivedIndex?.get(mv.id)}
                inWatchlist={watchlistIds?.has(mv.id)}
                fluidWidth
                isCompactViewport={isCompactViewport}
                preferredPlatform={preferredPlatform}
                userRating={ratings[String(mv.id)]}
                badge={badgesById?.[mv.id] ?? badge}
                showProgress={showProgress}
                subtitle={subtitlesById?.[mv.id]}
                onOpen={(m) => onOpenMovie(m, reelItems.length + idx)}
                onQuickToggleWatchlist={onQuickToggleWatchlist}
                onDismiss={onDismissMovie}
                onFocusStart={
                  onFocusStart ? (mid) => onFocusStart(mid, reelItems.length + idx) : undefined
                }
                onFocusEnd={onFocusEnd}
              />
            ))}
          </div>
          {remainingExpanded > 0 && (
            <div ref={loadMoreSentinelRef} className="flex justify-center pt-1">
              <button
                type="button"
                data-rail-item="true"
                onClick={() =>
                  setExpandedLimit((prev) => Math.min(viewAllItems.length, prev + batchSize))
                }
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/18 bg-[#181818] px-6 text-sm font-semibold text-white transition-colors hover:border-[#F5C518] hover:bg-[#232323]"
              >
                <span>Load more</span>
                <span className="ht-tabular text-xs text-[#B3B3B3]">({remainingExpanded} left)</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="ht-rail-edge-wrap relative">
          <div
            aria-hidden="true"
            className={`ht-rail-edge ht-rail-edge-left ${canScrollLeft ? "opacity-100" : "opacity-0"}`}
          />
          <div
            aria-hidden="true"
            className={`ht-rail-edge ht-rail-edge-right ${canScrollRight ? "opacity-100" : "opacity-0"}`}
          />
          <div
            ref={scrollerRef}
            id={railId}
            data-rail-id={railId}
            className="ht-rail-scroll flex gap-4 overflow-x-auto pb-5 pt-2.5 sm:gap-5 lg:gap-6"
          >
            {reelItems.map((mv, idx) => (
              <MovieCard
                key={mv.id}
                movie={mv}
                variant={variant}
                rankNumber={numbered ? idx + 1 : undefined}
                derived={derivedIndex?.get(mv.id)}
                inWatchlist={watchlistIds?.has(mv.id)}
                isCompactViewport={isCompactViewport}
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
            {!expanded && canViewAll && viewAllItems.length > 0 && (
              <button
                type="button"
                data-rail-item="true"
                data-focus-group="rail"
                onClick={() => (onViewAll ? onViewAll() : setExpanded(true))}
                aria-label={`View ${viewAllItems.length} more movies in ${title}`}
                className="ht-card-focus flex shrink-0 cursor-pointer snap-start flex-col items-center justify-center rounded-2xl border border-[#E6B84C]/22 bg-[#131317]/80 px-5 text-center transition-colors hover:border-[#E6B84C]/55 hover:bg-[#1D1D23] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C]"
                style={{
                  width: isLandscape ? "200px" : "152px",
                  minHeight: isLandscape ? "140px" : "220px",
                }}
              >
                <span className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-full bg-[#E6B84C]/12 text-lg font-semibold text-[#E6B84C] ring-1 ring-[#E6B84C]/35">
                  →
                </span>
                <span className="text-sm font-semibold text-[#F5F2EB]">View All</span>
                <span className="ht-tabular mt-0.5 text-xs text-[#A6A29A]">+{viewAllItems.length} more</span>
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export const MovieRail = React.memo(MovieRailInner);
