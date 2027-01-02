"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { OttLogo } from "@/components/OttLogo";
import { CineqButton } from "@/components/ui/CineqButton";
import { computeMovieMoodFitPct } from "@/lib/cineqConfig";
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
import { buildMovieShareUrl } from "@/lib/movieShareLink";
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
  activeMoodPresetId?: string | null;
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
  onExploreSimilar?: (movie: Movie) => void;
  onOttLaunch?: (movie: Movie, platform: string) => void;
  onShareMovie?: (movie: Movie, customUsername?: string) => void;
  defaultShareUsername?: string;
}

export function MovieDetailModal({
  movie,
  allMovies,
  preferredPlatform,
  activeMoodPresetId = null,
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
  onExploreSimilar,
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
  const [copyLinkDone, setCopyLinkDone] = useState(false);
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [trailerMuted, setTrailerMuted] = useState(true);
  const [selectedOttPlatform, setSelectedOttPlatform] = useState<string | null>(null);
  const [launchingOtt, setLaunchingOtt] = useState(false);
  const [launchBanner, setLaunchBanner] = useState<{
    platform: string;
    url: string;
    copied: boolean;
  } | null>(null);

  const movieId = movie?.id ?? null;

  useEffect(() => {
    setShareOpen(false);
    setNoOttToggle(false);
    setSimilarTab("all");
    setArtFailed(false);
    setCopyLinkDone(false);
    setTrailerOpen(false);
    setTrailerMuted(true);
    setSelectedOttPlatform(null);
    setLaunchingOtt(false);
    setLaunchBanner(null);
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
        if (trailerOpen) {
          setTrailerOpen(false);
          return;
        }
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
  }, [movieId, isTv, trailerOpen, onClose]);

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
  const defaultPrimaryAction = ott.availableInIndia
    ? pickPrimaryOttAction(movie, ott.primaryPlatform || preferredPlatform)
    : null;
  const activeOttAction =
    (selectedOttPlatform
      ? allOttActions.find((a) => a.platform === selectedOttPlatform)
      : null) || defaultPrimaryAction;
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
  const primaryAccessType = formatAccessType(activeOttAction?.access);
  const buzzPct = Math.min(100, Math.round((Number(movie.social?.buzz_score) || 0) * 100));
  const confPct = Math.min(100, Math.round((Number(movie.classifier?.confidence) || 0) * 100));
  const moodFitPct = computeMovieMoodFitPct(movie, activeMoodPresetId);
  const artSrc = isSafeHttpsUrl(movie.backdrop_url || movie.poster_url)
    ? (movie.backdrop_url || movie.poster_url || "").trim()
    : "";

  const handleLaunchSelectedOtt = () => {
    const targetPlatform = activeOttAction ? activeOttAction.platform : "YouTube";
    const targetUrl = activeOttAction ? activeOttAction.launch_url : trailerUrl;
    setLaunchingOtt(true);
    launchOttDeepLink(
      targetPlatform,
      activeOttAction?.package,
      activeOttAction?.tv_url,
      targetUrl
    );
    if (activeOttAction?.is_direct) {
      onOttLaunch?.(movie, activeOttAction.platform);
    }
    window.setTimeout(() => {
      setLaunchingOtt(false);
      setLaunchBanner({
        platform: targetPlatform,
        url: targetUrl,
        copied: false,
      });
    }, 340);
  };

  return (
    <div
      id="ht-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ht-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="ht-detail-backdrop fixed inset-0 z-50 flex items-end justify-center bg-[#09090B]/82 p-0 backdrop-blur-md sm:items-center sm:p-6"
    >
      <div
        ref={dialogRef}
        className="ht-detail-panel ht-modal-in ht-glass-l3 relative max-h-[92dvh] w-full max-w-4xl overflow-y-auto rounded-t-[24px] border border-[#E6B84C]/28 bg-[#131317]/94 text-[#F5F2EB] shadow-[0_32px_90px_rgba(0,0,0,0.88)] sm:rounded-[24px]"
      >
        {/* Mobile bottom-sheet grab handle (1:1 finger drag-to-dismiss + spring settle) */}
        <div
          {...dragHandlers}
          className="ht-detail-handle flex touch-none justify-center pb-1.5 pt-3 sm:hidden"
        >
          <span className="h-1.5 w-11 rounded-full bg-[#E6B84C]/40" aria-hidden="true" />
        </div>

        {/* Floating Top-Left Back to Home & Top-Right Frosted Close */}
        <button
          type="button"
          id="ht-modal-back-btn"
          onClick={onClose}
          className="ht-glass-l2 absolute left-4 top-4 z-20 inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-[#E6B84C]/24 px-3.5 text-xs font-semibold text-[#F5F2EB] transition-colors hover:border-[#E6B84C]/60 hover:bg-[#1D1D23] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090B]"
        >
          <span aria-hidden="true">←</span>
          <span>Back</span>
        </button>

        <button
          type="button"
          id="ht-modal-close"
          aria-label="Close details"
          onClick={onClose}
          className="ht-glass-l2 absolute right-4 top-4 z-20 flex h-11 w-11 items-center justify-center rounded-full border border-[#E6B84C]/28 text-xl text-[#F5F2EB] transition-colors hover:border-[#E6B84C] hover:bg-[#E6B84C] hover:text-[#09090B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090B]"
        >
          ×
        </button>

        {/* Edge-to-Edge 16:9 Hero Header or Inline Frosted Trailer Preview Card */}
        <div
          {...dragHandlers}
          className="ht-detail-art relative aspect-video max-h-[340px] w-full overflow-hidden bg-[#09090B]"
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
              className={`h-full w-full object-cover object-[center_26%] transition-all duration-300 ${
                trailerOpen ? "scale-[1.04] opacity-40 blur-[2px]" : "opacity-85"
              }`}
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#131317] via-[#131317]/45 to-[#09090B]/25" />

          {trailerOpen ? (
            <div
              id="ht-modal-trailer-preview"
              role="region"
              aria-label={`Trailer preview for ${movie.title}`}
              className="absolute inset-0 z-10 flex flex-col justify-between p-5 pt-16 sm:p-7 sm:pt-16"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 rounded-lg border border-[#E6B84C]/45 bg-[#09090B]/80 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-[#E6B84C]">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-[#E6B84C]" aria-hidden="true" />
                  Official Trailer Preview · 4K · Dolby 5.1
                </span>
                <button
                  type="button"
                  onClick={() => setTrailerMuted((m) => !m)}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#09090B]/75 px-3 text-xs font-semibold text-[#F5F2EB] hover:border-[#E6B84C]/50"
                >
                  <span>{trailerMuted ? "Muted" : "Audio On"}</span>
                </button>
              </div>

              <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-end">
                <div>
                  <p className="text-lg font-bold text-[#F5F2EB] sm:text-2xl">{movie.title}</p>
                  <p className="mt-0.5 text-xs text-[#C2BEB6]">
                    Direct official trailer handoff · Press Esc to return to movie overview
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <CineqButton
                    variant="primary"
                    size="sm"
                    onClick={() => launchOttDeepLink("YouTube", undefined, undefined, trailerUrl)}
                  >
                    Watch Trailer on YouTube ↗
                  </CineqButton>
                  <CineqButton
                    variant="glass"
                    size="sm"
                    onClick={() => setTrailerOpen(false)}
                  >
                    Close Trailer
                  </CineqButton>
                </div>
              </div>
            </div>
          ) : (
            <div className="absolute bottom-5 left-6 right-16">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="ht-tabular rounded-md border border-[#E6B84C]/35 bg-[#09090B]/75 px-2 py-0.5 text-[11px] font-semibold text-[#E6B84C]">
                  4K · Dolby 5.1
                </span>
                {movie.score && (
                  <span className="ht-tabular rounded-md border border-[#38C976]/40 bg-[#09090B]/75 px-2 py-0.5 text-[11px] font-bold text-[#38C976]">
                    {movie.score}
                  </span>
                )}
              </div>
              <h2
                id="ht-modal-title"
                className="text-2xl font-bold tracking-[-0.025em] text-[#F5F2EB] sm:text-4xl"
                style={{ textWrap: "balance" }}
              >
                {movie.title}
              </h2>
              <div className="ht-tabular mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-medium text-[#C2BEB6]">
                <span>{movie.year}</span>
                {movie.runtime && (
                  <>
                    <span aria-hidden="true" className="text-[#8E8A82]">·</span>
                    <span>{movie.runtime} min</span>
                  </>
                )}
                <span aria-hidden="true" className="text-[#8E8A82]">·</span>
                <span className="uppercase">{movie.lang_code}</span>
                {movie.genres.length > 0 && (
                  <>
                    <span aria-hidden="true" className="text-[#8E8A82]">·</span>
                    <span className="text-[#F5F2EB]">{movie.genres.slice(0, 3).join(", ")}</span>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="ht-detail-content p-6 pb-[calc(28px+env(safe-area-inset-bottom))] sm:p-7">
          {!ott.availableInIndia && (
            <div
              id="ht-modal-ott-unavailable"
              data-ott-unavailable="true"
              className="mb-4 rounded-xl border border-[#E6B84C]/35 bg-[#09090B] px-4 py-3 text-xs font-semibold text-[#E6B84C]"
            >
              {INDIAN_OTT_UNAVAILABLE_MSG}
            </div>
          )}

          {/* Primary Action Row: Watch on [Selected OTT] + Inline Play Trailer Toggle + Add to My List */}
          <div className="flex flex-wrap items-center gap-2.5">
            <CineqButton
              ref={primaryCtaRef}
              variant="primary"
              size="lg"
              loading={launchingOtt}
              loadingLabel={
                activeOttAction ? `Launching ${activeOttAction.platform}…` : "Opening Trailer…"
              }
              data-ott-launch={activeOttAction ? activeOttAction.platform : "YouTube"}
              leadingIcon={
                <OttLogo
                  platform={activeOttAction ? activeOttAction.platform : "YouTube"}
                  size={18}
                />
              }
              onClick={handleLaunchSelectedOtt}
            >
              {activeOttAction ? getOttActionLabel(activeOttAction) : "Watch Trailer"}
            </CineqButton>

            <CineqButton
              id="ht-modal-trailer-btn"
              variant="glass"
              size="lg"
              aria-pressed={trailerOpen}
              onClick={() => setTrailerOpen((prev) => !prev)}
            >
              {trailerOpen ? "Close Trailer" : "Play Trailer"}
            </CineqButton>

            <CineqButton
              id="ht-watchlist-btn"
              variant="glass"
              size="lg"
              confirmed={isWatchlisted}
              className={watchlistPop ? "ht-pop-active" : ""}
              onClick={() => {
                setWatchlistPop(true);
                window.setTimeout(() => setWatchlistPop(false), 260);
                onToggleWatchlist(movie);
              }}
            >
              {isWatchlisted ? "✓ In My List" : "+ Add to My List"}
            </CineqButton>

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
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-[#E6B84C]/45 bg-[#E6B84C]/12 px-4 text-sm font-semibold text-[#F2CA63] transition-colors hover:bg-[#E6B84C]/22"
              >
                <span>Same Franchise ({franchiseInfo.movies.length})</span>
              </button>
            )}
          </div>

          {/* Deep-Link Confirmation Banner */}
          {launchBanner && (
            <div
              id="ht-modal-launch-banner"
              role="status"
              className="mt-4 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#38C976]/40 bg-[#0F1B15] px-4 py-3 text-xs text-[#E5F7EC]"
            >
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-[#38C976]" aria-hidden="true" />
                <span>
                  Deep-link triggered for <strong className="text-[#F5F2EB]">{launchBanner.platform}</strong>.
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(launchBanner.url);
                      setLaunchBanner((prev) => (prev ? { ...prev, copied: true } : null));
                    } catch {
                      // ignore clipboard restrictions
                    }
                  }}
                  className="rounded-lg border border-white/15 bg-white/[0.06] px-2.5 py-1.5 font-semibold text-[#F5F2EB] hover:border-[#E6B84C]/45"
                >
                  {launchBanner.copied ? "Copied ✓" : "Copy Link"}
                </button>
                <a
                  href={launchBanner.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-lg bg-[#E6B84C] px-2.5 py-1.5 font-bold text-[#09090B] hover:bg-[#F2CA63]"
                >
                  Open Web ↗
                </a>
                <button
                  type="button"
                  aria-label="Dismiss launch confirmation"
                  onClick={() => setLaunchBanner(null)}
                  className="px-1.5 text-sm text-[#A6A29A] hover:text-white"
                >
                  ×
                </button>
              </div>
            </div>
          )}

          {/* Explainable "Why CineQ AI Picked This" Mood-Fit Card */}
          <div
            id="ht-modal-ai-reason"
            className="mt-5 rounded-2xl border border-[#E6B84C]/22 bg-[#1D1D23]/75 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#E6B84C]">
                Why CineQ AI Picked This
              </span>
              <span className="ht-tabular inline-flex items-center gap-1.5 rounded-md border border-[#38C976]/40 bg-[#38C976]/12 px-2.5 py-0.5 text-xs font-bold text-[#38C976]">
                {moodFitPct}% Mood Fit
              </span>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-[#F5F2EB]">
              {movie.why ||
                movie.overview ||
                `High-confidence match for your ${movie.genres.slice(0, 2).join(" & ") || "cinema"} taste profile with verified streaming access.`}
            </p>
          </div>

          {/* Dynamic Selectable OTT Platform Radio Rows */}
          {allOttActions.length > 0 && (
            <div id="ht-modal-ott-selector" className="mt-5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-[0.14em] text-[#A6A29A]">
                  Where to Watch · Select OTT App
                </h3>
                <span
                  className="text-[11px] text-[#8E8A82]"
                  data-offer-confidence={primaryAccessType ? "catalogued" : "unconfirmed"}
                >
                  {primaryAccessType ? `Offer: ${primaryAccessType}` : "Verify plan entitlement in app"}
                </span>
              </div>
              <div
                role="radiogroup"
                aria-label="Choose streaming platform"
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
              >
                {allOttActions.map((act) => {
                  const selected = activeOttAction?.platform === act.platform;
                  const accessLabel = formatAccessType(act.access) || "Streaming";
                  return (
                    <button
                      key={`${act.key}-${act.platform}`}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      data-ott-option={act.platform}
                      onClick={() => setSelectedOttPlatform(act.platform)}
                      className={`flex min-h-[52px] items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] ${
                        selected
                          ? "border-[#E6B84C] bg-[#E6B84C]/12 text-[#F5F2EB]"
                          : "border-white/10 bg-[#09090B]/70 text-[#C2BEB6] hover:border-[#E6B84C]/40 hover:bg-[#1D1D23]"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                            selected ? "border-[#E6B84C]" : "border-white/25"
                          }`}
                        >
                          {selected && <span className="h-2 w-2 rounded-full bg-[#E6B84C]" />}
                        </span>
                        <OttLogo platform={act.platform} size={20} />
                        <span className="truncate text-sm font-semibold">{act.platform}</span>
                      </div>
                      <span className="ht-tabular shrink-0 rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-[#A6A29A]">
                        {accessLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {(externalFallback || canOfferNoOttToggle) && (
            <div className="mt-3 flex flex-wrap items-center gap-2.5">
              {canOfferNoOttToggle && !externalFallback && (
                <button
                  type="button"
                  id="ht-no-ott-toggle-btn"
                  onClick={() => setNoOttToggle(true)}
                  className="min-h-[44px] rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs font-medium text-[#C2BEB6] hover:border-[#E6B84C]/40 hover:text-[#F5F2EB]"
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
                    ? "bg-[#E6B84C] text-[#09090B]"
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
            <button
              type="button"
              id="ht-copy-movie-link-btn"
              onClick={async () => {
                const origin =
                  typeof window !== "undefined"
                    ? `${window.location.origin}${window.location.pathname.replace(/\/(search|similar|list|choose|share|remote)\/?.*$/, "/")}`
                    : "https://home-theatre-ai.vercel.app/";
                const compactUrl = buildMovieShareUrl(
                  movie,
                  shareUsername.trim() || defaultShareUsername?.trim() || undefined,
                  origin,
                  { compact: true, shareRoute: true }
                );
                try {
                  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(compactUrl);
                  }
                  setCopyLinkDone(true);
                  setTimeout(() => setCopyLinkDone(false), 2200);
                } catch {
                  onShareMovie?.(movie, shareUsername.trim() || defaultShareUsername?.trim() || undefined);
                }
              }}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-white/[0.06] px-4 text-xs font-semibold text-white ring-1 ring-white/15 transition-colors hover:bg-white/[0.12]"
            >
              <span>{copyLinkDone ? "Copied ✓" : "Copy Link"}</span>
            </button>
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
              className="mt-3 rounded-2xl border border-[#E6B84C]/16 bg-[#131317] p-4"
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
                  className="min-h-[44px] min-w-[180px] flex-1 rounded-xl border border-white/15 bg-[#0D0D0D] px-3.5 text-sm text-white placeholder:text-[#9CA3AF] focus:border-[#E6B84C] focus:outline-none focus:ring-2 focus:ring-[#E6B84C]/40"
                />
                <button
                  type="submit"
                  id="ht-share-confirm-btn"
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#E6B84C] px-4 text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63]"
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
            className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#131317] px-4 py-3.5 ring-1 ring-[#F5F2EB]/[0.08]"
          >
            <div>
              <div className="text-sm font-semibold text-[#F5F2EB]">Rate this title</div>
              <div className="text-xs text-[#A6A29A]">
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
                    className={`ht-rate-star flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl text-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] ${
                      popStar === star ? "ht-pop-active " : ""
                    }${
                      filled
                        ? "bg-[#E6B84C]/22 text-[#F2CA63] ring-1 ring-[#E6B84C]/65"
                        : "bg-[#1D1D23] text-[#A6A29A] hover:text-[#F2CA63]"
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
                  className="ml-1 inline-flex min-h-[44px] cursor-pointer items-center rounded-xl bg-[#1D1D23] px-3 text-xs font-medium text-[#C2BEB6] ring-1 ring-white/12 transition-colors hover:bg-[#26262F] hover:text-[#F5F2EB] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C]"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {/* Synopsis & 3-Column Cast & Crew Grid */}
          {movie.overview && (
            <p className="mt-6 max-w-[66ch] text-[15px] leading-relaxed text-[#F5F2EB]/90 sm:text-base">
              {movie.overview}
            </p>
          )}
          <div
            id="ht-modal-cast-crew-grid"
            className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3"
          >
            <div className="rounded-xl border border-white/[0.08] bg-[#09090B]/70 p-3.5">
              <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8E8A82]">
                Director
              </div>
              <div className="mt-1 text-sm font-semibold text-[#F5F2EB]">
                {movie.director || "Featured Filmmaker"}
              </div>
            </div>
            <div className="rounded-xl border border-white/[0.08] bg-[#09090B]/70 p-3.5">
              <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8E8A82]">
                Lead Cast
              </div>
              <div className="mt-1 line-clamp-2 text-sm font-medium text-[#F5F2EB]">
                {movie.cast || "Ensemble Cast"}
              </div>
            </div>
            <div className="rounded-xl border border-white/[0.08] bg-[#09090B]/70 p-3.5">
              <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8E8A82]">
                Audio &amp; Format
              </div>
              <div className="ht-tabular mt-1 text-sm font-semibold text-[#E6B84C]">
                4K · Dolby 5.1 · {movie.lang_code.toUpperCase()}
              </div>
            </div>
          </div>

          {/* Classifier & buzz bars */}
          {(buzzPct > 0 || confPct > 0) && (
            <div className="mt-6 grid gap-3 sm:grid-cols-2">
              {confPct > 0 && (
                <div className="rounded-xl bg-[#131317] p-3.5 ring-1 ring-[#F5F2EB]/[0.07]">
                  <div className="mb-1.5 flex justify-between text-xs text-[#C2BEB6]">
                    <span>Mood match confidence</span>
                    <span className="ht-tabular font-semibold text-[#F5F2EB]">{confPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1D1D23]">
                    <div className="h-full rounded-full bg-[#38C976]" style={{ width: `${confPct}%` }} />
                  </div>
                </div>
              )}
              {buzzPct > 0 && (
                <div className="rounded-xl bg-[#131317] p-3.5 ring-1 ring-[#F5F2EB]/[0.07]">
                  <div className="mb-1.5 flex justify-between text-xs text-[#C2BEB6]">
                    <span>Community buzz</span>
                    <span className="ht-tabular font-semibold text-[#F5F2EB]">{buzzPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1D1D23]">
                    <div className="h-full rounded-full bg-[#E6B84C]" style={{ width: `${buzzPct}%` }} />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 6-Dimension Similar & Automatic Franchise shelf */}
          {!isDisliked && !(userRating >= 1 && userRating <= 2) && (
            <div id="ht-modal-similar-section" className="mt-8">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="text-base font-semibold text-[#F5F2EB]">
                    {similarTab === "franchise" && franchiseInfo
                      ? franchiseInfo.franchiseLabel
                      : "More like this"}
                  </h3>
                  {onExploreSimilar && (
                    <button
                      type="button"
                      id="ht-modal-open-similar-btn"
                      onClick={() => onExploreSimilar(movie)}
                      className="inline-flex min-h-[44px] cursor-pointer items-center gap-1 rounded-lg border border-[#E6B84C]/28 bg-white/[0.06] px-3 text-xs font-semibold text-[#F5F2EB] transition-colors hover:border-[#E6B84C]/65 hover:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] sm:pointer-fine:min-h-[38px]"
                    >
                      <span>Open Full Similar</span>
                      <span aria-hidden="true" className="text-[#E6B84C]">→</span>
                    </button>
                  )}
                </div>
                <div className="ht-rail-scroll flex items-center gap-1.5 overflow-x-auto pb-1">
                  {franchiseInfo && (
                    <button
                      type="button"
                      aria-pressed={similarTab === "franchise"}
                      onClick={() => setSimilarTab("franchise")}
                      className={`min-h-[44px] shrink-0 cursor-pointer rounded-full px-3.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] sm:pointer-fine:min-h-[38px] ${
                        similarTab === "franchise"
                          ? "bg-[#E6B84C] text-[#09090B]"
                          : "bg-[#E6B84C]/15 text-[#F2CA63] ring-1 ring-[#E6B84C]/40 hover:bg-[#E6B84C]/25"
                      }`}
                    >
                      Same Franchise
                    </button>
                  )}
                  {SIMILAR_MATCH_OPTIONS.filter((opt) => opt.key !== "franchise").map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={similarTab === opt.key}
                      onClick={() => setSimilarTab(opt.key)}
                      className={`min-h-[44px] shrink-0 cursor-pointer rounded-full px-3.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] sm:pointer-fine:min-h-[38px] ${
                        similarTab === opt.key
                          ? "bg-[#F5F2EB] text-[#09090B] font-semibold"
                          : "bg-white/[0.06] text-[#C2BEB6] hover:bg-white/[0.14] hover:text-[#F5F2EB]"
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
                  {alikeMatches.map(({ movie: item, reason, matchPct }) => {
                    const thumb = isSafeHttpsUrl(item.poster_url) ? item.poster_url.trim() : "";
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onOpenMovie(item)}
                        className="flex min-h-[72px] cursor-pointer items-center gap-3 rounded-xl bg-[#131317] p-2.5 text-left ring-1 ring-[#F5F2EB]/[0.08] transition-colors hover:bg-[#1D1D23] hover:ring-[#E6B84C]/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C]"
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
                            className="h-14 w-10 shrink-0 rounded-md bg-[#1D1D23] object-cover"
                          />
                        ) : (
                          <div className="flex h-14 w-10 shrink-0 items-center justify-center rounded-md bg-[#1D1D23] text-xs font-semibold text-[#A6A29A]">
                            CQ
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="line-clamp-1 text-sm font-semibold text-[#F5F2EB]">
                              {item.title}
                            </span>
                            {typeof matchPct === "number" && matchPct > 0 && (
                              <span className="ht-tabular shrink-0 rounded bg-[#E6B84C]/14 px-1.5 py-0.5 text-[11px] font-bold text-[#E6B84C]">
                                {matchPct}%
                              </span>
                            )}
                          </div>
                          <span className="mt-0.5 block truncate text-xs ht-tabular text-[#A6A29A]">
                            {item.year} · {item.lang_code.toUpperCase()}
                            {reason ? ` · ${reason}` : ""}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-white/14 bg-[#131317] px-4 py-3">
                  <p className="text-xs text-[#C2BEB6]">
                    No exact matches for this filter in the current catalog.
                  </p>
                  <button
                    type="button"
                    onClick={() => setSimilarTab("all")}
                    className="min-h-[44px] cursor-pointer rounded-lg bg-[#E6B84C] px-3.5 text-xs font-semibold text-[#09090B] hover:bg-[#F2CA63] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C]"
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
