"use client";

import React, { useEffect, useMemo, useState } from "react";
import { MovieCard } from "@/components/MovieCard";
import { getWebApiUrl, isCrossOriginWebApi } from "@/lib/apiClient";
import {
  buildLocalActorFilmographyByGenre,
  mergeLocalAndRemoteActorFilmography,
} from "@/lib/actorFilmography";
import type { MovieDerivedEntry } from "@/lib/artworkSegregation";
import type { Movie } from "@/lib/types";

interface ActorGenreFilmographyViewProps {
  actorName: string;
  catalog: Movie[];
  derivedIndex?: Map<number, MovieDerivedEntry>;
  watchlistIds: Set<number>;
  ratings: Record<string, number>;
  isTv?: boolean;
  onOpenMovie: (movie: Movie) => void;
  onQuickToggleWatchlist?: (movie: Movie) => void;
  onClose?: () => void;
}

export function ActorGenreFilmographyView({
  actorName,
  catalog,
  derivedIndex,
  watchlistIds,
  ratings,
  isTv = false,
  onOpenMovie,
  onQuickToggleWatchlist,
  onClose,
}: ActorGenreFilmographyViewProps) {
  const [allowPre2000, setAllowPre2000] = useState(false);
  const [activeGenreKey, setActiveGenreKey] = useState<string>("all");
  const [remoteMovies, setRemoteMovies] = useState<Movie[]>([]);
  const [remoteLoading, setRemoteLoading] = useState(false);

  useEffect(() => {
    setActiveGenreKey("all");
  }, [actorName]);

  // Enrich local catalog filmography with full TMDB person credits when backend route is available
  useEffect(() => {
    const trimmed = actorName.trim();
    if (trimmed.length < 2) {
      setRemoteMovies([]);
      return;
    }
    const controller = new AbortController();
    setRemoteLoading(true);
    const params = new URLSearchParams({
      name: trimmed,
      allowPre2000: allowPre2000 ? "1" : "0",
    });
    const url = getWebApiUrl(`/api/actor/?${params.toString()}`);
    fetch(url, {
      method: "GET",
      credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { movies?: Movie[] } | null) => {
        if (controller.signal.aborted) return;
        setRemoteMovies(Array.isArray(data?.movies) ? data.movies : []);
      })
      .catch(() => {
        if (!controller.signal.aborted) setRemoteMovies([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setRemoteLoading(false);
      });

    return () => controller.abort();
  }, [actorName, allowPre2000]);

  const localFilmography = useMemo(
    () => buildLocalActorFilmographyByGenre(actorName, catalog, { allowPre2000 }),
    [actorName, catalog, allowPre2000]
  );

  const filmography = useMemo(
    () =>
      remoteMovies.length > 0
        ? mergeLocalAndRemoteActorFilmography(localFilmography, remoteMovies, { allowPre2000 })
        : localFilmography,
    [localFilmography, remoteMovies, allowPre2000]
  );

  const visibleBuckets = useMemo(() => {
    if (activeGenreKey === "all") return filmography.byGenre;
    return filmography.byGenre.filter((b) => b.key === activeGenreKey);
  }, [filmography.byGenre, activeGenreKey]);

  if (!actorName.trim() || (filmography.totalCount === 0 && !remoteLoading)) {
    return null;
  }

  return (
    <section
      aria-label={`${filmography.actorName} Complete Filmography by Genre`}
      className="ht-glass-surface rounded-2xl border border-white/[0.1] p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-[13px] font-medium uppercase tracking-[0.12em] text-[#E6B84C]">
            Complete Filmography · Divided by Genre
          </p>
          <div className="mt-1 flex flex-wrap items-baseline gap-3">
            <h2 className="text-[20px] font-semibold tracking-[-0.02em] text-white sm:text-[28px] sm:font-bold">
              {filmography.actorName}
            </h2>
            <span className="ht-tabular rounded-lg border border-white/12 bg-white/[0.06] px-2.5 py-1 text-[13px] font-medium text-white/90">
              {filmography.totalCount} {filmography.totalCount === 1 ? "film" : "films"}
              {remoteLoading ? " · checking full credits…" : ""}
            </span>
          </div>
          <p className="mt-1 text-[13px] text-white/60">
            Zero omissions across {filmography.byGenre.length} genre sections
            {!allowPre2000 ? " · 2000+ releases" : " · all eras including pre-2000"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={allowPre2000}
            onClick={() => setAllowPre2000((v) => !v)}
            className={`${isTv ? "min-h-[50px] px-4 text-[16px]" : "min-h-[44px] px-3.5 text-[13px]"} cursor-pointer rounded-lg font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] ${
              allowPre2000
                ? "bg-[#F5F2EB] text-[#09090B]"
                : "border border-white/15 bg-white/[0.06] text-[#F5F2EB]/85 hover:bg-white/[0.12] hover:text-[#F5F2EB]"
            }`}
          >
            {allowPre2000 ? "Including Pre-2000" : "Include Pre-2000"}
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className={`${isTv ? "min-h-[50px] px-4 text-[16px]" : "min-h-[44px] px-3.5 text-[13px]"} cursor-pointer rounded-lg border border-white/15 bg-white/[0.06] font-medium text-[#F5F2EB]/85 transition-colors hover:bg-white/[0.12] hover:text-[#F5F2EB] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C]`}
            >
              Close
            </button>
          )}
        </div>
      </div>

      {/* Genre jump bar */}
      {filmography.byGenre.length > 1 && (
        <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Filter filmography by genre">
          <button
            type="button"
            role="tab"
            aria-selected={activeGenreKey === "all"}
            onClick={() => setActiveGenreKey("all")}
            className={`${isTv ? "min-h-[50px] px-4 text-[16px]" : "min-h-[44px] px-3.5 text-[13px]"} cursor-pointer rounded-lg font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] ${
              activeGenreKey === "all"
                ? "bg-[#E6B84C] font-semibold text-[#09090B]"
                : "border border-white/10 bg-white/[0.05] text-[#C2BEB6] hover:bg-white/[0.1] hover:text-[#F5F2EB]"
            }`}
          >
            All Genres ({filmography.totalCount})
          </button>
          {filmography.byGenre.map((bucket) => (
            <button
              key={bucket.key}
              type="button"
              role="tab"
              aria-selected={activeGenreKey === bucket.key}
              onClick={() => setActiveGenreKey(bucket.key)}
              className={`${isTv ? "min-h-[50px] px-4 text-[16px]" : "min-h-[44px] px-3.5 text-[13px]"} cursor-pointer rounded-lg font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] ${
                activeGenreKey === bucket.key
                  ? "bg-[#F5F2EB] font-semibold text-[#09090B]"
                  : "border border-white/10 bg-white/[0.05] text-[#C2BEB6] hover:bg-white/[0.1] hover:text-[#F5F2EB]"
              }`}
            >
              {bucket.label} ({bucket.movies.length})
            </button>
          ))}
        </div>
      )}

      {/* Genre-partitioned filmography grids — zero cards omitted */}
      <div className="mt-6 space-y-6">
        {visibleBuckets.map((bucket) => (
          <div key={bucket.key} className="space-y-3">
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-2">
              <h3 className="text-[16px] font-medium tracking-[-0.01em] text-white sm:text-[20px] sm:font-semibold">
                {bucket.label}
              </h3>
              <span className="ht-tabular text-[13px] text-white/55">
                {bucket.movies.length} {bucket.movies.length === 1 ? "title" : "titles"}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {bucket.movies.map((mv) => (
                <MovieCard
                  key={`${bucket.key}-${mv.id}`}
                  movie={mv}
                  fluidWidth
                  derived={derivedIndex?.get(mv.id)}
                  inWatchlist={watchlistIds.has(mv.id)}
                  userRating={ratings[String(mv.id)]}
                  onOpen={onOpenMovie}
                  onQuickToggleWatchlist={onQuickToggleWatchlist}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
