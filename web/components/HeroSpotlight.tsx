"use client";

import React, { useEffect, useRef, useState } from "react";
import { OttLogo } from "@/components/OttLogo";
import { CineqButton } from "@/components/ui/CineqButton";
import { formatDubbedLabel, resolveMovieArtwork } from "@/lib/artworkSegregation";
import { computeMovieMoodFitPct } from "@/lib/cineqConfig";
import {
  getOttActionLabel,
  pickPrimaryOttAction,
  resolveTrailerUrl,
} from "@/lib/ottPlatforms";
import {
  assessIndianOttAvailability,
  INDIAN_OTT_UNAVAILABLE_MSG,
} from "@/lib/outlierDetector";
import { launchOttDeepLink } from "@/lib/tvBridge";
import { useMagneticHover } from "@/lib/useApplePhysics";
import type { Movie } from "@/lib/types";

interface HeroSpotlightProps {
  movie: Movie | null;
  slides?: Movie[];
  preferredPlatform?: string;
  autoPlayHero?: boolean;
  isCompactViewport?: boolean;
  isTv?: boolean;
  tvPreviewMovie?: Movie | null;
  onOpenDetails: (movie: Movie) => void;
  onOttLaunch?: (movie: Movie, platform: string) => void;
}

export function resolvePreservedHeroIndex(
  poolIds: number[],
  currentId: number | null,
  fallbackIndex: number
): number {
  if (poolIds.length === 0) return 0;
  if (currentId !== null) {
    const idx = poolIds.indexOf(currentId);
    if (idx >= 0) return idx;
  }
  return Math.max(0, Math.min(fallbackIndex, poolIds.length - 1));
}

/**
 * Split-Screen IMAX Prestige Cinema Spotlight (Obsidian & Champagne Gold).
 * - Phone: Stacked 16:9 poster backdrop + crisp editorial copy & CTAs.
 * - Tablet / Laptop / Desktop: Split-screen stage with 16:9 Cinema Frame + inline Trailer Preview Card overlay.
 * - Smart TV: Dedicated 10-foot Live Focus Preview stage (#ht-tv-cinema-stage) with solid matte performance guardrail.
 */
export function HeroSpotlight({
  movie,
  slides,
  preferredPlatform,
  autoPlayHero = false,
  isCompactViewport = false,
  isTv = false,
  tvPreviewMovie = null,
  onOpenDetails,
  onOttLaunch,
}: HeroSpotlightProps) {
  const pool = slides && slides.length > 0 ? slides.slice(0, 5) : movie ? [movie] : [];
  const poolIds = pool.map((m) => m.id);
  const poolSignature = poolIds.join(",");
  const [activeIndex, setActiveIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [previewMuted, setPreviewMuted] = useState(true);
  const [launchState, setLaunchState] = useState<"idle" | "launching" | "confirmed">("idle");
  const [copiedUrl, setCopiedUrl] = useState(false);
  const activeMovieIdRef = useRef<number | null>(null);
  const playMag = useMagneticHover<HTMLButtonElement>(2.5);
  const detailsMag = useMagneticHover<HTMLButtonElement>(2.5);

  const resolvedIndex = resolvePreservedHeroIndex(
    poolIds,
    activeMovieIdRef.current,
    activeIndex
  );
  const resolvedMovieId = pool[resolvedIndex]?.id ?? null;

  useEffect(() => {
    activeMovieIdRef.current = resolvedMovieId;
    if (activeIndex !== resolvedIndex) {
      setActiveIndex(resolvedIndex);
    }
  }, [resolvedIndex, resolvedMovieId, activeIndex]);

  useEffect(() => {
    setTrailerOpen(false);
    setLaunchState("idle");
    setCopiedUrl(false);
  }, [resolvedMovieId, tvPreviewMovie?.id]);

  useEffect(() => {
    if (!trailerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setTrailerOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [trailerOpen]);

  const selectSlide = (idx: number) => {
    const safeIdx = Math.max(0, Math.min(idx, Math.max(pool.length - 1, 0)));
    activeMovieIdRef.current = pool[safeIdx]?.id ?? null;
    setActiveIndex(safeIdx);
  };

  useEffect(() => {
    if (!autoPlayHero || paused || trailerOpen || pool.length <= 1) return;
    if (
      typeof document !== "undefined" &&
      document.documentElement.dataset.reduceMotion === "true"
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      const ids = poolSignature ? poolSignature.split(",").map(Number) : [];
      if (ids.length <= 1) return;
      const currentIdx = resolvePreservedHeroIndex(ids, activeMovieIdRef.current, 0);
      const nextIdx = (currentIdx + 1) % ids.length;
      activeMovieIdRef.current = ids[nextIdx] ?? null;
      setActiveIndex(nextIdx);
    }, 9000);
    return () => window.clearInterval(timer);
  }, [autoPlayHero, paused, trailerOpen, pool.length, poolSignature]);

  if (pool.length === 0) return null;

  const isLiveTvPreview = Boolean(isTv && tvPreviewMovie);
  const activeMovie = isLiveTvPreview && tvPreviewMovie ? tvPreviewMovie : pool[resolvedIndex];
  const ott = assessIndianOttAvailability(activeMovie, preferredPlatform);
  const primaryAction = ott.availableInIndia
    ? pickPrimaryOttAction(activeMovie, ott.primaryPlatform || preferredPlatform)
    : null;
  const trailerUrl = resolveTrailerUrl(activeMovie);
  const playLabel = primaryAction ? getOttActionLabel(primaryAction) : "Watch Trailer";
  const playPlatform = primaryAction ? primaryAction.platform : "YouTube";
  const playUrl = primaryAction ? primaryAction.launch_url : trailerUrl;
  const artwork = resolveMovieArtwork(activeMovie, "hero_backdrop", isCompactViewport);
  const dubLabel = formatDubbedLabel(activeMovie);
  const moodFitPct = computeMovieMoodFitPct(activeMovie);

  const metaParts: string[] = [];
  if (activeMovie.year) metaParts.push(String(activeMovie.year));
  if (activeMovie.runtime) {
    const mins = activeMovie.runtime;
    metaParts.push(mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`);
  }
  if (activeMovie.genres?.length) metaParts.push(activeMovie.genres.slice(0, 2).join(" / "));
  if (dubLabel) metaParts.push(dubLabel);

  const triggerOttLaunch = () => {
    setLaunchState("launching");
    setCopiedUrl(false);
    launchOttDeepLink(
      playPlatform,
      primaryAction?.package,
      primaryAction?.tv_url,
      playUrl
    );
    if (primaryAction?.is_direct) {
      onOttLaunch?.(activeMovie, primaryAction.platform);
    }
    window.setTimeout(() => {
      setLaunchState("confirmed");
    }, 360);
  };

  const handleCopyFallback = async () => {
    try {
      await navigator.clipboard.writeText(playUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  if (isTv) {
    const castSnippet = activeMovie.cast
      ? activeMovie.cast.split(",").slice(0, 3).map((s) => s.trim()).filter(Boolean).join(", ")
      : "";
    return (
      <div
        id="ht-tv-cinema-stage"
        data-tv-preview={isLiveTvPreview ? "live" : "featured"}
        className="relative overflow-hidden rounded-[24px] border border-[#E6B84C]/35 bg-[#09090B]"
      >
        <section
          id="ht-hero"
          aria-label={isLiveTvPreview ? `Live preview: ${activeMovie.title}` : "Featured title"}
          className="ht-hero-container ht-hero relative z-10 isolate overflow-hidden"
        >
          <div key={activeMovie.id} className="ht-hero-crossfade absolute inset-0">
            {artwork.src ? (
              <img
                src={artwork.src}
                alt=""
                aria-hidden="true"
                width={1280}
                height={720}
                loading="eager"
                fetchPriority="high"
                decoding="sync"
                referrerPolicy="no-referrer"
                className={`ht-hero-art h-full w-full object-cover opacity-85 ${artwork.objectPosition}`}
              />
            ) : (
              <div className="h-full w-full bg-gradient-to-br from-[#1D1D23] via-[#131317] to-[#000000]" />
            )}
          </div>

          <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#000000] via-[#09090B]/88 to-[#09090B]/15" />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#000000] via-[#000000]/22 to-transparent" />

          <div
            className="ht-hero-content relative z-10 flex max-w-3xl flex-col justify-end p-8 lg:p-10"
            style={{ minHeight: "var(--hero-min-height)" }}
          >
            <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[18px] font-medium text-[#C2BEB6]">
              <span className="inline-flex items-center gap-2 rounded-md border border-[#E6B84C]/60 bg-[#E6B84C]/15 px-2.5 py-0.5 text-[13px] font-extrabold uppercase tracking-[0.14em] text-[#E6B84C]">
                {isLiveTvPreview ? "Live Focus Preview" : "Cinema Spotlight"}
              </span>
              {metaParts.map((part) => (
                <React.Fragment key={part}>
                  <span aria-hidden="true" className="text-[#8E8A82]">·</span>
                  <span className="text-[#F5F2EB]">{part}</span>
                </React.Fragment>
              ))}
              {activeMovie.score && (
                <>
                  <span aria-hidden="true" className="text-[#8E8A82]">·</span>
                  <span className="ht-tabular font-bold text-[#38C976]" aria-label={`Rating ${activeMovie.score}`}>
                    {activeMovie.score}
                  </span>
                </>
              )}
              <span aria-hidden="true" className="text-[#8E8A82]">·</span>
              <span className="ht-tabular font-semibold text-[#E6B84C]">{moodFitPct}% Mood Fit</span>
              {ott.availableInIndia && ott.primaryPlatform && (
                <>
                  <span aria-hidden="true" className="text-[#8E8A82]">·</span>
                  <span className="inline-flex items-center gap-2 font-semibold text-[#F5F2EB]">
                    <OttLogo platform={ott.primaryPlatform} size={20} />
                    <span>{ott.primaryShortLabel}</span>
                  </span>
                </>
              )}
            </div>

            <h1 key={`tv-title-${activeMovie.id}`} className="ht-hero-title ht-hero-crossfade font-extrabold text-[#F5F2EB]">
              {activeMovie.title}
            </h1>

            <p className="ht-tv-stage-synopsis mt-3 line-clamp-2 max-w-[60ch]">
              {activeMovie.why || activeMovie.overview}
            </p>

            {(activeMovie.director || castSnippet) && (
              <p className="mt-2 line-clamp-1 text-[18px] text-[#C2BEB6]">
                {activeMovie.director ? `Dir. ${activeMovie.director}` : ""}
                {activeMovie.director && castSnippet ? " · " : ""}
                {castSnippet}
              </p>
            )}

            {!ott.availableInIndia && (
              <p className="mt-2 text-[17px] font-semibold text-[#E6B84C]" data-ott-unavailable="true">
                {INDIAN_OTT_UNAVAILABLE_MSG}
              </p>
            )}

            <div data-rail-id="hero-actions" className="mt-6 flex flex-wrap items-center gap-4">
              <CineqButton
                id="ht-hero-play-btn"
                data-rail-item="true"
                variant="primary"
                size="tv"
                loading={launchState === "launching"}
                loadingLabel={`Launching ${playPlatform}…`}
                onClick={triggerOttLaunch}
                leadingIcon={<OttLogo platform={playPlatform} size={20} />}
              >
                {playLabel}
              </CineqButton>
              <CineqButton
                id="ht-hero-details-btn"
                data-rail-item="true"
                variant="glass"
                size="tv"
                onClick={() => onOpenDetails(activeMovie)}
              >
                Details &amp; Cast
              </CineqButton>
              <div className="ml-auto hidden items-center gap-2.5 text-[15px] font-medium text-[#C2BEB6] xl:flex">
                <span className="ht-tv-keycap">OK</span>
                <span>Details &amp; Play</span>
                <span aria-hidden="true" className="text-[#8E8A82]">·</span>
                <span className="ht-tv-keycap">1–4</span>
                <span>Moods</span>
              </div>
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div
      className="relative"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      <div aria-hidden="true" className="ht-hero-bleed" />

      <section
        id="ht-hero"
        aria-label="Featured title"
        className="ht-hero-container ht-hero relative z-10 isolate overflow-hidden rounded-[24px] border border-[#E6B84C]/22 bg-[#131317] shadow-[0_24px_64px_rgba(0,0,0,0.68)] md:grid md:grid-cols-[1.12fr_1fr] md:items-stretch"
      >
        {/* Left Column: Editorial Spotlight Info & Action Controls */}
        <div
          className="relative z-10 flex flex-col justify-between gap-4 bg-[#0E0E13] p-5 sm:p-7 lg:p-8"
          style={{
            backgroundImage:
              "radial-gradient(ellipse 90% 80% at 0% 0%, rgba(230, 184, 76, 0.09), transparent 62%)",
          }}
        >
          <div>
            {/* Clean unboxed IMAX Prestige metadata line */}
            <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-[#A6A29A]">
              <span className="font-bold uppercase tracking-[0.16em] text-[#E6B84C]">
                Cinema Spotlight
              </span>
              <span aria-hidden="true" className="text-[#8E8A82]">·</span>
              <span className="ht-tabular font-semibold text-[#E6B84C]">
                {moodFitPct}% Mood Fit
              </span>
              {metaParts.map((part) => (
                <React.Fragment key={part}>
                  <span aria-hidden="true" className="text-[#8E8A82]">·</span>
                  <span className="text-[#F5F2EB]/92">{part}</span>
                </React.Fragment>
              ))}
              {activeMovie.score && (
                <>
                  <span aria-hidden="true" className="text-[#8E8A82]">·</span>
                  <span
                    className="ht-tabular font-semibold text-[#38C976]"
                    aria-label={`Rating ${activeMovie.score}`}
                  >
                    {activeMovie.score}
                  </span>
                </>
              )}
              <span aria-hidden="true" className="text-[#8E8A82]">·</span>
              <span className="ht-tabular text-[#C2BEB6]">4K · Dolby 5.1</span>
            </div>

            <h1
              key={`title-${activeMovie.id}`}
              className="ht-hero-title ht-hero-crossfade font-extrabold text-[#F5F2EB]"
              style={{ textWrap: "balance" }}
            >
              {activeMovie.title}
            </h1>

            <p
              className="mt-3 line-clamp-3 max-w-[56ch] leading-relaxed text-[#C2BEB6]"
              style={{ fontSize: "var(--type-body)" }}
            >
              {activeMovie.why || activeMovie.overview}
            </p>

            {ott.availableInIndia && ott.primaryPlatform ? (
              <div className="mt-3 flex items-center gap-2 text-xs font-medium text-[#C2BEB6]">
                <OttLogo platform={ott.primaryPlatform} size={16} />
                <span>
                  Streaming on <strong className="text-[#F5F2EB]">{ott.primaryShortLabel}</strong>
                </span>
              </div>
            ) : (
              <p className="mt-3 text-xs font-medium text-[#E6B84C]" data-ott-unavailable="true">
                {INDIAN_OTT_UNAVAILABLE_MSG}
              </p>
            )}
          </div>

          <div className="space-y-3">
            <div data-rail-id="hero-actions" className="flex flex-wrap items-center gap-3">
              <CineqButton
                id="ht-hero-play-btn"
                data-rail-item="true"
                variant="primary"
                size="lg"
                loading={launchState === "launching"}
                loadingLabel={`Launching ${playPlatform}…`}
                {...playMag}
                onClick={triggerOttLaunch}
                leadingIcon={<OttLogo platform={playPlatform} size={18} />}
                className="ht-magnetic"
              >
                {playLabel}
              </CineqButton>

              <CineqButton
                id="ht-hero-trailer-btn"
                data-rail-item="true"
                variant="glass"
                size="lg"
                confirmed={trailerOpen}
                onClick={() => setTrailerOpen((prev) => !prev)}
                leadingIcon={
                  <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4" aria-hidden="true">
                    {trailerOpen ? (
                      <path d="M5.75 5.75a.75.75 0 0 1 1.06 0L10 8.94l3.19-3.19a.75.75 0 1 1 1.06 1.06L11.06 10l3.19 3.19a.75.75 0 1 1-1.06 1.06L10 11.06l-3.19 3.19a.75.75 0 0 1-1.06-1.06L8.94 10 5.75 6.81a.75.75 0 0 1 0-1.06Z" />
                    ) : (
                      <path d="M6.5 4.8a.75.75 0 0 1 1.14-.64l8.25 5.2a.75.75 0 0 1 0 1.28l-8.25 5.2A.75.75 0 0 1 6.5 15.2V4.8Z" />
                    )}
                  </svg>
                }
              >
                {trailerOpen ? "Close Trailer" : "Play Trailer"}
              </CineqButton>

              <CineqButton
                id="ht-hero-details-btn"
                data-rail-item="true"
                variant="ghost"
                size="lg"
                {...detailsMag}
                onClick={() => onOpenDetails(activeMovie)}
                className="ht-magnetic"
              >
                Details
              </CineqButton>
            </div>

            {launchState === "confirmed" && (
              <div
                role="status"
                aria-live="polite"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E6B84C]/35 bg-[#E6B84C]/10 px-3.5 py-2 text-xs text-[#F5F2EB]"
              >
                <span>
                  Deep-link sent to <strong className="text-[#E6B84C]">{playPlatform}</strong>. App not installed?
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyFallback}
                    className="min-h-[44px] cursor-pointer rounded-lg border border-[#E6B84C]/35 bg-[#131317] px-3 text-[11px] font-semibold text-[#F2CA63] hover:bg-[#1D1D23] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] sm:min-h-[34px]"
                  >
                    {copiedUrl ? "✓ Copied" : "Copy Link"}
                  </button>
                  <a
                    href={playUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] cursor-pointer items-center rounded-lg bg-[#E6B84C] px-3 text-[11px] font-bold text-[#09090B] hover:bg-[#F2CA63] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] sm:min-h-[34px]"
                  >
                    Open Web ↗
                  </a>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: 16:9 Cinema Frame + Inline Frosted Trailer Preview Card */}
        <div className="relative aspect-video w-full overflow-hidden bg-[#09090B] md:aspect-auto md:min-h-[310px] lg:min-h-[360px]">
          <div key={activeMovie.id} className="ht-hero-crossfade absolute inset-0">
            {artwork.src ? (
              <img
                src={artwork.src}
                alt={activeMovie.title}
                width={1280}
                height={720}
                loading="eager"
                fetchPriority="high"
                decoding="sync"
                referrerPolicy="no-referrer"
                className={`ht-hero-art h-full w-full object-cover transition-transform duration-300 ${
                  trailerOpen ? "scale-[1.03] opacity-40" : "opacity-92"
                } ${artwork.objectPosition}`}
              />
            ) : (
              <div className="h-full w-full bg-gradient-to-br from-[#1D1D23] via-[#131317] to-[#09090B]" />
            )}
          </div>

          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#09090B]/80 via-transparent to-transparent md:bg-gradient-to-r md:from-[#131317] md:via-[#131317]/20 md:to-transparent" />

          {trailerOpen ? (
            <div
              id="ht-hero-trailer-preview"
              role="region"
              aria-label={`Trailer preview for ${activeMovie.title}`}
              className="ht-glass-l3 absolute inset-4 z-20 flex flex-col justify-between rounded-2xl border border-[#E6B84C]/35 p-4 sm:p-5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="ht-tabular text-[11px] font-bold uppercase tracking-[0.16em] text-[#E6B84C]">
                    Official Trailer Preview · 4K · Dolby 5.1
                  </p>
                  <p className="mt-1 truncate text-base font-bold text-[#F5F2EB]">
                    {activeMovie.title} ({activeMovie.year})
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={!previewMuted}
                    onClick={() => setPreviewMuted((m) => !m)}
                    className="min-h-[36px] rounded-lg border border-white/15 bg-[#09090B]/70 px-2.5 text-[11px] font-semibold text-[#F5F2EB] hover:border-[#E6B84C]/50"
                  >
                    {previewMuted ? "Muted" : "Audio On"}
                  </button>
                  <button
                    type="button"
                    aria-label="Close trailer preview"
                    onClick={() => setTrailerOpen(false)}
                    className="flex h-9 w-9 items-center justify-center rounded-full border border-white/20 bg-[#09090B]/80 text-base text-[#F5F2EB] hover:border-[#E6B84C] hover:text-[#E6B84C]"
                  >
                    ×
                  </button>
                </div>
              </div>

              <p className="line-clamp-3 text-xs leading-relaxed text-[#E8E4DC]/90 sm:text-sm">
                {activeMovie.overview || activeMovie.why}
              </p>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <span className="ht-tabular text-[11px] text-[#C2BEB6]">
                  {activeMovie.runtime ? `${activeMovie.runtime} min` : "Feature Film"} · Direct YouTube HD Launch
                </span>
                <div className="flex items-center gap-2">
                  <CineqButton
                    variant="primary"
                    size="sm"
                    onClick={() => launchOttDeepLink("YouTube", undefined, undefined, trailerUrl)}
                    leadingIcon={<OttLogo platform="YouTube" size={16} />}
                  >
                    Watch Trailer on YouTube ↗
                  </CineqButton>
                </div>
              </div>
            </div>
          ) : (
            <button
              type="button"
              aria-label={`Preview trailer for ${activeMovie.title}`}
              onClick={() => setTrailerOpen(true)}
              className="ht-glass-l2 absolute bottom-4 right-4 z-10 inline-flex min-h-[44px] items-center gap-2 rounded-full border border-[#E6B84C]/35 px-4 text-xs font-semibold text-[#F5F2EB] transition-all hover:border-[#E6B84C] hover:bg-[#1D1D23] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C]"
            >
              <span className="text-[#E6B84C]" aria-hidden="true">▶</span>
              <span>Preview Trailer</span>
            </button>
          )}
        </div>
      </section>

      {/* Slide indicator strip outside #ht-hero */}
      {pool.length > 1 && (
        <div
          className="mt-3 flex items-center justify-between gap-3 px-1"
          aria-label="Featured carousel controls"
        >
          <div
            data-rail-id="hero-slides"
            className="flex items-center gap-2"
            role="tablist"
            aria-label="Featured titles"
          >
            {pool.map((item, idx) => {
              const selected = idx === resolvedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-label={`Show ${item.title}`}
                  onClick={() => selectSlide(idx)}
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center px-0.5 sm:min-h-[32px] sm:min-w-0"
                >
                  <span
                    className={`block h-1.5 rounded-full transition-[width,background-color] duration-200 ${
                      selected ? "w-7 bg-[#E6B84C]" : "w-2 bg-white/30 hover:bg-white/60"
                    }`}
                  />
                </button>
              );
            })}
          </div>
          <div className="hidden items-center gap-1.5 sm:pointer-fine:flex">
            <button
              type="button"
              aria-label="Previous featured movie"
              onClick={() => selectSlide((resolvedIndex - 1 + pool.length) % pool.length)}
              className="ht-glass-l2 flex h-9 w-9 items-center justify-center rounded-full border border-[#E6B84C]/22 text-sm text-[#F5F2EB] hover:border-[#E6B84C]/55 hover:bg-[#1D1D23]"
            >
              ‹
            </button>
            <button
              type="button"
              aria-label="Next featured movie"
              onClick={() => selectSlide((resolvedIndex + 1) % pool.length)}
              className="ht-glass-l2 flex h-9 w-9 items-center justify-center rounded-full border border-[#E6B84C]/22 text-sm text-[#F5F2EB] hover:border-[#E6B84C]/55 hover:bg-[#1D1D23]"
            >
              ›
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
