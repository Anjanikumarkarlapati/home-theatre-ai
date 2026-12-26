"use client";

import React, { useEffect } from "react";
import { MovieCard } from "@/components/MovieCard";
import type { MovieDerivedEntry } from "@/lib/artworkSegregation";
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
  onOpenMovie,
  onQuickToggleWatchlist,
  onClose,
}: GenreShowcaseModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      id="ht-genre-showcase-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex flex-col bg-[#0D0D10]/96 backdrop-blur-md"
    >
      <div className="mx-auto flex w-full max-w-[var(--stage-max-width)] items-center justify-between gap-4 border-b border-white/10 px-4 py-4 sm:px-8">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="h-3 w-3 shrink-0 rounded-full"
              style={{ backgroundColor: accentColor }}
            />
            <h2 className="truncate text-xl font-bold tracking-[-0.02em] text-white sm:text-2xl">
              {title}
            </h2>
          </div>
          {subtitle && <p className="mt-0.5 truncate text-xs text-[#B3B3B3] sm:text-sm">{subtitle}</p>}
          <p className="mt-0.5 text-xs font-medium text-[#8C8C8C]">{movies.length} movies matching your filter</p>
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
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {movies.map((mv) => (
            <MovieCard
              key={mv.id}
              movie={mv}
              fluidWidth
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
      </div>
    </div>
  );
}
