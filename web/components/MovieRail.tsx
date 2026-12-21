"use client";

import React, { useRef, useState } from "react";
import type { Movie } from "@/lib/types";
import { MovieCard } from "./MovieCard";

interface MovieRailProps {
  id: string;
  railId: string;
  title: string;
  subtitle?: string;
  movies: Movie[];
  preferredPlatform?: string;
  subtitlesById?: Record<number, string>;
  badge?: string;
  ratings: Record<string, number>;
  onOpenMovie: (movie: Movie, position?: number) => void;
  onDismissMovie?: (movie: Movie) => void;
  onFocusStart?: (movieId: number, position: number) => void;
  onFocusEnd?: (movieId: number) => void;
}

export function MovieRail({
  id,
  railId,
  title,
  subtitle,
  movies,
  preferredPlatform,
  subtitlesById,
  badge,
  ratings,
  onOpenMovie,
  onDismissMovie,
  onFocusStart,
  onFocusEnd,
}: MovieRailProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);

  if (movies.length === 0) return null;

  const scrollBy = (dir: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(360, el.clientWidth * 0.78), behavior: "smooth" });
  };

  const visibleMovies = expanded ? movies : movies.slice(0, 20);

  return (
    <section id={id} className="mt-7">
      <div className="mb-3 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-bold tracking-tight text-[#f0ebe1] sm:text-xl">
            {title}
          </h2>
          {subtitle && (
            <p className="truncate text-xs text-[#8f877b]">{subtitle}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {movies.length > 20 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="min-h-[44px] rounded-lg border border-[#f0ebe1]/15 bg-[#1b1916] px-3 text-xs font-medium text-[#b5ada0] hover:text-[#f0ebe1] pointer-fine:min-h-[36px]"
            >
              {expanded ? "Collapse" : `View All (${movies.length})`}
            </button>
          )}
          {/* Scroll paddles strictly shown for fine pointers (desktop mouse), hidden on touch & TV */}
          <div className="hidden items-center gap-1 pointer-fine:flex">
            <button
              type="button"
              aria-label={`Scroll ${title} left`}
              onClick={() => scrollBy(-1)}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-[#f0ebe1]/15 bg-[#1b1916] text-sm text-[#f0ebe1] hover:border-[#e66c49]"
            >
              ‹
            </button>
            <button
              type="button"
              aria-label={`Scroll ${title} right`}
              onClick={() => scrollBy(1)}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-[#f0ebe1]/15 bg-[#1b1916] text-sm text-[#f0ebe1] hover:border-[#e66c49]"
            >
              ›
            </button>
          </div>
        </div>
      </div>

      {expanded ? (
        <div
          id={railId}
          data-rail-id={railId}
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
        >
          {visibleMovies.map((mv, idx) => (
            <MovieCard
              key={mv.id}
              movie={mv}
              preferredPlatform={preferredPlatform}
              userRating={ratings[String(mv.id)]}
              badge={badge}
              subtitle={subtitlesById?.[mv.id]}
              onOpen={(m) => onOpenMovie(m, idx)}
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
          className="ht-rail-scroll flex gap-3 overflow-x-auto pb-2 pointer-coarse:snap-x pointer-coarse:snap-mandatory scroll-pl-1"
        >
          {visibleMovies.map((mv, idx) => (
            <MovieCard
              key={mv.id}
              movie={mv}
              preferredPlatform={preferredPlatform}
              userRating={ratings[String(mv.id)]}
              badge={badge}
              subtitle={subtitlesById?.[mv.id]}
              onOpen={(m) => onOpenMovie(m, idx)}
              onDismiss={onDismissMovie}
              onFocusStart={onFocusStart ? (mid) => onFocusStart(mid, idx) : undefined}
              onFocusEnd={onFocusEnd}
            />
          ))}
        </div>
      )}
    </section>
  );
}
