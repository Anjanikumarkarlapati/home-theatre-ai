"use client";

import React from "react";
import type { Movie } from "@/lib/types";

interface MovieCardProps {
  movie: Movie;
  userRating?: number;
  subtitle?: string;
  badge?: string;
  onOpen: (movie: Movie) => void;
  onQuickRate?: (movie: Movie, stars: number) => void;
}

export function MovieCard({
  movie,
  userRating,
  subtitle,
  badge,
  onOpen,
}: MovieCardProps) {
  const poster = movie.poster_url || movie.backdrop_url || "";

  return (
    <button
      type="button"
      data-movie-id={movie.id}
      onClick={() => onOpen(movie)}
      className="ht-card ht-card-focus group flex w-[148px] shrink-0 flex-col overflow-hidden rounded-xl border border-[#f0ebe1]/10 bg-[#1b1916] text-left transition-transform hover:border-[#e66c49]/70 sm:w-[168px] lg:w-[184px]"
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#25221d]">
        {poster ? (
          <img
            src={poster}
            alt={movie.title}
            loading="lazy"
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center p-3 text-center text-xs font-medium text-[#8f877b]">
            {movie.title}
          </div>
        )}
        {badge && (
          <span className="absolute left-2 top-2 rounded-md bg-[#0e0d0b]/90 px-2 py-0.5 text-[10px] font-semibold text-[#c9a461]">
            {badge}
          </span>
        )}
        {userRating && userRating > 0 && (
          <span className="absolute right-2 top-2 rounded-md bg-[#e66c49] px-1.5 py-0.5 text-[10px] font-bold text-[#0e0d0b]">
            {userRating}★
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col justify-between p-2.5">
        <div>
          <h3 className="line-clamp-1 text-sm font-semibold text-[#f0ebe1]">
            {movie.title}
          </h3>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#8f877b]">
            <span>{movie.year}</span>
            {movie.score && <span className="text-[#63b58b]">{movie.score.split(" ")[0]}</span>}
            <span className="uppercase">{movie.lang_code}</span>
          </div>
        </div>
        {subtitle && (
          <p className="mt-1.5 line-clamp-2 text-[11px] leading-snug text-[#b5ada0]">
            {subtitle}
          </p>
        )}
      </div>
    </button>
  );
}
