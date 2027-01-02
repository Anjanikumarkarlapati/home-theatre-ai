"use client";

import React, { useMemo, useState } from "react";
import { OttLogo } from "@/components/OttLogo";
import { selectTmdbImageWidth } from "@/lib/artworkSegregation";
import { buildMovieShareUrl } from "@/lib/movieShareLink";
import {
  rankNextWatchCandidates,
  type ChooseMoodKey,
  type ChooseRuntimeKey,
} from "@/lib/nextWatchPredictor";
import { getOttActionLabel, pickPrimaryOttAction, resolveTrailerUrl } from "@/lib/ottPlatforms";
import { launchOttDeepLink } from "@/lib/tvBridge";
import type { Movie, ProfileData, TasteModel } from "@/lib/types";

interface ChooseMovieStageProps {
  catalog: Movie[];
  profile: ProfileData | null;
  tasteModel: TasteModel | null;
  connectedOtts?: string[];
  activeLang?: "all" | "te" | "hi" | "en";
  watchlistIds: Set<number>;
  isCompactViewport?: boolean;
  onOpenMovie: (movie: Movie) => void;
  onToggleWatchlist: (movie: Movie) => void;
  onOttLaunch?: (movie: Movie, platform: string) => void;
}

const MOOD_OPTIONS: Array<{ key: ChooseMoodKey; label: string }> = [
  { key: "any", label: "Any Mood" },
  { key: "thriller", label: "Thriller & Mystery" },
  { key: "comedy", label: "Laughs & Light" },
  { key: "feelgood", label: "Feel-Good & Warm" },
  { key: "emotional", label: "Emotional Drama" },
  { key: "action", label: "Action Spectacle" },
];

const RUNTIME_OPTIONS: Array<{ key: ChooseRuntimeKey; label: string }> = [
  { key: "any", label: "Any Length" },
  { key: "under_120", label: "Under 2h" },
  { key: "120_150", label: "2h – 2h 30m" },
];

const LANG_OPTIONS: Array<{ key: "all" | "te" | "hi" | "en"; label: string }> = [
  { key: "all", label: "All Languages" },
  { key: "te", label: "Telugu" },
  { key: "hi", label: "Hindi" },
  { key: "en", label: "English" },
];

function formatRuntime(minutes?: number | null): string | null {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function ChooseMovieStage({
  catalog,
  profile,
  tasteModel,
  connectedOtts = [],
  activeLang = "all",
  watchlistIds,
  isCompactViewport = false,
  onOpenMovie,
  onToggleWatchlist,
  onOttLaunch,
}: ChooseMovieStageProps) {
  const [mood, setMood] = useState<ChooseMoodKey>("any");
  const [runtimeBucket, setRuntimeBucket] = useState<ChooseRuntimeKey>("any");
  const [lang, setLang] = useState<"all" | "te" | "hi" | "en">(activeLang);
  const [onlyConnectedOtts, setOnlyConnectedOtts] = useState(false);
  const [seenWinnerIds, setSeenWinnerIds] = useState<number[]>([]);
  const [pinnedWinnerId, setPinnedWinnerId] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const ranked = useMemo(() => {
    const exclude = new Set<number>(seenWinnerIds);
    const primary = rankNextWatchCandidates(catalog, {
      profile,
      tasteModel,
      connectedOtts,
      activeLang: lang,
      onlyConnectedOtts,
      mood,
      runtimeBucket,
      excludeIds: exclude,
      limit: 24,
    });
    if (primary.length > 0) return primary;
    // Cycle cleanly once every unseen match has been spun
    return rankNextWatchCandidates(catalog, {
      profile,
      tasteModel,
      connectedOtts,
      activeLang: lang,
      onlyConnectedOtts,
      mood,
      runtimeBucket,
      limit: 24,
    });
  }, [catalog, profile, tasteModel, connectedOtts, lang, onlyConnectedOtts, mood, runtimeBucket, seenWinnerIds]);

  const winner = useMemo(() => {
    if (ranked.length === 0) return null;
    if (pinnedWinnerId !== null) {
      const found = ranked.find((c) => c.movie.id === pinnedWinnerId);
      if (found) return found;
    }
    return ranked[0];
  }, [ranked, pinnedWinnerId]);

  const runnerUps = useMemo(() => {
    if (!winner) return [];
    return ranked.filter((c) => c.movie.id !== winner.movie.id).slice(0, 2);
  }, [ranked, winner]);

  const handleSpinAnother = () => {
    if (!winner) return;
    setPinnedWinnerId(null);
    setSeenWinnerIds((prev) => {
      const next = prev.includes(winner.movie.id) ? prev : [...prev, winner.movie.id];
      return ranked.length <= 1 ? [] : next;
    });
  };

  const resetFilters = () => {
    setMood("any");
    setRuntimeBucket("any");
    setLang("all");
    setOnlyConnectedOtts(false);
    setSeenWinnerIds([]);
    setPinnedWinnerId(null);
  };

  const handleCopyShareLink = async (movie: Movie) => {
    try {
      const baseAppUrl =
        typeof window !== "undefined" ? `${window.location.origin}/` : "https://home-theatre-ai.vercel.app/";
      const url = buildMovieShareUrl(movie, null, baseAppUrl, { shareRoute: true });
      await navigator.clipboard.writeText(url);
      setCopiedId(movie.id);
      window.setTimeout(() => setCopiedId((cur) => (cur === movie.id ? null : cur)), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const winnerPrimaryOtt = winner ? pickPrimaryOttAction(winner.movie) : null;
  const winnerArt = winner
    ? selectTmdbImageWidth(
        winner.movie.backdrop_url || winner.movie.poster_url,
        "hero_backdrop",
        isCompactViewport
      )
    : null;
  const winnerPoster = winner
    ? selectTmdbImageWidth(winner.movie.poster_url, "theatrical_poster", isCompactViewport)
    : null;

  return (
    <section
      id="section-choose-stage"
      aria-label="Choose a Movie Stage"
      className="ht-view-enter space-y-6 pb-12"
    >
      {/* Compact 1-Screen Selector Header */}
      <div className="ht-glass-surface rounded-2xl border border-white/[0.1] p-4 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[13px] font-medium uppercase tracking-[0.12em] text-[#E6B84C]">
              Next-Watch Selector · Anti-Popularity Calibrated
            </p>
            <h1 className="mt-1 text-[28px] font-bold leading-[1.15] tracking-[-0.02em] text-white">
              What Should You Watch Tonight?
            </h1>
            <p className="mt-1 text-[13px] text-white/65">
              Combines your last 5 watches, taste profile, hidden-gem novelty &amp; connected OTT apps to pick one standout movie.
            </p>
          </div>
          <button
            type="button"
            onClick={handleSpinAnother}
            disabled={!winner}
            className="min-h-[44px] rounded-lg bg-[#E6B84C] px-5 text-[16px] font-medium text-[#09090B] transition-colors hover:bg-[#F2CA63] disabled:opacity-40"
          >
            Spin Another
          </button>
        </div>

        {/* Selector Controls */}
        <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="space-y-2">
            <p className="text-[13px] font-medium text-white/60">Mood</p>
            <div className="flex flex-wrap gap-2">
              {MOOD_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={mood === opt.key}
                  onClick={() => {
                    setMood(opt.key);
                    setSeenWinnerIds([]);
                    setPinnedWinnerId(null);
                  }}
                  className={`min-h-[40px] rounded-lg px-3 text-[13px] font-medium transition-colors ${
                    mood === opt.key
                      ? "bg-white text-black"
                      : "border border-white/12 bg-white/[0.05] text-white/80 hover:bg-white/[0.12] hover:text-white"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-[13px] font-medium text-white/60">Runtime</p>
            <div className="flex flex-wrap gap-2">
              {RUNTIME_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={runtimeBucket === opt.key}
                  onClick={() => {
                    setRuntimeBucket(opt.key);
                    setSeenWinnerIds([]);
                    setPinnedWinnerId(null);
                  }}
                  className={`min-h-[40px] rounded-lg px-3 text-[13px] font-medium transition-colors ${
                    runtimeBucket === opt.key
                      ? "bg-white text-black"
                      : "border border-white/12 bg-white/[0.05] text-white/80 hover:bg-white/[0.12] hover:text-white"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-[13px] font-medium text-white/60">Language &amp; OTT</p>
            <div className="flex flex-wrap gap-2">
              {LANG_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={lang === opt.key}
                  onClick={() => {
                    setLang(opt.key);
                    setSeenWinnerIds([]);
                    setPinnedWinnerId(null);
                  }}
                  className={`min-h-[40px] rounded-lg px-3 text-[13px] font-medium transition-colors ${
                    lang === opt.key
                      ? "bg-white text-black"
                      : "border border-white/12 bg-white/[0.05] text-white/80 hover:bg-white/[0.12] hover:text-white"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
              {connectedOtts.length > 0 && (
                <button
                  type="button"
                  aria-pressed={onlyConnectedOtts}
                  onClick={() => {
                    setOnlyConnectedOtts((v) => !v);
                    setSeenWinnerIds([]);
                    setPinnedWinnerId(null);
                  }}
                  className={`min-h-[40px] rounded-lg px-3 text-[13px] font-medium transition-colors ${
                    onlyConnectedOtts
                      ? "bg-[#46D369] text-black"
                      : "border border-white/12 bg-white/[0.05] text-white/80 hover:bg-white/[0.12] hover:text-white"
                  }`}
                >
                  My OTT Apps ({connectedOtts.length})
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Focal Winner Card + 2 Runner-Ups */}
      {!winner ? (
        <div className="ht-glass-surface rounded-2xl border border-white/10 p-8 text-center">
          <p className="text-[20px] font-semibold text-white">
            No unseen movies match this exact combination.
          </p>
          <p className="mt-2 text-[13px] text-white/60">
            Relax runtime, mood, or connected OTT filters to reveal tonight&apos;s top pick.
          </p>
          <button
            type="button"
            onClick={resetFilters}
            className="mt-4 min-h-[44px] rounded-lg bg-white px-5 text-[16px] font-medium text-black hover:bg-white/90"
          >
            Reset Selector
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {/* 1 Focal Winner Card */}
          <article
            id="ht-choose-winner-card"
            className="relative overflow-hidden rounded-2xl border border-white/[0.12] bg-[#0D0D14]"
          >
            {winnerArt && (
              <div className="pointer-events-none absolute inset-0" aria-hidden="true">
                <img
                  src={winnerArt}
                  alt=""
                  width={1280}
                  height={720}
                  loading="eager"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover opacity-30"
                />
                <div className="absolute inset-0 bg-gradient-to-r from-[#08080C] via-[#08080C]/90 to-[#08080C]/45" />
                <div className="absolute inset-0 bg-gradient-to-t from-[#08080C] via-transparent to-transparent" />
              </div>
            )}

            <div className="relative z-10 grid grid-cols-1 gap-6 p-5 sm:p-8 lg:grid-cols-[200px_minmax(0,1fr)]">
              {winnerPoster ? (
                <img
                  src={winnerPoster}
                  alt={winner.movie.title}
                  width={200}
                  height={300}
                  loading="eager"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="h-[280px] w-[188px] rounded-2xl border border-white/15 object-cover shadow-2xl"
                />
              ) : (
                <div className="flex h-[280px] w-[188px] items-center justify-center rounded-2xl border border-white/15 bg-white/[0.06] text-[16px] font-medium text-white/70">
                  {winner.movie.year || "Film"}
                </div>
              )}

              <div className="flex flex-col justify-between gap-5">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-3">
                    <div>
                      <p className="text-[13px] font-medium uppercase tracking-[0.12em] text-[#F5C518]">
                        Tonight&apos;s Pick
                      </p>
                      <h2 className="mt-1 text-[28px] font-bold leading-[1.12] tracking-[-0.02em] text-white">
                        {winner.movie.title}
                      </h2>
                    </div>
                    <div className="rounded-2xl border border-[#46D369]/35 bg-[#46D369]/12 px-4 py-2 text-right">
                      <p className="ht-tabular text-[28px] font-bold leading-none text-[#46D369]">
                        {winner.matchPct}%
                      </p>
                      <p className="mt-1 text-[13px] font-medium text-white/75">Match</p>
                    </div>
                  </div>

                  <div className="ht-tabular flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-white/75">
                    <span>{winner.movie.year || "—"}</span>
                    {formatRuntime(winner.movie.runtime) && (
                      <>
                        <span>·</span>
                        <span>{formatRuntime(winner.movie.runtime)}</span>
                      </>
                    )}
                    {winner.movie.score && (
                      <>
                        <span>·</span>
                        <span className="font-medium text-[#F5C518]">★ {winner.movie.score}</span>
                      </>
                    )}
                    {winner.movie.genres && winner.movie.genres.length > 0 && (
                      <>
                        <span>·</span>
                        <span>{winner.movie.genres.slice(0, 3).join(" / ")}</span>
                      </>
                    )}
                  </div>

                  <p className="text-[16px] font-medium text-white/95">{winner.reason}</p>

                  {winner.signals.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {winner.signals.map((sig) => (
                        <span
                          key={sig}
                          className="rounded-lg border border-white/12 bg-white/[0.06] px-2.5 py-1 text-[13px] text-white/85"
                        >
                          {sig}
                        </span>
                      ))}
                    </div>
                  )}

                  {winner.movie.overview && (
                    <p className="line-clamp-3 max-w-2xl text-[13px] leading-relaxed text-white/70">
                      {winner.movie.overview}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      const platform = winnerPrimaryOtt ? winnerPrimaryOtt.platform : "YouTube";
                      const url = winnerPrimaryOtt
                        ? winnerPrimaryOtt.launch_url
                        : resolveTrailerUrl(winner.movie);
                      launchOttDeepLink(
                        platform,
                        winnerPrimaryOtt?.package,
                        winnerPrimaryOtt?.tv_url,
                        url
                      );
                      if (winnerPrimaryOtt?.is_direct) {
                        onOttLaunch?.(winner.movie, winnerPrimaryOtt.platform);
                      }
                    }}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#E6B84C] px-5 text-[16px] font-medium text-[#09090B] transition-colors hover:bg-[#F2CA63]"
                  >
                    <OttLogo
                      platform={winnerPrimaryOtt ? winnerPrimaryOtt.platform : "YouTube"}
                      size={18}
                    />
                    <span>
                      {winnerPrimaryOtt ? getOttActionLabel(winnerPrimaryOtt) : "Watch Trailer"}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenMovie(winner.movie)}
                    className="min-h-[44px] rounded-lg border border-white/15 bg-white/[0.08] px-4 text-[16px] font-medium text-white hover:bg-white/[0.15]"
                  >
                    Full Details
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleWatchlist(winner.movie)}
                    className="min-h-[44px] rounded-lg border border-white/15 bg-white/[0.06] px-4 text-[13px] font-medium text-white hover:bg-white/[0.14]"
                  >
                    {watchlistIds.has(winner.movie.id) ? "✓ In My List" : "+ My List"}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleCopyShareLink(winner.movie)}
                    className="min-h-[44px] rounded-lg border border-white/15 bg-white/[0.06] px-4 text-[13px] font-medium text-white/90 hover:bg-white/[0.14]"
                  >
                    {copiedId === winner.movie.id ? "✓ Link Copied" : "Copy Link"}
                  </button>

                  <button
                    type="button"
                    onClick={handleSpinAnother}
                    className="min-h-[44px] rounded-lg border border-[#F5C518]/45 bg-[#F5C518]/12 px-4 text-[13px] font-medium text-[#F5C518] hover:bg-[#F5C518]/20"
                  >
                    Spin Another
                  </button>
                </div>
              </div>
            </div>
          </article>

          {/* 2 Compact Runner-Up Cards */}
          {runnerUps.length > 0 && (
            <div className="space-y-3">
              <h3 className="text-[20px] font-semibold tracking-[-0.015em] text-white">
                Two Strong Runner-Ups
              </h3>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {runnerUps.map((cand) => {
                  const thumb = selectTmdbImageWidth(cand.movie.poster_url, "theatrical_poster", true);
                  return (
                    <div
                      key={cand.movie.id}
                      className="ht-glass-surface flex items-center gap-4 rounded-2xl border border-white/[0.1] p-4"
                    >
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={cand.movie.title}
                          width={64}
                          height={96}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="h-24 w-16 shrink-0 rounded-lg border border-white/12 object-cover"
                        />
                      ) : (
                        <div className="flex h-24 w-16 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-[13px] text-white/60">
                          {cand.movie.year || "Film"}
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <h4 className="truncate text-[16px] font-medium text-white">
                            {cand.movie.title}
                          </h4>
                          <span className="ht-tabular shrink-0 text-[13px] font-medium text-[#46D369]">
                            {cand.matchPct}%
                          </span>
                        </div>
                        <p className="line-clamp-1 text-[13px] text-white/65">{cand.reason}</p>
                        <div className="flex flex-wrap gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setPinnedWinnerId(cand.movie.id)}
                            className="min-h-[36px] rounded-lg bg-white px-3 text-[13px] font-medium text-black hover:bg-white/90"
                          >
                            Pick This
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenMovie(cand.movie)}
                            className="min-h-[36px] rounded-lg border border-white/14 bg-white/[0.06] px-3 text-[13px] font-medium text-white hover:bg-white/[0.14]"
                          >
                            Details
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
