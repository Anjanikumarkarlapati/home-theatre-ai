"use client";

import React, { useEffect, useRef, useState } from "react";
import { OttLogo } from "@/components/OttLogo";
import { formatAccessType, isSafeHttpsUrl } from "@/lib/ottPlatforms";
import type { SharedMovieRecommendation } from "@/lib/movieShareLink";
import {
  isTvBackKeyEvent,
  moveSpatialFocus,
  trapFocusInContainer,
} from "@/lib/spatialNav";
import { normalizeTvKey } from "@/lib/tvBridge";
import type { Movie } from "@/lib/types";

interface RecommendedMoviePromptProps {
  recommendation: SharedMovieRecommendation | null;
  movie: Movie | null;
  isExternal: boolean;
  isWatchlisted: boolean;
  isTv?: boolean;
  onAddToWatchlist: (movie: Movie, isExternal: boolean) => void;
  onViewDetails: (movie: Movie, isExternal: boolean) => void;
  onDismiss: () => void;
}

export function RecommendedMoviePrompt({
  recommendation,
  movie,
  isExternal,
  isWatchlisted,
  isTv = false,
  onAddToWatchlist,
  onViewDetails,
  onDismiss,
}: RecommendedMoviePromptProps) {
  const [addedPulse, setAddedPulse] = useState(false);
  const [backdropFailed, setBackdropFailed] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const dismissRef = useRef(onDismiss);

  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    setAddedPulse(false);
    setBackdropFailed(false);
    setPosterFailed(false);
  }, [movie?.id, recommendation?.from]);

  useEffect(() => {
    if (!recommendation) return;
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const cleanupTrap = trapFocusInContainer(panelRef.current);
    const frame = window.requestAnimationFrame(() => {
      const first =
        panelRef.current?.querySelector<HTMLElement>("#ht-rec-add-watchlist-btn") ||
        panelRef.current?.querySelector<HTMLElement>("#ht-rec-view-details-btn");
      first?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || isTvBackKeyEvent(e)) {
        e.preventDefault();
        dismissRef.current();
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
          container: panelRef.current || undefined,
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
  }, [recommendation, isTv]);

  if (!recommendation || !movie) return null;

  const sender = recommendation.from || "A friend";
  const kindLabel = movie.media_type === "tv" ? "Series" : "Movie";
  const kindLower = movie.media_type === "tv" ? "series" : "movie";
  const backdropSrc = isSafeHttpsUrl(movie.backdrop_url || movie.poster_url)
    ? (movie.backdrop_url || movie.poster_url || "").trim()
    : "";
  const posterSrc = isSafeHttpsUrl(movie.poster_url || movie.backdrop_url)
    ? (movie.poster_url || movie.backdrop_url || "").trim()
    : "";
  const accessLabel = formatAccessType(movie.ott_access);

  return (
    <div
      id="ht-rec-prompt-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ht-rec-prompt-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onDismiss();
      }}
      className="fixed inset-0 z-[55] flex items-end justify-center bg-black/88 p-0 sm:items-center sm:p-6"
    >
      <div
        ref={panelRef}
        className="ht-modal-in relative max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-[24px] border border-white/15 bg-[#181818] text-white shadow-[0_32px_90px_rgba(0,0,0,0.88)] sm:rounded-[24px]"
      >
        <button
          type="button"
          id="ht-rec-close-btn"
          aria-label="Close recommendation"
          onClick={onDismiss}
          className="absolute right-4 top-4 z-20 flex h-11 w-11 items-center justify-center rounded-full bg-black/75 text-xl text-white ring-1 ring-white/20 transition-colors hover:bg-[#E6B84C] hover:text-[#09090B]"
        >
          ×
        </button>

        {/* Banner header with CineQ attribution */}
        <div className="relative h-44 w-full overflow-hidden bg-[#0D0D0D] sm:h-56">
          {backdropSrc && !backdropFailed && (
            <img
              src={backdropSrc}
              alt={movie.title}
              width={672}
              height={224}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setBackdropFailed(true)}
              className="h-full w-full object-cover object-[center_25%] opacity-65"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#181818] via-[#181818]/55 to-black/40" />
          <div className="absolute left-5 right-16 top-4 flex items-center gap-2">
            <span className="ht-brand-wordmark rounded-lg bg-black/65 px-2.5 py-1 text-[17px] text-white ring-1 ring-white/15">
              Cine<span className="text-[#E6B84C]">Q</span>
            </span>
            <span className="rounded-full bg-[#E6B84C]/90 px-3 py-1 text-xs font-semibold text-white">
              Shared {kindLabel}
            </span>
          </div>
          <div className="absolute bottom-4 left-5 right-5 flex items-end gap-4">
            {posterSrc && !posterFailed && (
              <img
                src={posterSrc}
                alt={movie.title}
                width={76}
                height={112}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setPosterFailed(true)}
                className="h-24 w-16 shrink-0 rounded-lg border border-white/20 bg-[#232323] object-cover shadow-xl sm:h-28 sm:w-[76px]"
              />
            )}
            <div className="min-w-0 pb-0.5">
              <p
                id="ht-rec-prompt-sender"
                className="text-xs font-semibold text-[#F5C518] sm:text-[13px]"
              >
                The {sender} user sent you a {movie.title} {kindLower} to suit your taste
              </p>
              <h2
                id="ht-rec-prompt-title"
                className="mt-1 line-clamp-2 text-2xl font-bold tracking-[-0.02em] text-white sm:text-3xl"
              >
                {movie.title}
              </h2>
            </div>
          </div>
        </div>

        {/* Full metadata & meta labels */}
        <div className="space-y-4 p-5 pb-[calc(24px+env(safe-area-inset-bottom))] sm:p-6">
          <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
            <span className="rounded-md bg-white/10 px-2 py-1 uppercase tracking-wide text-white/90">
              {kindLabel}
            </span>
            {movie.year && (
              <span className="rounded-md bg-white/10 px-2 py-1 tabular-nums text-white/90">
                {movie.year}
              </span>
            )}
            {movie.score && (
              <span className="rounded-md bg-[#46D369]/18 px-2 py-1 tabular-nums font-semibold text-[#46D369]">
                ★ {movie.score}
              </span>
            )}
            {movie.runtime ? (
              <span className="rounded-md bg-white/10 px-2 py-1 tabular-nums text-white/90">
                {movie.runtime} min
              </span>
            ) : null}
            <span className="rounded-md bg-white/10 px-2 py-1 uppercase text-white/90">
              {movie.language || movie.lang_code}
            </span>
            {(movie.is_dub || movie.is_dubbed) && (
              <span className="rounded-md bg-[#F5C518]/18 px-2 py-1 text-[#F5C518]">
                {movie.dub_lang ? `${movie.dub_lang.toUpperCase()} Dub` : "Dubbed"}
              </span>
            )}
            {movie.is_family_safe && (
              <span className="rounded-md bg-[#46D369]/15 px-2 py-1 text-[#46D369]">
                Family Safe
              </span>
            )}
            {accessLabel && (
              <span className="rounded-md bg-white/10 px-2 py-1 text-[#B3B3B3]">
                {accessLabel}
              </span>
            )}
            {isExternal && (
              <span className="rounded-md bg-white/10 px-2 py-1 text-[#B3B3B3]">
                TMDB Title
              </span>
            )}
          </div>

          {/* Genres & moods */}
          {(movie.genres.length > 0 || movie.moods.length > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {movie.genres.map((g) => (
                <span
                  key={`g-${g}`}
                  className="rounded-full border border-white/12 bg-[#141414] px-2.5 py-1 text-xs font-medium text-white/90"
                >
                  {g}
                </span>
              ))}
              {movie.moods.map((md) => (
                <span
                  key={`m-${md}`}
                  className="rounded-full border border-[#E6B84C]/35 bg-[#E6B84C]/12 px-2.5 py-1 text-xs font-medium text-[#FFD0D3]"
                >
                  {md}
                </span>
              ))}
            </div>
          )}

          {/* OTT streaming platforms */}
          {movie.platforms.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#B3B3B3]">
              <span className="text-[#8C8C8C]">Streaming on:</span>
              {movie.platforms.map((platform) => (
                <span
                  key={platform}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#232323] px-2.5 py-1 font-medium text-white ring-1 ring-white/10"
                >
                  <OttLogo platform={platform} size={14} />
                  <span>{platform}</span>
                </span>
              ))}
            </div>
          )}

          {/* Synopsis & credits */}
          {movie.overview && (
            <p className="text-sm leading-relaxed text-white/90">{movie.overview}</p>
          )}
          {(movie.director || movie.cast || movie.fan_consensus) && (
            <div className="space-y-1 text-xs text-[#B3B3B3]">
              {movie.director && (
                <div>
                  <span className="text-[#8C8C8C]">Director: </span>
                  {movie.director}
                </div>
              )}
              {movie.cast && (
                <div>
                  <span className="text-[#8C8C8C]">Cast: </span>
                  {movie.cast}
                </div>
              )}
              {movie.fan_consensus && (
                <div>
                  <span className="text-[#8C8C8C]">Buzz: </span>
                  {movie.fan_consensus}
                </div>
              )}
            </div>
          )}

          {/* Watchlist micro-interaction prompt */}
          <div
            id="ht-rec-watchlist-microcard"
            className={`rounded-2xl border p-4 transition-all duration-300 ${
              addedPulse || isWatchlisted
                ? "scale-[1.01] border-[#46D369]/50 bg-[#46D369]/12 shadow-[0_0_24px_rgba(70,211,105,0.2)]"
                : "border-[#F5C518]/25 bg-[#141414]"
            }`}
          >
            <p className="text-sm font-semibold text-white">
              {addedPulse
                ? `Added "${movie.title}" to your Watchlist ✓ · Recommended by the ${sender} user`
                : isWatchlisted
                  ? `"${movie.title}" is already in your Watchlist · Recommended by the ${sender} user.`
                  : `Shall we add the movie to the watchlist? It was recommended by the ${sender} user.`}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2.5">
              {addedPulse || isWatchlisted ? (
                <button
                  type="button"
                  id="ht-rec-view-details-btn"
                  onClick={() => onViewDetails(movie, isExternal)}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#46D369] px-5 text-sm font-semibold text-black transition-transform duration-150 hover:scale-[1.02] active:scale-[0.98]"
                >
                  Open Details
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    id="ht-rec-add-watchlist-btn"
                    onClick={() => {
                      setAddedPulse(true);
                      onAddToWatchlist(movie, isExternal);
                    }}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#E6B84C] px-5 text-sm font-semibold text-[#09090B] transition-transform duration-150 hover:scale-[1.02] hover:bg-[#F2CA63] active:scale-[0.97]"
                  >
                    + Yes, add to Watchlist
                  </button>
                  <button
                    type="button"
                    id="ht-rec-view-details-btn"
                    onClick={() => onViewDetails(movie, isExternal)}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#232323] px-4 text-sm font-medium text-white ring-1 ring-white/15 transition-colors hover:bg-[#2d2d2d]"
                  >
                    View Details
                  </button>
                </>
              )}
              <button
                type="button"
                id="ht-rec-dismiss-btn"
                onClick={onDismiss}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl px-4 text-sm font-medium text-[#B3B3B3] transition-colors hover:bg-white/10 hover:text-white"
              >
                Not now
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
