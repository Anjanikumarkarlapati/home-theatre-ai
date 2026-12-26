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
import { useSpringSheetDismiss } from "@/lib/useApplePhysics";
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
  const { sheetRef: dialogRef, dragHandlers } = useSpringSheetDismiss<HTMLDivElement>(onClose);
  const primaryCtaRef = useRef<HTMLButtonElement>(null);

  const movieId = movie?.id ?? null;

  useEffect(() => {
    if (movieId === null) return;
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
  }, [movieId, onClose]);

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
  const artSrc = isSafeHttpsUrl(movie.backdrop_url || movie.poster_url)
    ? (movie.backdrop_url || movie.poster_url || "").trim()
    : "";

  return (
    <div
      id="ht-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ht-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="ht-detail-backdrop fixed inset-0 z-50 flex items-end justify-center bg-black/88 p-0 sm:items-center sm:p-6"
    >
      <div
        ref={dialogRef}
        className="ht-detail-panel ht-modal-in ht-glass-elevated relative max-h-[92dvh] w-full max-w-4xl overflow-y-auto rounded-t-[24px] border text-white shadow-[0_32px_90px_rgba(0,0,0,0.85)] sm:rounded-[24px]"
      >
        {/* Mobile bottom-sheet grab handle (1:1 finger drag-to-dismiss + spring settle) */}
        <div
          {...dragHandlers}
          className="ht-detail-handle flex touch-none justify-center pb-1.5 pt-3 sm:hidden"
        >
          <span className="h-1.5 w-11 rounded-full bg-white/30" aria-hidden="true" />
        </div>

        {/* Close button */}
        <button
          type="button"
          id="ht-modal-close"
          aria-label="Close details"
          onClick={onClose}
          className="absolute right-4 top-4 z-20 flex h-11 w-11 items-center justify-center rounded-full bg-black/75 text-xl text-white ring-1 ring-white/20 transition-colors hover:bg-[#E50914]"
        >
          ×
        </button>

        {/* Artwork header (also draggable on phone) */}
        <div
          {...dragHandlers}
          className="ht-detail-art relative h-52 w-full overflow-hidden bg-[#000000] sm:h-72"
        >
          {artSrc && (
            <img
              src={artSrc}
              alt={movie.title}
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover object-[center_28%] opacity-78"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#181818] via-[#181818]/45 to-transparent" />
          <div className="absolute bottom-5 left-6 right-16">
            <h2
              id="ht-modal-title"
              className="text-2xl font-bold tracking-[-0.025em] text-white sm:text-4xl"
              style={{ textWrap: "balance" }}
            >
              {movie.title}
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-medium tabular-nums text-[#B3B3B3]">
              <span>{movie.year}</span>
              {movie.score && (
                <>
                  <span aria-hidden="true" className="text-[#8C8C8C]">·</span>
                  <span className="font-semibold text-[#46D369]">{movie.score}</span>
                </>
              )}
              {movie.runtime && (
                <>
                  <span aria-hidden="true" className="text-[#8C8C8C]">·</span>
                  <span>{movie.runtime} min</span>
                </>
              )}
              <span aria-hidden="true" className="text-[#8C8C8C]">·</span>
              <span className="uppercase">{movie.lang_code}</span>
              {movie.genres.length > 0 && (
                <>
                  <span aria-hidden="true" className="text-[#8C8C8C]">·</span>
                  <span className="text-white/90">{movie.genres.slice(0, 3).join(", ")}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="ht-detail-content p-6 pb-[calc(28px+env(safe-area-inset-bottom))] sm:p-7">
          {!ott.availableInIndia && (
            <div
              id="ht-modal-ott-unavailable"
              data-ott-unavailable="true"
              className="mb-4 rounded-xl border border-[#F5C518]/35 bg-[#141414] px-4 py-3 text-xs font-semibold text-[#F5C518]"
            >
              {INDIAN_OTT_UNAVAILABLE_MSG}
            </div>
          )}

          {ott.availableInIndia && (
            <p
              className="mb-4 text-xs leading-relaxed text-[#B3B3B3]"
              data-offer-confidence={primaryAccessType ? "catalogued" : "unconfirmed"}
            >
              {primaryAccessType
                ? `Listed offer type: ${primaryAccessType}. Check your provider plan before watching.`
                : "Provider destination found. Offer type and plan entitlement are not confirmed."}
            </p>
          )}

          {/* Primary Play / OTT actions */}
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
                className="inline-flex min-h-[48px] items-center gap-2.5 rounded-xl bg-[#E50914] px-6 text-[15px] font-semibold text-white transition-colors hover:bg-[#F40612]"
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
                className="inline-flex min-h-[48px] items-center gap-2.5 rounded-xl bg-[#E50914] px-6 text-[15px] font-semibold text-white transition-colors hover:bg-[#F40612]"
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
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-[#232323] px-5 text-sm font-semibold text-white ring-1 ring-white/12 transition-colors hover:bg-[#2d2d2d]"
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
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-[#232323] px-5 text-sm font-medium text-white ring-1 ring-white/12 transition-colors hover:bg-[#2d2d2d]"
              >
                <OttLogo platform="YouTube" size={17} />
                <span>Trailer</span>
              </button>
            )}
          </div>

          {/* Secondary library actions */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              id="ht-watchlist-btn"
              onClick={() => onToggleWatchlist(movie)}
              className={`min-h-[44px] rounded-xl px-4 text-xs font-semibold transition-colors ${
                isWatchlisted
                  ? "bg-white text-[#141414]"
                  : "bg-[#141414] text-white ring-1 ring-white/15 hover:bg-[#232323]"
              }`}
            >
              {isWatchlisted ? "In My List ✓" : "+ My List"}
            </button>
            <button
              type="button"
              onClick={() => onToggleWatched(movie)}
              className={`min-h-[44px] rounded-xl px-4 text-xs font-semibold transition-colors ${
                isWatched
                  ? "bg-[#46D369]/18 text-[#46D369] ring-1 ring-[#46D369]/50"
                  : "bg-[#141414] text-[#B3B3B3] ring-1 ring-white/12 hover:bg-[#232323] hover:text-white"
              }`}
            >
              {isWatched ? "Watched ✓" : "Mark Watched"}
            </button>
            <button
              type="button"
              onClick={() => onToggleDislike(movie)}
              className={`min-h-[44px] rounded-xl px-4 text-xs font-semibold transition-colors ${
                isDisliked
                  ? "bg-[#E50914]/18 text-[#F40612] ring-1 ring-[#E50914]/60"
                  : "bg-[#141414] text-[#8C8C8C] ring-1 ring-white/12 hover:bg-[#232323] hover:text-white"
              }`}
            >
              Not for me
            </button>
          </div>

          {/* Single-row 5-star rating strip */}
          <div
            id="ht-rate-control"
            className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#141414] px-4 py-3.5 ring-1 ring-white/[0.08]"
          >
            <div>
              <div className="text-sm font-semibold text-white">Rate this title</div>
              <div className="text-xs text-[#8C8C8C]">
                Updates Taste Home &amp; Personal Recommendations right away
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
                    aria-label={star === userRating ? `Clear ${star}-star rating` : `Rate ${star} stars`}
                    aria-pressed={filled}
                    onClick={() => onRate(movie, star === userRating ? 0 : star)}
                    className={`ht-rate-star flex h-11 w-11 items-center justify-center rounded-xl text-lg transition-colors ${
                      filled
                        ? "bg-[#F5C518]/20 text-[#F5C518] ring-1 ring-[#F5C518]/60"
                        : "bg-[#232323] text-[#8C8C8C] hover:text-[#F5C518]"
                    }`}
                  >
                    ★
                  </button>
                );
              })}
              {userRating > 0 && (
                <button
                  id="ht-rate-clear-btn"
                  type="button"
                  aria-label="Clear rating"
                  onClick={() => onRate(movie, 0)}
                  className="ml-1 inline-flex min-h-[44px] items-center rounded-xl bg-[#232323] px-3 text-xs font-medium text-[#B3B3B3] ring-1 ring-white/10 transition-colors hover:bg-[#2E2E2E] hover:text-white"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {/* Synopsis & credits */}
          <p className="mt-6 max-w-[66ch] text-[15px] leading-relaxed text-white/90 sm:text-base">
            {movie.overview || movie.why}
          </p>
          {(movie.director || movie.cast) && (
            <div className="mt-4 space-y-1.5 text-sm text-[#B3B3B3]">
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
            </div>
          )}

          {/* Classifier & buzz bars */}
          {(buzzPct > 0 || confPct > 0) && (
            <div className="mt-6 grid gap-3 sm:grid-cols-2">
              {confPct > 0 && (
                <div className="rounded-xl bg-[#141414] p-3.5 ring-1 ring-white/[0.06]">
                  <div className="mb-1.5 flex justify-between text-xs text-[#B3B3B3]">
                    <span>Mood match confidence</span>
                    <span className="tabular-nums font-semibold text-white">{confPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#232323]">
                    <div className="h-full bg-[#46D369]" style={{ width: `${confPct}%` }} />
                  </div>
                </div>
              )}
              {buzzPct > 0 && (
                <div className="rounded-xl bg-[#141414] p-3.5 ring-1 ring-white/[0.06]">
                  <div className="mb-1.5 flex justify-between text-xs text-[#B3B3B3]">
                    <span>Community buzz</span>
                    <span className="tabular-nums font-semibold text-white">{buzzPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#232323]">
                    <div className="h-full bg-[#E50914]" style={{ width: `${buzzPct}%` }} />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* More like this with mini poster thumbnails */}
          {alike.length > 0 && (
            <div className="mt-8">
              <h3 className="mb-3 text-base font-semibold text-white">More like this</h3>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {alike.map((item) => {
                  const thumb = isSafeHttpsUrl(item.poster_url) ? item.poster_url.trim() : "";
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onOpenMovie(item)}
                      className="flex items-center gap-3 rounded-xl bg-[#141414] p-2.5 text-left ring-1 ring-white/[0.08] transition-colors hover:bg-[#232323]"
                    >
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={item.title}
                          referrerPolicy="no-referrer"
                          className="h-14 w-10 shrink-0 rounded-md object-cover bg-[#232323]"
                        />
                      ) : (
                        <div className="flex h-14 w-10 shrink-0 items-center justify-center rounded-md bg-[#232323] text-xs text-[#8C8C8C]">
                          Film
                        </div>
                      )}
                      <div className="min-w-0">
                        <span className="line-clamp-1 text-sm font-semibold text-white">
                          {item.title}
                        </span>
                        <span className="mt-0.5 block text-xs tabular-nums text-[#8C8C8C]">
                          {item.year} · {item.lang_code.toUpperCase()}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
