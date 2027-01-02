"use client";

import React, { useEffect, useRef, useState } from "react";
import { MovieCard } from "@/components/MovieCard";
import type { MovieDerivedEntry } from "@/lib/artworkSegregation";
import {
  isTvBackKeyEvent,
  moveSpatialFocus,
  trapFocusInContainer,
} from "@/lib/spatialNav";
import { normalizeTvKey } from "@/lib/tvBridge";
import type { Movie } from "@/lib/types";

interface GenreShowcaseModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  accentColor?: string;
  movies: Movie[];
  derivedIndex?: Map<number, MovieDerivedEntry>;
  watchlistIds?: Set<number>;
  ratings: Record<string, number>;
  preferredPlatform?: string;
  isTv?: boolean;
  isCompactViewport?: boolean;
  onOpenMovie: (movie: Movie) => void;
  onQuickToggleWatchlist?: (movie: Movie) => void;
  onClose: () => void;
}

export function GenreShowcaseModal({
  open,
  title,
  subtitle,
  accentColor = "#F5C518",
  movies,
  derivedIndex,
  watchlistIds,
  ratings,
  preferredPlatform,
  isTv = false,
  isCompactViewport = false,
  onOpenMovie,
  onQuickToggleWatchlist,
  onClose,
}: GenreShowcaseModalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const batchSize = isTv ? 12 : 24;
  const [visibleCount, setVisibleCount] = useState(batchSize);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (open) {
      setVisibleCount(batchSize);
    }
  }, [open, title, movies.length, batchSize]);

  useEffect(() => {
    if (!open || visibleCount >= movies.length) return;
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount((prev) => Math.min(movies.length, prev + batchSize));
        }
      },
      { rootMargin: "240px 0px" }
    );
    obs.observe(sentinel);
    return () => obs.disconnect();
  }, [open, visibleCount, movies.length, batchSize]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const cleanupTrap = trapFocusInContainer(containerRef.current);
    const frame = window.requestAnimationFrame(() => {
      const first =
        containerRef.current?.querySelector<HTMLElement>("[data-rail-item='true']") ||
        containerRef.current?.querySelector<HTMLElement>("#ht-genre-showcase-close");
      first?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || isTvBackKeyEvent(e)) {
        e.preventDefault();
        closeRef.current();
        return;
      }
      const action = normalizeTvKey(e.key, e.keyCode);
      if (
        (action.type === "up" ||
          action.type === "down" ||
          action.type === "left" ||
          action.type === "right") &&
        (isTv || document.documentElement.dataset.inputMode === "dpad")
      ) {
        const moved = moveSpatialFocus(action.type, {
          container: containerRef.current || undefined,
          strictAxis: false,
        });
        if (moved) e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      cleanupTrap();
      window.removeEventListener("keydown", onKey);
      restoreFocusRef.current?.focus();
    };
  }, [open, isTv]);

  if (!open) return null;

  const visibleMovies = movies.slice(0, visibleCount);
  const remaining = Math.max(0, movies.length - visibleMovies.length);

  return (
    <div
      ref={containerRef}
      id="ht-genre-showcase-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex flex-col bg-[#09090B]/96 backdrop-blur-xl"
    >
      <div className="mx-auto flex w-full max-w-[var(--stage-max-width)] items-center justify-between gap-4 border-b border-white/10 px-4 py-4 sm:px-8">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="h-3 w-3 shrink-0 rounded-full"
              style={{ backgroundColor: accentColor }}
            />
            <h2 className="truncate text-[20px] font-semibold tracking-[-0.02em] text-white sm:text-[28px] sm:font-bold">
              {title}
            </h2>
          </div>
          {subtitle && <p className="mt-0.5 truncate text-[13px] text-white/65 sm:text-sm">{subtitle}</p>}
          <p className="ht-tabular mt-0.5 text-[13px] font-medium text-white/55">
            Showing {visibleMovies.length} of {movies.length} more titles beyond the inline reel
          </p>
        </div>
        <button
          type="button"
          id="ht-genre-showcase-close"
          aria-label="Close view all"
          onClick={onClose}
          className="flex min-h-[44px] shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/[0.08] px-4 text-sm font-semibold text-white hover:bg-white/[0.16]"
        >
          Close ×
        </button>
      </div>

      <div className="ht-rail-scroll mx-auto w-full max-w-[var(--stage-max-width)] flex-1 overflow-y-auto px-4 pb-[calc(32px+env(safe-area-inset-bottom))] pt-5 sm:px-8">
        {movies.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/15 bg-[#141414] p-8 text-center">
            <p className="text-base font-semibold text-white">No movies available in this shelf</p>
            <p className="mt-1 text-xs text-[#B3B3B3]">
              Try clearing active language or OTT platform filters to see more titles.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-4 min-h-[44px] rounded-xl bg-[#E6B84C] px-5 text-xs font-semibold text-[#09090B] hover:bg-[#F2CA63]"
            >
              Back to Home
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {visibleMovies.map((mv) => (
                <MovieCard
                  key={mv.id}
                  movie={mv}
                  fluidWidth
                  isCompactViewport={isCompactViewport}
                  derived={derivedIndex?.get(mv.id)}
                  inWatchlist={watchlistIds?.has(mv.id)}
                  preferredPlatform={preferredPlatform}
                  userRating={ratings[String(mv.id)]}
                  onOpen={(m) => {
                    onClose();
                    onOpenMovie(m);
                  }}
                  onQuickToggleWatchlist={onQuickToggleWatchlist}
                />
              ))}
            </div>
            {remaining > 0 && (
              <div ref={sentinelRef} className="flex justify-center pt-2">
                <button
                  type="button"
                  data-rail-item="true"
                  onClick={() => setVisibleCount((prev) => Math.min(movies.length, prev + batchSize))}
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-white/18 bg-[#181818] px-6 text-sm font-semibold text-white transition-colors hover:border-[#F5C518] hover:bg-[#232323]"
                >
                  <span>Load more</span>
                  <span className="ht-tabular text-xs text-[#B3B3B3]">({remaining} left)</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
