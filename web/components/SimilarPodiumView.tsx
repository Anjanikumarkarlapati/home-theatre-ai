"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { OttLogo } from "@/components/OttLogo";
import { isSafeHttpsUrl } from "@/lib/ottPlatforms";
import { resolveMovieFranchise } from "@/lib/franchiseGraph";
import {
  rankSimilarMovies,
  searchAnchorMovies,
  SIMILAR_MATCH_OPTIONS,
  type SimilarMatchMode,
} from "@/lib/similarMovies";
import type { Movie } from "@/lib/types";

interface SimilarPodiumViewProps {
  catalog: Movie[];
  anchorMovie: Movie | null;
  watchlistIds: Set<number>;
  ratings: Record<string, number>;
  excludedIds?: Set<number>;
  onSelectAnchor: (movie: Movie) => void;
  onOpenMovie: (movie: Movie) => void;
  onToggleWatchlist: (movie: Movie) => void;
}

export function SimilarPodiumView({
  catalog,
  anchorMovie,
  watchlistIds,
  ratings,
  excludedIds,
  onSelectAnchor,
  onOpenMovie,
  onToggleWatchlist,
}: SimilarPodiumViewProps) {
  const [query, setQuery] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [mode, setMode] = useState<SimilarMatchMode>("all");
  const [showFloatingAnchor, setShowFloatingAnchor] = useState(false);
  const podiumRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = podiumRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setShowFloatingAnchor(false);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setShowFloatingAnchor(!entry.isIntersecting && entry.boundingClientRect.bottom < 80);
      },
      { threshold: 0.1 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [anchorMovie?.id]);

  const suggestions = useMemo(
    () => searchAnchorMovies(query, catalog, 8),
    [query, catalog]
  );

  const franchiseInfo = useMemo(() => {
    if (!anchorMovie) return null;
    return resolveMovieFranchise(anchorMovie, catalog);
  }, [anchorMovie, catalog]);

  const effectiveMode: SimilarMatchMode =
    mode === "franchise" && !franchiseInfo ? "all" : mode;

  const matches = useMemo(() => {
    if (!anchorMovie) return [];
    return rankSimilarMovies(anchorMovie, catalog, effectiveMode, excludedIds, 24);
  }, [anchorMovie, catalog, effectiveMode, excludedIds]);

  const anchorBackdrop =
    anchorMovie && isSafeHttpsUrl(anchorMovie.backdrop_url || anchorMovie.poster_url)
      ? (anchorMovie.backdrop_url || anchorMovie.poster_url || "").trim()
      : "";
  const anchorPoster =
    anchorMovie && isSafeHttpsUrl(anchorMovie.poster_url || anchorMovie.backdrop_url)
      ? (anchorMovie.poster_url || anchorMovie.backdrop_url || "").trim()
      : "";
  const anchorInList = anchorMovie ? watchlistIds.has(anchorMovie.id) : false;

  const activeOption = SIMILAR_MATCH_OPTIONS.find((opt) => opt.key === mode) || SIMILAR_MATCH_OPTIONS[0];

  return (
    <section id="section-similar" className="px-[var(--tv-safe-x)] pb-16 pt-6">
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-[-0.025em] text-white sm:text-3xl">
            Similar
          </h1>
          <p className="mt-1 text-sm text-[#B3B3B3]">
            Pick any movie to place it on the podium, then filter matching recommendations below.
          </p>
        </div>

        {/* Movie Picker Search */}
        <div className="relative w-full sm:max-w-sm">
          <div className="flex min-h-[46px] items-center gap-2 rounded-xl border border-white/15 bg-[#181818] px-3.5 focus-within:border-[#E50914]">
            <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 shrink-0 text-[#8C8C8C]" aria-hidden="true">
              <circle cx="9" cy="9" r="5.3" stroke="currentColor" strokeWidth="1.7" />
              <path d="m13.2 13.2 3.3 3.3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
            <input
              id="ht-similar-search-input"
              type="text"
              value={query}
              onFocus={() => setPickerOpen(true)}
              onBlur={() => window.setTimeout(() => setPickerOpen(false), 160)}
              onChange={(e) => {
                setQuery(e.target.value);
                setPickerOpen(true);
              }}
              placeholder="Pick a movie, actor, or director…"
              aria-label="Pick a movie to find similar titles"
              className="w-full bg-transparent text-sm text-white placeholder:text-[#8C8C8C] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear movie picker"
                onClick={() => setQuery("")}
                className="text-sm text-[#8C8C8C] hover:text-white"
              >
                ×
              </button>
            )}
          </div>

          {pickerOpen && suggestions.length > 0 && (
            <div
              id="ht-similar-picker-results"
              role="listbox"
              className="absolute left-0 right-0 top-[calc(100%+6px)] z-30 max-h-80 overflow-y-auto rounded-2xl border border-white/15 bg-[#181818] p-1.5 shadow-2xl"
            >
              {suggestions.map((item) => {
                const thumb = isSafeHttpsUrl(item.poster_url) ? item.poster_url!.trim() : "";
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={anchorMovie?.id === item.id}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      onSelectAnchor(item);
                      setQuery("");
                      setPickerOpen(false);
                    }}
                    className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-white/10"
                  >
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={item.title}
                        referrerPolicy="no-referrer"
                        className="h-12 w-8 shrink-0 rounded-md bg-[#232323] object-cover"
                      />
                    ) : (
                      <div className="flex h-12 w-8 shrink-0 items-center justify-center rounded-md bg-[#232323] text-[10px] text-[#8C8C8C]">
                        Film
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold text-white">{item.title}</div>
                      <div className="truncate text-xs text-[#8C8C8C]">
                        {item.year} · {(item.lang_code || "").toUpperCase()}
                        {item.genres?.length ? ` · ${item.genres.slice(0, 2).join(", ")}` : ""}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Featured Podium Stage */}
      {anchorMovie && (
        <div
          ref={podiumRef}
          id="ht-similar-podium"
          className="relative overflow-hidden rounded-[24px] border border-white/12 bg-[#141414] shadow-[0_24px_60px_rgba(0,0,0,0.65)]"
        >
          {anchorBackdrop && (
            <img
              src={anchorBackdrop}
              alt={anchorMovie.title}
              referrerPolicy="no-referrer"
              className="absolute inset-0 h-full w-full object-cover object-[center_25%] opacity-28"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-r from-[#0D0D0D]/95 via-[#141414]/88 to-[#141414]/75" />
          {/* Subtle podium base highlight */}
          <div
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-[3px] bg-gradient-to-r from-transparent via-[#F5C518]/80 to-transparent"
          />

          <div className="relative flex flex-col items-center gap-6 p-6 text-center sm:flex-row sm:items-end sm:p-8 sm:text-left">
            <div className="relative shrink-0">
              {anchorPoster ? (
                <img
                  src={anchorPoster}
                  alt={anchorMovie.title}
                  referrerPolicy="no-referrer"
                  className="h-44 w-[118px] rounded-xl border border-[#F5C518]/45 bg-[#232323] object-cover shadow-[0_16px_40px_rgba(0,0,0,0.85)] sm:h-52 sm:w-[140px]"
                />
              ) : (
                <div className="flex h-44 w-[118px] items-center justify-center rounded-xl border border-white/15 bg-[#232323] text-xs text-[#8C8C8C] sm:h-52 sm:w-[140px]">
                  No Poster
                </div>
              )}
              <span className="absolute -bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#F5C518] px-3 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em] text-[#141414] shadow-lg">
                Now Matching
              </span>
            </div>

            <div className="min-w-0 flex-1 space-y-2.5">
              <h2 className="text-2xl font-bold tracking-[-0.025em] text-white sm:text-4xl">
                {anchorMovie.title}
              </h2>
              <div className="flex flex-wrap items-center justify-center gap-2 text-xs font-medium text-[#B3B3B3] sm:justify-start">
                <span className="tabular-nums text-white">{anchorMovie.year}</span>
                {anchorMovie.score && (
                  <span className="rounded-md bg-[#46D369]/18 px-2 py-0.5 font-semibold text-[#46D369]">
                    ★ {anchorMovie.score}
                  </span>
                )}
                {anchorMovie.runtime ? (
                  <span className="tabular-nums">{anchorMovie.runtime} min</span>
                ) : null}
                <span className="uppercase">{anchorMovie.lang_code}</span>
                {anchorMovie.genres?.slice(0, 3).map((g) => (
                  <span key={g} className="rounded-full border border-white/12 bg-white/[0.06] px-2.5 py-0.5 text-white/90">
                    {g}
                  </span>
                ))}
              </div>
              {(anchorMovie.director || anchorMovie.cast) && (
                <p className="text-xs text-[#B3B3B3] sm:text-sm">
                  {anchorMovie.director && (
                    <span>
                      <strong className="font-medium text-[#8C8C8C]">Director: </strong>
                      {anchorMovie.director}
                    </span>
                  )}
                  {anchorMovie.director && anchorMovie.cast && <span className="mx-2 text-[#8C8C8C]">·</span>}
                  {anchorMovie.cast && (
                    <span>
                      <strong className="font-medium text-[#8C8C8C]">Cast: </strong>
                      {anchorMovie.cast}
                    </span>
                  )}
                </p>
              )}
              {anchorMovie.platforms?.length > 0 && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5 sm:justify-start">
                  {anchorMovie.platforms.slice(0, 3).map((p) => (
                    <span
                      key={p}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.08] px-2.5 py-1 text-xs font-medium text-white"
                    >
                      <OttLogo platform={p} size={14} />
                      <span>{p}</span>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2 sm:justify-start">
                <button
                  type="button"
                  onClick={() => onOpenMovie(anchorMovie)}
                  className="inline-flex min-h-[44px] items-center rounded-xl bg-[#E50914] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#F40612]"
                >
                  Open Details
                </button>
                <button
                  type="button"
                  onClick={() => onToggleWatchlist(anchorMovie)}
                  className={`inline-flex min-h-[44px] items-center rounded-xl px-4 text-sm font-semibold transition-colors ${
                    anchorInList
                      ? "bg-white text-[#141414]"
                      : "bg-white/10 text-white ring-1 ring-white/15 hover:bg-white/18"
                  }`}
                >
                  {anchorInList ? "In My List ✓" : "+ My List"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Match-Mode Pills Directly Below the Podium */}
      <div
        role="tablist"
        aria-label="Similarity filter options"
        className="mt-5 flex flex-wrap items-center gap-2"
      >
        {franchiseInfo && (
          <button
            type="button"
            id="ht-similar-franchise-btn"
            role="tab"
            aria-selected={effectiveMode === "franchise"}
            data-similar-mode="franchise"
            onClick={() => setMode("franchise")}
            className={`min-h-[44px] rounded-xl px-4 text-xs font-semibold transition-colors sm:text-sm ${
              effectiveMode === "franchise"
                ? "bg-[#F5C518] text-black shadow-md"
                : "border border-[#F5C518]/45 bg-[#F5C518]/12 text-[#FDE68A] hover:bg-[#F5C518]/22"
            }`}
          >
            Same Franchise ({franchiseInfo.movies.length})
          </button>
        )}
        {SIMILAR_MATCH_OPTIONS.map((opt) => {
          const active = effectiveMode === opt.key;
          return (
            <button
              key={opt.key}
              type="button"
              role="tab"
              aria-selected={active}
              data-similar-mode={opt.key}
              onClick={() => setMode(opt.key)}
              className={`min-h-[44px] rounded-xl px-4 text-xs font-semibold transition-colors sm:text-sm ${
                active
                  ? "bg-[#E50914] text-white shadow-md"
                  : "bg-[#181818] text-[#B3B3B3] ring-1 ring-white/12 hover:bg-[#232323] hover:text-white"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {/* Results Header */}
      <div className="mb-4 mt-7 flex items-baseline justify-between gap-2">
        <h3 className="text-lg font-semibold text-white">
          {activeOption.label}
          {anchorMovie ? ` to ${anchorMovie.title}` : ""}
        </h3>
        <span className="text-xs tabular-nums text-[#8C8C8C]">
          {matches.length} {matches.length === 1 ? "match" : "matches"}
        </span>
      </div>

      {/* Recommended Movies Grid */}
      {matches.length === 0 ? (
        <div
          id="ht-similar-empty"
          className="rounded-2xl border border-white/10 bg-[#181818] px-6 py-10 text-center"
        >
          <p className="text-sm font-semibold text-white">
            No {activeOption.label.toLowerCase()} titles found for “{anchorMovie?.title}” in the catalog.
          </p>
          <p className="mt-1 text-xs text-[#8C8C8C]">
            Try switching to All Similar or Same Genre for broader matches.
          </p>
        </div>
      ) : (
        <div
          id="ht-similar-grid"
          className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
        >
          {matches.map(({ movie, reason }) => {
            const poster = isSafeHttpsUrl(movie.poster_url || movie.backdrop_url)
              ? (movie.poster_url || movie.backdrop_url || "").trim()
              : "";
            const inList = watchlistIds.has(movie.id);
            const rated = ratings[String(movie.id)] || 0;
            return (
              <article
                key={movie.id}
                className="group flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#181818] transition-colors hover:border-white/25"
              >
                <button
                  type="button"
                  onClick={() => onOpenMovie(movie)}
                  className="relative aspect-[2/3] w-full overflow-hidden bg-[#232323] text-left"
                >
                  {poster ? (
                    <img
                      src={poster}
                      alt={movie.title}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center p-3 text-center text-xs text-[#8C8C8C]">
                      {movie.title}
                    </div>
                  )}
                  {reason && (
                    <span className="absolute left-2 right-2 top-2 truncate rounded-md bg-black/78 px-2 py-0.5 text-[10px] font-semibold text-[#F5C518] backdrop-blur-sm">
                      {reason}
                    </span>
                  )}
                  {rated > 0 && (
                    <span className="absolute bottom-2 right-2 rounded-md bg-[#F5C518] px-1.5 py-0.5 text-[10px] font-bold text-[#141414]">
                      ★ {rated}
                    </span>
                  )}
                </button>
                <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                  <div>
                    <h4 className="line-clamp-1 text-sm font-semibold text-white">{movie.title}</h4>
                    <p className="mt-0.5 text-[11px] tabular-nums text-[#8C8C8C]">
                      {movie.year}
                      {movie.score ? ` · ★ ${movie.score}` : ""}
                      {movie.lang_code ? ` · ${movie.lang_code.toUpperCase()}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSelectAnchor(movie)}
                      className="min-h-[34px] flex-1 rounded-lg bg-white/[0.08] px-2 text-[11px] font-medium text-white/90 transition-colors hover:bg-white/15"
                    >
                      Match this
                    </button>
                    <button
                      type="button"
                      aria-label={inList ? `Remove ${movie.title} from My List` : `Add ${movie.title} to My List`}
                      onClick={() => onToggleWatchlist(movie)}
                      className={`flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg text-sm font-bold transition-colors ${
                        inList
                          ? "bg-white text-[#141414]"
                          : "bg-white/[0.08] text-white hover:bg-[#E50914]"
                      }`}
                    >
                      {inList ? "✓" : "+"}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Floating circular mini-poster pop-up (chatbot-style) when scrolled past podium */}
      {anchorMovie && showFloatingAnchor && (
        <button
          type="button"
          id="ht-similar-floating-anchor"
          aria-label={`Back to ${anchorMovie.title} podium`}
          title={`${anchorMovie.title} · ${activeOption.label}`}
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          className="group fixed bottom-[calc(78px+env(safe-area-inset-bottom))] right-5 z-40 flex items-center gap-2 rounded-full transition-transform duration-200 hover:scale-105 active:scale-95 md:bottom-6 md:right-6"
        >
          <span className="pointer-events-none hidden rounded-full border border-white/15 bg-[#181818]/95 px-3 py-1.5 text-xs font-semibold text-white shadow-xl backdrop-blur-sm group-hover:inline-flex group-focus-visible:inline-flex">
            {anchorMovie.title} · {activeOption.label}
          </span>
          <span className="relative flex h-14 w-14 items-center justify-center overflow-hidden rounded-full border-2 border-[#F5C518] bg-[#181818] shadow-[0_12px_32px_rgba(0,0,0,0.75)] ring-2 ring-[#E50914]/45 md:h-16 md:w-16">
            {anchorPoster ? (
              <img
                src={anchorPoster}
                alt={anchorMovie.title}
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover object-top"
              />
            ) : (
              <span className="px-1 text-center text-[10px] font-bold leading-tight text-white">
                {anchorMovie.title.slice(0, 10)}
              </span>
            )}
          </span>
        </button>
      )}
    </section>
  );
}
