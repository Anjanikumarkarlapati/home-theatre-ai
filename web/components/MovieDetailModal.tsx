"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { OttLogo } from "@/components/OttLogo";
import {
  formatAccessType,
  getOttActionLabel,
  isSafeHttpsUrl,
  pickPrimaryOttAction,
  resolveExternalFallbackAction,
  resolveMovieOttActions,
  resolveTrailerUrl,
} from "@/lib/ottPlatforms";
import { resolveMovieFranchise } from "@/lib/franchiseGraph";
import {
  rankSimilarMovies,
  SIMILAR_MATCH_OPTIONS,
  type SimilarMatchMode,
} from "@/lib/similarMovies";
import {
  assessIndianOttAvailability,
  INDIAN_OTT_UNAVAILABLE_MSG,
} from "@/lib/outlierDetector";
import {
  isTvBackKeyEvent,
  moveSpatialFocus,
  trapFocusInContainer,
} from "@/lib/spatialNav";
import { launchOttDeepLink, normalizeTvKey } from "@/lib/tvBridge";
import { useSpringSheetDismiss } from "@/lib/useApplePhysics";
import type { Movie } from "@/lib/types";

interface MovieDetailModalProps {
  movie: Movie | null;
  allMovies: Movie[];
  preferredPlatform?: string;
  isTv?: boolean;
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
  onShareMovie?: (movie: Movie, customUsername?: string) => void;
  defaultShareUsername?: string;
}

export function MovieDetailModal({
  movie,
  allMovies,
  preferredPlatform,
  isTv = false,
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
  onShareMovie,
  defaultShareUsername,
}: MovieDetailModalProps) {
  const { sheetRef: dialogRef, dragHandlers } = useSpringSheetDismiss<HTMLDivElement>(onClose);
  const primaryCtaRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareUsername, setShareUsername] = useState("");
  const [noOttToggle, setNoOttToggle] = useState(false);
  const [similarTab, setSimilarTab] = useState<SimilarMatchMode>("all");
  const [artFailed, setArtFailed] = useState(false);
  const [popStar, setPopStar] = useState<number | null>(null);
  const [watchlistPop, setWatchlistPop] = useState(false);

  const movieId = movie?.id ?? null;

  useEffect(() => {
    setShareOpen(false);
    setNoOttToggle(false);
    setSimilarTab("all");
    setArtFailed(false);
    if (typeof window === "undefined") return;
    try {
      const saved = window.localStorage.getItem("ht_share_username")?.trim() || "";
      setShareUsername(saved || defaultShareUsername?.trim() || "");
    } catch {
      setShareUsername(defaultShareUsername?.trim() || "");
    }
  }, [movieId, defaultShareUsername]);

  useEffect(() => {
    if (movieId === null) return;
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const cleanupTrap = trapFocusInContainer(dialogRef.current);
    const frame = window.requestAnimationFrame(() => {
      primaryCtaRef.current?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (isTvBackKeyEvent(e)) {
        e.preventDefault();
        onClose();
        return;
      }
      const target = e.target as HTMLElement | null;
      const inTextInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;
      if (inTextInput) return;

      const action = normalizeTvKey(e.key, e.keyCode);
      if (
        action.type === "up" ||
        action.type === "down" ||
        action.type === "left" ||
        action.type === "right"
      ) {
        if (isTv || document.documentElement.dataset.inputMode === "dpad") {
          const moved = moveSpatialFocus(action.type, {
            container: dialogRef.current || undefined,
            strictAxis: false,
          });
          if (moved) {
            e.preventDefault();
          }
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      cleanupTrap();
      window.removeEventListener("keydown", onKey);
      restoreFocusRef.current?.focus();
    };
  }, [movieId, isTv, onClose]);

  const franchiseInfo = useMemo(() => {
    if (!movie) return null;
    return resolveMovieFranchise(movie, allMovies);
  }, [movie, allMovies]);

  const alikeMatches = useMemo(() => {
    if (!movie || isDisliked || (userRating >= 1 && userRating <= 2)) return [];
    const safeMode = similarTab === "franchise" && !franchiseInfo ? "all" : similarTab;
    return rankSimilarMovies(movie, allMovies, safeMode, excludedIds, 9, {
      languageScope: "same",
      includeWatchedInFranchise: true,
    });
  }, [movie, allMovies, excludedIds, isDisliked, userRating, similarTab, franchiseInfo]);

  if (!movie) return null;

  const ott = assessIndianOttAvailability(movie, preferredPlatform);
  const allOttActions = ott.availableInIndia ? resolveMovieOttActions(movie) : [];
  const primaryAction = ott.availableInIndia
    ? pickPrimaryOttAction(movie, ott.primaryPlatform || preferredPlatform)
    : null;
  const secondaryActions = primaryAction
    ? allOttActions.filter((a) => a.platform !== primaryAction.platform)
    : [];
  const externalFallback = resolveExternalFallbackAction({
    movie,
    availableInIndia: ott.availableInIndia,
    isTv,
    userLacksOttAccess: noOttToggle,
  });
  const canOfferNoOttToggle =
    !isTv &&
    ott.availableInIndia &&
    (() => {
      const orig = String(movie.original_language || movie.lang_code || "").trim().toLowerCase();
      return orig === "en" || orig === "hi";
    })();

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
          {artSrc && !artFailed && (
            <img
              src={artSrc}
              alt={movie.title}
              width={960}
              height={540}
              loading="eager"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setArtFailed(true)}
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

            {franchiseInfo && (
              <button
                type="button"
                id="ht-same-franchise-btn"
                onClick={() => {
                  setSimilarTab("franchise");
                  document.getElementById("ht-modal-similar-section")?.scrollIntoView({
                    behavior: "smooth",
                    block: "nearest",
                  });
                }}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-[#F5C518]/50 bg-[#F5C518]/12 px-4 text-sm font-semibold text-[#FDE68A] transition-colors hover:bg-[#F5C518]/22"
              >
                <span>Same Franchise ({franchiseInfo.movies.length})</span>
              </button>
            )}
          </div>

          {(externalFallback || canOfferNoOttToggle) && (
            <div className="mt-3 flex flex-wrap items-center gap-2.5">
              {canOfferNoOttToggle && !externalFallback && (
                <button
                  type="button"
                  id="ht-no-ott-toggle-btn"
                  onClick={() => setNoOttToggle(true)}
                  className="min-h-[44px] rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs font-medium text-[#D4D4D4] hover:border-white/30 hover:text-white"
                >
                  Don&apos;t have this OTT? Show alternate link
                </button>
              )}
              {externalFallback && (
                <a
                  id="ht-external-fallback-link"
                  href={externalFallback.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#60A5FA]/45 bg-[#60A5FA]/12 px-4 text-xs font-semibold text-[#BFDBFE] transition-colors hover:bg-[#60A5FA]/20"
                >
                  <span>{externalFallback.label}</span>
                  <span aria-hidden="true">↗</span>
                </a>
              )}
            </div>
          )}

          {/* Secondary library actions */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              id="ht-watchlist-btn"
              onClick={() => {
                setWatchlistPop(true);
                window.setTimeout(() => setWatchlistPop(false), 260);
                onToggleWatchlist(movie);
              }}
              className={`min-h-[44px] rounded-xl px-4 text-xs font-semibold transition-colors ${
                watchlistPop ? "ht-pop-active " : ""
              }${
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
                  ? "bg-[#E50914]/18 text-[#FF6B6B] ring-1 ring-[#E50914]/60"
                  : "bg-[#141414] text-[#9CA3AF] ring-1 ring-white/12 hover:bg-[#232323] hover:text-white"
              }`}
            >
              Not for me
            </button>
            {onShareMovie && (
              <button
                type="button"
                id="ht-share-movie-btn"
                aria-expanded={shareOpen}
                onClick={() => setShareOpen((prev) => !prev)}
                className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-4 text-xs font-semibold transition-colors ${
                  shareOpen
                    ? "bg-[#E50914] text-white"
                    : "bg-[#141414] text-white ring-1 ring-white/15 hover:bg-[#232323]"
                }`}
              >
                <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
                  <path
                    d="M15 6.5a2 2 0 1 0-1.999-2A2 2 0 0 0 15 6.5ZM5 12a2 2 0 1 0-1.999-2A2 2 0 0 0 5 12Zm10 5.5a2 2 0 1 0-1.999-2A2 2 0 0 0 15 17.5ZM6.7 11l6.6 3.5m0-9L6.7 9"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>Share</span>
              </button>
            )}
          </div>

          {onShareMovie && shareOpen && (
            <form
              id="ht-share-username-panel"
              onSubmit={(e) => {
                e.preventDefault();
                const clean = shareUsername.trim().slice(0, 60);
                try {
                  if (typeof window !== "undefined") {
                    if (clean) window.localStorage.setItem("ht_share_username", clean);
                    else window.localStorage.removeItem("ht_share_username");
                  }
                } catch {
                  // Ignore storage errors
                }
                onShareMovie(movie, clean || undefined);
                setShareOpen(false);
              }}
              className="mt-3 rounded-2xl border border-white/12 bg-[#141414] p-4"
            >
              <label
                htmlFor="ht-share-username-input"
                className="block text-xs font-semibold text-white"
              >
                Share as (editable username)
              </label>
              <p className="mt-1 text-xs text-[#B3B3B3]">
                Preview:{" "}
                <span className="text-white">
                  {shareUsername.trim() || defaultShareUsername?.trim() || "A friend"} shared{" "}
                  {movie.media_type === "tv" ? "series" : "movie"} &ldquo;{movie.title}&rdquo; for your taste.
                </span>
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <input
                  id="ht-share-username-input"
                  type="text"
                  value={shareUsername}
                  maxLength={60}
                  onChange={(e) => setShareUsername(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setShareOpen(false);
                    }
                  }}
                  placeholder={defaultShareUsername?.trim() || "Your name"}
                  className="min-h-[44px] min-w-[180px] flex-1 rounded-xl border border-white/15 bg-[#0D0D0D] px-3.5 text-sm text-white placeholder:text-[#9CA3AF] focus:border-[#E50914] focus:outline-none focus:ring-2 focus:ring-[#E50914]/40"
                />
                <button
                  type="submit"
                  id="ht-share-confirm-btn"
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#E50914] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#F40612]"
                >
                  Share Link
                </button>
                <button
                  type="button"
                  onClick={() => setShareOpen(false)}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl px-3 text-xs font-medium text-[#B3B3B3] hover:bg-white/10 hover:text-white"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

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
                    onClick={() => {
                      setPopStar(star);
                      window.setTimeout(() => setPopStar(null), 260);
                      onRate(movie, star === userRating ? 0 : star);
                    }}
                    className={`ht-rate-star flex h-11 w-11 items-center justify-center rounded-xl text-lg transition-colors ${
                      popStar === star ? "ht-pop-active " : ""
                    }${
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

          {/* 6-Dimension Similar & Automatic Franchise shelf */}
          {!isDisliked && !(userRating >= 1 && userRating <= 2) && (
            <div id="ht-modal-similar-section" className="mt-8">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-semibold text-white">
                  {similarTab === "franchise" && franchiseInfo
                    ? franchiseInfo.franchiseLabel
                    : "More like this"}
                </h3>
                <div className="ht-rail-scroll flex items-center gap-1.5 overflow-x-auto pb-1">
                  {franchiseInfo && (
                    <button
                      type="button"
                      onClick={() => setSimilarTab("franchise")}
                      className={`min-h-[44px] shrink-0 rounded-full px-3.5 text-xs font-semibold transition-colors sm:pointer-fine:min-h-[36px] ${
                        similarTab === "franchise"
                          ? "bg-[#F5C518] text-black"
                          : "bg-[#F5C518]/15 text-[#FDE68A] ring-1 ring-[#F5C518]/40 hover:bg-[#F5C518]/25"
                      }`}
                    >
                      Same Franchise
                    </button>
                  )}
                  {SIMILAR_MATCH_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setSimilarTab(opt.key)}
                      className={`min-h-[44px] shrink-0 rounded-full px-3.5 text-xs font-medium transition-colors sm:pointer-fine:min-h-[36px] ${
                        similarTab === opt.key
                          ? "bg-white text-black"
                          : "bg-white/[0.06] text-[#B3B3B3] hover:bg-white/[0.14] hover:text-white"
                      }`}
                    >
                      {opt.label.replace("Same ", "")}
                    </button>
                  ))}
                </div>
              </div>
              {alikeMatches.length > 0 ? (
                <div
                  id="ht-modal-similar-grid"
                  className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3"
                >
                  {alikeMatches.map(({ movie: item, reason }) => {
                    const thumb = isSafeHttpsUrl(item.poster_url) ? item.poster_url.trim() : "";
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onOpenMovie(item)}
                        className="flex min-h-[68px] items-center gap-3 rounded-xl bg-[#141414] p-2.5 text-left ring-1 ring-white/[0.08] transition-colors hover:bg-[#232323]"
                      >
                        {thumb ? (
                          <img
                            src={thumb}
                            alt={item.title}
                            width={40}
                            height={56}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            className="h-14 w-10 shrink-0 rounded-md bg-[#232323] object-cover"
                          />
                        ) : (
                          <div className="flex h-14 w-10 shrink-0 items-center justify-center rounded-md bg-[#232323] text-xs text-[#9CA3AF]">
                            Film
                          </div>
                        )}
                        <div className="min-w-0">
                          <span className="line-clamp-1 text-sm font-semibold text-white">
                            {item.title}
                          </span>
                          <span className="mt-0.5 block truncate text-xs tabular-nums text-[#9CA3AF]">
                            {item.year} · {item.lang_code.toUpperCase()}
                            {reason ? ` · ${reason}` : ""}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-white/12 bg-[#141414] px-4 py-3">
                  <p className="text-xs text-[#B3B3B3]">
                    No exact matches for this filter in the current catalog.
                  </p>
                  <button
                    type="button"
                    onClick={() => setSimilarTab("all")}
                    className="min-h-[44px] rounded-lg bg-white px-3.5 text-xs font-semibold text-black hover:bg-white/90"
                  >
                    Show All Similar
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
