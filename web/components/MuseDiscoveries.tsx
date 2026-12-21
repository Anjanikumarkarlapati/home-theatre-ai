"use client";

import React from "react";
import type { Movie, MusePick } from "@/lib/types";
import { MovieCard } from "./MovieCard";

interface MuseDiscoveriesProps {
  picks: MusePick[];
  ratings: Record<string, number>;
  onOpenMovie: (movie: Movie) => void;
}

export function MuseDiscoveries({ picks, ratings, onOpenMovie }: MuseDiscoveriesProps) {
  if (picks.length === 0) return null;

  return (
    <section
      id="section-muse-discoveries"
      className="mt-7 rounded-2xl border border-[#63b58b]/30 bg-[#141210] p-4 sm:p-5"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-bold tracking-tight text-[#f0ebe1] sm:text-xl">
              Muse Discoveries
            </h2>
            <span className="rounded-full border border-[#63b58b]/40 bg-[#1b1916] px-2.5 py-0.5 text-[11px] font-semibold text-[#63b58b]">
              Serendipity
            </span>
          </div>
          <p className="mt-0.5 text-xs text-[#8f877b]">
            Unexpected cross-genre &amp; cross-language picks beyond your usual rotation.
          </p>
        </div>
      </div>

      <div
        id="rail-muse_discoveries"
        className="ht-rail-scroll flex gap-3 overflow-x-auto pb-2"
      >
        {picks.map((pick) => (
          <MovieCard
            key={pick.movie.id}
            movie={pick.movie}
            userRating={ratings[String(pick.movie.id)]}
            badge="Muse"
            subtitle={pick.museReason}
            onOpen={onOpenMovie}
          />
        ))}
      </div>
    </section>
  );
}
