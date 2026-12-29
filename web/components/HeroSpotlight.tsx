"use client";

import React, { useEffect, useRef, useState } from "react";
import { OttLogo } from "@/components/OttLogo";
import { formatDubbedLabel, resolveMovieArtwork } from "@/lib/artworkSegregation";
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
  onOpenDetails: (movie: Movie) => void;
  onOttLaunch?: (movie: Movie, platform: string) => void;
}

/**
 * Apple TV Tier-1 full-bleed 16:9 theatrical hero stage.
 * - Zero-cost CSS ambient glow (no expensive 46px GPU blur filter).
 * - Face-safe focal framing (object-[center_22%]) + dual directional cinema scrims.
 * - Strictly 2 primary CTAs inside #ht-hero (#ht-hero-play-btn + #ht-hero-details-btn).
 * - Optional calm crossfade rotation governed by user Auto-Play Hero setting.
 */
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

export function HeroSpotlight({
  movie,
  slides,
  preferredPlatform,
  autoPlayHero = false,
  isCompactViewport = false,
  onOpenDetails,
  onOttLaunch,
}: HeroSpotlightProps) {
  const pool = slides && slides.length > 0 ? slides.slice(0, 5) : movie ? [movie] : [];
  const poolIds = pool.map((m) => m.id);
  const poolSignature = poolIds.join(",");
  const [activeIndex, setActiveIndex] = useState(0);
  const [paused, setPaused] = useState(false);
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

  const selectSlide = (idx: number) => {
    const safeIdx = Math.max(0, Math.min(idx, Math.max(pool.length - 1, 0)));
    activeMovieIdRef.current = pool[safeIdx]?.id ?? null;
    setActiveIndex(safeIdx);
  };

  useEffect(() => {
    if (!autoPlayHero || paused || pool.length <= 1) return;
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
  }, [autoPlayHero, paused, pool.length, poolSignature]);

  if (pool.length === 0) return null;

  const activeMovie = pool[resolvedIndex];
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

  const metaParts: string[] = [];
  if (activeMovie.year) metaParts.push(String(activeMovie.year));
  if (activeMovie.runtime) {
    const mins = activeMovie.runtime;
    metaParts.push(mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`);
  }
  if (activeMovie.genres?.length) metaParts.push(activeMovie.genres.slice(0, 2).join(" / "));
  if (dubLabel) metaParts.push(dubLabel);

  return (
    <div
      className="relative"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      {/* Zero-cost CSS ambient glow behind hero frame */}
      <div aria-hidden="true" className="ht-hero-bleed" />

      <section
        id="ht-hero"
        aria-label="Featured title"
        className="ht-hero-container ht-hero relative z-10 isolate overflow-hidden rounded-[22px] border border-white/[0.1] bg-[#000000] shadow-[0_24px_60px_rgba(0,0,0,0.58)]"
      >
        {/* Tier-1 16:9 Hero Backdrop with face-safe focal framing */}
        <div key={activeMovie.id} className="ht-hero-crossfade absolute inset-0">
          {artwork.src ? (
            <img
              src={artwork.src}
              alt=""
              aria-hidden="true"
              loading="eager"
              fetchPriority="high"
              decoding="sync"
              referrerPolicy="no-referrer"
              className={`ht-hero-art h-full w-full object-cover opacity-88 ${artwork.objectPosition}`}
            />
          ) : (
            <div className="h-full w-full bg-gradient-to-br from-[#232323] via-[#141414] to-[#000000]" />
          )}
        </div>

        {/* Dual directional cinema scrims */}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#000000]/94 via-[#141414]/62 to-transparent" />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#141414] via-[#141414]/28 to-transparent" />

        <div
          className="ht-hero-content relative z-10 flex max-w-2xl flex-col justify-end p-4 sm:p-7 lg:p-9"
          style={{ minHeight: "var(--hero-min-height)" }}
        >
          {/* Clean unboxed Apple TV editorial metadata line */}
          <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-[#B3B3B3]">
            <span className="font-semibold text-[#E50914]">Featured</span>
            {metaParts.map((part) => (
              <React.Fragment key={part}>
                <span aria-hidden="true" className="text-[#8C8C8C]">·</span>
                <span className="text-white/90">{part}</span>
              </React.Fragment>
            ))}
            {activeMovie.score && (
              <>
                <span aria-hidden="true" className="text-[#8C8C8C]">·</span>
                <span className="ht-tabular font-semibold text-[#46D369]" aria-label={`Rating ${activeMovie.score}`}>
                  {activeMovie.score}
                </span>
              </>
            )}
            {ott.availableInIndia && ott.primaryPlatform && (
              <>
                <span aria-hidden="true" className="text-[#8C8C8C]">·</span>
                <span className="inline-flex items-center gap-1.5 text-white">
                  <OttLogo platform={ott.primaryPlatform} size={15} />
                  <span>{ott.primaryShortLabel}</span>
                </span>
              </>
            )}
          </div>

          <h1 key={`title-${activeMovie.id}`} className="ht-hero-title ht-hero-crossfade font-bold text-white">
            {activeMovie.title}
          </h1>

          <p
            className="mt-2 line-clamp-2 max-w-[58ch] leading-relaxed text-[#E5E5E5]/90"
            style={{ fontSize: "var(--type-body)" }}
          >
            {activeMovie.why || activeMovie.overview}
          </p>

          {!ott.availableInIndia && (
            <p className="mt-2 text-xs font-medium text-[#F5C518]" data-ott-unavailable="true">
              {INDIAN_OTT_UNAVAILABLE_MSG}
            </p>
          )}

          {/* Strictly 2 Hero CTAs inside #ht-hero */}
          <div data-rail-id="hero-actions" className="mt-4 flex flex-wrap items-center gap-2.5 sm:mt-5 sm:gap-3">
            <button
              type="button"
              id="ht-hero-play-btn"
              data-rail-item="true"
              {...playMag}
              onClick={() => {
                launchOttDeepLink(
                  playPlatform,
                  primaryAction?.package,
                  primaryAction?.tv_url,
                  playUrl
                );
                if (primaryAction?.is_direct) {
                  onOttLaunch?.(activeMovie, primaryAction.platform);
                }
              }}
              className="ht-magnetic inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-[12px] bg-[#E50914] px-5 text-sm font-semibold text-white shadow-[0_10px_24px_rgba(229,9,20,0.32)] transition-colors hover:bg-[#F40612] active:scale-[0.97] sm:min-h-[46px] sm:px-6 sm:text-[15px]"
            >
              <OttLogo platform={playPlatform} size={18} />
              <span>{playLabel}</span>
            </button>
            <button
              type="button"
              id="ht-hero-details-btn"
              data-rail-item="true"
              {...detailsMag}
              onClick={() => onOpenDetails(activeMovie)}
              className="ht-glass-elevated ht-magnetic inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-[12px] border border-white/18 px-5 text-sm font-semibold text-white transition-colors hover:bg-[#2d2d2d]/90 active:scale-[0.97] sm:min-h-[46px] sm:px-6 sm:text-[15px]"
            >
              Details
            </button>
          </div>
        </div>
      </section>

      {/* Slide indicator strip outside #ht-hero so hero CTA contract stays strictly <=2 */}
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
                      selected ? "w-7 bg-[#E50914]" : "w-2 bg-white/30 hover:bg-white/60"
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
              className="ht-glass-elevated flex h-11 w-11 items-center justify-center rounded-full border text-sm text-white hover:bg-[#2d2d2d] sm:h-8 sm:w-8"
            >
              ‹
            </button>
            <button
              type="button"
              aria-label="Next featured movie"
              onClick={() => selectSlide((resolvedIndex + 1) % pool.length)}
              className="ht-glass-elevated flex h-11 w-11 items-center justify-center rounded-full border text-sm text-white hover:bg-[#2d2d2d] sm:h-8 sm:w-8"
            >
              ›
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
