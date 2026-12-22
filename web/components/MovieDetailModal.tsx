"use client";

import React, { useEffect, useMemo, useRef } from "react";
import { OttLogo } from "@/components/OttLogo";
import {
  formatAccessType,
  getOttActionLabel,
  isSafeHttpsUrl,
  normalizeOttKey,
  resolveMovieOttActions,
  resolveTrailerUrl,
} from "@/lib/ottPlatforms";
import {
  assessIndianOttAvailability,
  INDIAN_OTT_UNAVAILABLE_MSG,
} from "@/lib/outlierDetector";
import { trapFocusInContainer } from "@/lib/spatialNav";
import { launchOttDeepLink } from "@/lib/tvBridge";
import type { Movie } from "@/lib/types";

interface MovieDetailModalProps {
  movie: Movie | null;
  allMovies: Movie[];
  preferredPlatform?: string;
  excludedIds?: Set<number>;
  userRating: number;
  isWatched: boolean;
  isWatchlisted: boolean;
  isDisliked: boolean;
  onClose: () => void;
  onRate: (movie: Movie, stars: number) => void;
  onToggleWatched: (movie: Movie) => void;
  onToggleWatchlist: (movie: Movie) => void;
  onToggleDislike: (movie: Movie) => void;
  onOpenMovie: (movie: Movie) => void;
  onOttLaunch?: (movie: Movie, platform: string) => void;
}

export function MovieDetailModal({
  movie,
  allMovies,
  preferredPlatform,
  excludedIds,
  userRating,
  isWatched,
  isWatchlisted,
  isDisliked,
  onClose,
  onRate,
  onToggleWatched,
  onToggleWatchlist,
  onToggleDislike,
  onOpenMovie,
  onOttLaunch,
}: MovieDetailModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const primaryCtaRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!movie) return;
    const cleanupTrap = trapFocusInContainer(dialogRef.current);
    const frame = window.requestAnimationFrame(() => {
      primaryCtaRef.current?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      cleanupTrap();
      window.removeEventListener("keydown", onKey);
    };
  }, [movie, onClose]);

  const alike = useMemo(() => {
    if (!movie || isDisliked || (userRating >= 1 && userRating <= 2)) return [];
    const targetGenres = new Set(movie.genres.map((g) => g.toLowerCase()));
    const targetMoods = new Set(movie.moods.map((m) => m.toLowerCase()));
    return allMovies
      .filter(
        (m) =>
          m.id !== movie.id &&
          m.is_released &&
          Number(m.year) >= 2000 &&
          !(excludedIds && excludedIds.has(m.id))
      )
      .map((m) => {
        let overlap = 0;
        m.genres.forEach((g) => {
          if (targetGenres.has(g.toLowerCase())) overlap += 2;
        });
        m.moods.forEach((md) => {
          if (targetMoods.has(md.toLowerCase())) overlap += 2.5;
        });
        if (m.lang_code === movie.lang_code) overlap += 1;
        return { m, score: overlap + (m.bayesian_quality || 0) };
      })
      .filter((x) => x.score >= 2.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map((x) => x.m);
  }, [movie, allMovies, excludedIds, isDisliked, userRating]);

  if (!movie) return null;

  const ott = assessIndianOttAvailability(movie, preferredPlatform);
  const allOttActions = ott.availableInIndia ? resolveMovieOttActions(movie) : [];
  const primaryAction = ott.availableInIndia
    ? allOttActions.find(
        (a) =>
          a.platform === ott.primaryPlatform ||
          (ott.primaryPlatform && normalizeOttKey(a.platform) === normalizeOttKey(ott.primaryPlatform))
      ) ||
      allOttActions[0] ||
      null
    : null;
  const secondaryActions = primaryAction
    ? allOttActions.filter((a) => a.platform !== primaryAction.platform)
    : [];
  const trailerUrl = resolveTrailerUrl(movie);
  const primaryAccessType = formatAccessType(primaryAction?.access);
  const buzzPct = Math.min(100, Math.round((Number(movie.social?.buzz_score) || 0) * 100));
  const confPct = Math.min(100, Math.round((Number(movie.classifier?.confidence) || 0) * 100));

  return (
    <div
      id="ht-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ht-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="ht-detail-backdrop fixed inset-0 z-50 flex items-end justify-center bg-[#0e0d0b]/92 p-0 sm:items-center sm:p-6"
    >
      <div
        ref={dialogRef}
        className="ht-detail-panel relative max-h-[90dvh] w-full max-w-3xl overflow-y-auto rounded-t-2xl border border-[#f0ebe1]/15 bg-[#1b1916] text-[#f0ebe1] sm:max-h-[92vh] sm:rounded-2xl"
      >
        {/* Mobile sheet handle */}
        <div className="ht-detail-handle flex justify-center pt-2 sm:hidden">
          <span className="h-1 w-10 rounded-full bg-[#f0ebe1]/25" aria-hidden="true" />
        </div>

        {/* Close button (Tier 4 dismiss at top-right) */}
        <button
          type="button"
          id="ht-modal-close"
          aria-label="Close details"
          onClick={onClose}
          className="absolute right-3 top-3 z-20 flex h-11 w-11 items-center justify-center rounded-full border border-[#f0ebe1]/20 bg-[#0e0d0b]/90 text-lg text-[#f0ebe1] hover:border-[#e66c49]"
        >
          ×
        </button>

        {/* Backdrop header */}
        <div className="ht-detail-art relative h-44 w-full overflow-hidden bg-[#141210] sm:h-60">
          {isSafeHttpsUrl(movie.backdrop_url || movie.poster_url) && (
            <img
              src={(movie.backdrop_url || movie.poster_url || "").trim()}
              alt=""
              className="h-full w-full object-cover opacity-55"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#1b1916] via-[#1b1916]/45 to-transparent" />
          <div className="absolute bottom-4 left-5 right-14">
            <h2 id="ht-modal-title" className="text-2xl font-bold tracking-tight sm:text-3xl">
              {movie.title}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#b5ada0]">
              <span>{movie.year}</span>
              {movie.score && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#63b58b]">{movie.score}</span>
                </>
              )}
              {movie.runtime && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{movie.runtime} min</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="uppercase">{movie.lang_code}</span>
              {movie.genres.length > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#f0ebe1]/85">{movie.genres.slice(0, 3).join(", ")}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="ht-detail-content p-5 pb-[calc(24px+env(safe-area-inset-bottom))] sm:p-6">
          {!ott.availableInIndia && (
            <div
              id="ht-modal-ott-unavailable"
              data-ott-unavailable="true"
              className="mb-3 rounded-xl border border-[#c9a461]/40 bg-[#141210] px-4 py-3 text-xs font-semibold text-[#f2d08a]"
            >
              {INDIAN_OTT_UNAVAILABLE_MSG}
            </div>
          )}

          {ott.availableInIndia && (
            <p
              className="mb-3 rounded-xl border border-[#f0ebe1]/10 bg-[#141210] px-4 py-2.5 text-xs leading-relaxed text-[#b5ada0]"
              data-offer-confidence={primaryAccessType ? "catalogued" : "unconfirmed"}
            >
              {primaryAccessType
                ? `Listed offer type: ${primaryAccessType}. Check your provider plan before watching.`
                : "Provider destination found. Offer type and plan entitlement are not confirmed."}
            </p>
          )}

          {/* Primary OTT & Watch Actions */}
          <div className="flex flex-wrap items-center gap-2.5">
            {primaryAction ? (
              <button
                ref={primaryCtaRef}
                type="button"
                data-ott-launch={primaryAction.platform}
                onClick={() => {
                  launchOttDeepLink(
                    primaryAction.platform,
                    primaryAction.package,
                    primaryAction.tv_url,
                    primaryAction.launch_url
                  );
                  if (primaryAction.is_direct) onOttLaunch?.(movie, primaryAction.platform);
                }}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-[#e66c49] px-5 text-sm font-semibold text-[#0e0d0b] hover:bg-[#f07e5d]"
              >
                <OttLogo platform={primaryAction.platform} size={18} />
                <span>{getOttActionLabel(primaryAction)}</span>
              </button>
            ) : (
              <button
                ref={primaryCtaRef}
                type="button"
                data-ott-launch="YouTube"
                onClick={() => launchOttDeepLink("YouTube", undefined, undefined, trailerUrl)}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-[#e66c49] px-5 text-sm font-semibold text-[#0e0d0b] hover:bg-[#f07e5d]"
              >
                <OttLogo platform="YouTube" size={18} />
                <span>Watch Trailer</span>
              </button>
            )}

            {secondaryActions.map((act) => (
              <button
                key={act.key + act.platform}
                type="button"
                data-ott-launch={act.platform}
                onClick={() => {
                  launchOttDeepLink(act.platform, act.package, act.tv_url, act.launch_url);
                  if (act.is_direct) onOttLaunch?.(movie, act.platform);
                }}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-[#f0ebe1]/20 bg-[#25221d] px-4 text-sm font-semibold text-[#f0ebe1] hover:border-[#e66c49]"
              >
                <OttLogo platform={act.platform} size={18} />
                <span>{getOttActionLabel(act)}</span>
              </button>
            ))}

            {primaryAction && (
              <button
                type="button"
                data-ott-launch="YouTube"
                onClick={() => launchOttDeepLink("YouTube", undefined, undefined, trailerUrl)}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-[#f0ebe1]/20 bg-[#25221d] px-4 text-sm font-medium text-[#f0ebe1] hover:border-[#f0ebe1]/50"
              >
                <OttLogo platform="YouTube" size={17} />
                <span>Trailer</span>
              </button>
            )}
          </div>

          {/* Secondary library actions: Watchlist, Watched, Dislike */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              id="ht-watchlist-btn"
              onClick={() => onToggleWatchlist(movie)}
              className={`min-h-[44px] rounded-xl border px-4 text-xs font-semibold transition-colors ${
                isWatchlisted
                  ? "border-[#c9a461] bg-[#c9a461]/15 text-[#f2d08a]"
                  : "border-[#f0ebe1]/15 bg-[#141210] text-[#f0ebe1] hover:border-[#c9a461]"
              }`}
            >
              {isWatchlisted ? "In Watchlist ✓" : "+ Watchlist"}
            </button>
            <button
              type="button"
              onClick={() => onToggleWatched(movie)}
              className={`min-h-[44px] rounded-xl border px-4 text-xs font-semibold transition-colors ${
                isWatched
                  ? "border-[#63b58b] bg-[#63b58b]/15 text-[#63b58b]"
                  : "border-[#f0ebe1]/15 bg-[#141210] text-[#b5ada0] hover:text-[#f0ebe1]"
              }`}
            >
              {isWatched ? "Watched ✓" : "Mark Watched"}
            </button>
            <button
              type="button"
              onClick={() => onToggleDislike(movie)}
              className={`min-h-[44px] rounded-xl border px-4 text-xs font-semibold transition-colors ${
                isDisliked
                  ? "border-[#e66c49] bg-[#e66c49]/15 text-[#f07e5d]"
                  : "border-[#f0ebe1]/15 bg-[#141210] text-[#8f877b] hover:text-[#f0ebe1]"
              }`}
            >
              Not for me
            </button>
          </div>

          {/* Single-row 5-star rating strip */}
          <div
            id="ht-rate-control"
            className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#f0ebe1]/10 bg-[#141210] px-4 py-3"
          >
            <div>
              <div className="text-xs font-semibold text-[#f0ebe1]">Rate this movie</div>
              <div className="text-xs text-[#8f877b]">
                Updates Taste Home &amp; Your Personal Recommendations immediately
              </div>
            </div>
            <div id="ht-rate-stars" className="flex flex-nowrap items-center gap-1.5">
              {[1, 2, 3, 4, 5].map((star) => {
                const filled = star <= userRating;
                return (
                  <button
                    key={star}
                    type="button"
                    data-value={star}
                    aria-label={`Rate ${star} stars`}
                    onClick={() => onRate(movie, star)}
                    className={`ht-rate-star flex h-11 w-11 items-center justify-center rounded-xl border text-lg transition-colors ${
                      filled
                        ? "border-[#c9a461] bg-[#c9a461]/20 text-[#f2d08a]"
                        : "border-[#f0ebe1]/15 bg-[#1b1916] text-[#8f877b] hover:text-[#f2d08a]"
                    }`}
                  >
                    ★
                  </button>
                );
              })}
            </div>
          </div>

          {/* Synopsis & credits */}
          <p className="mt-4 text-sm leading-relaxed text-[#f0ebe1]/90">
            {movie.overview || movie.why}
          </p>
          {(movie.director || movie.cast) && (
            <div className="mt-3 space-y-1 text-xs text-[#b5ada0]">
              {movie.director && (
                <div>
                  <span className="text-[#8f877b]">Director: </span>
                  {movie.director}
                </div>
              )}
              {movie.cast && (
                <div>
                  <span className="text-[#8f877b]">Cast: </span>
                  {movie.cast}
                </div>
              )}
            </div>
          )}

          {/* Classifier & buzz bars */}
          {(buzzPct > 0 || confPct > 0) && (
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              {confPct > 0 && (
                <div className="rounded-xl bg-[#141210] p-3">
                  <div className="mb-1 flex justify-between text-xs text-[#b5ada0]">
                    <span>Mood match confidence</span>
                    <span>{confPct}%</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#25221d]">
                    <div className="h-full bg-[#63b58b]" style={{ width: `${confPct}%` }} />
                  </div>
                </div>
              )}
              {buzzPct > 0 && (
                <div className="rounded-xl bg-[#141210] p-3">
                  <div className="mb-1 flex justify-between text-xs text-[#b5ada0]">
                    <span>Community buzz</span>
                    <span>{buzzPct}%</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#25221d]">
                    <div className="h-full bg-[#c9a461]" style={{ width: `${buzzPct}%` }} />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* More like this — suppressed when rated 1–2 stars */}
          {alike.length > 0 && (
            <div className="mt-6">
              <h3 className="mb-2.5 text-sm font-bold text-[#f0ebe1]">More like this</h3>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {alike.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onOpenMovie(item)}
                    className="flex min-h-[56px] flex-col justify-center rounded-xl border border-[#f0ebe1]/10 bg-[#141210] p-3 text-left hover:border-[#e66c49]"
                  >
                    <span className="line-clamp-1 text-xs font-semibold text-[#f0ebe1]">
                      {item.title}
                    </span>
                    <span className="mt-0.5 text-xs text-[#8f877b]">
                      {item.year} · {item.lang_code.toUpperCase()}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
