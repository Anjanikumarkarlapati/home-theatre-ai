"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  rankSimilarMovies,
  searchAnchorMovies,
  SIMILAR_MATCH_OPTIONS,
  type SimilarLanguageScope,
  type SimilarMatchMode,
  type SimilarMovieMatch,
} from "@/lib/similarMovies";
import { getWebApiUrl, isCrossOriginWebApi } from "@/lib/apiClient";
import { resolveMovieFranchise } from "@/lib/franchiseGraph";
import type { Movie } from "@/lib/types";

function formatMovieScore(movie: Movie): string | null {
  const num =
    typeof movie.score_num === "number" && movie.score_num > 0
      ? movie.score_num
      : Number.parseFloat(movie.score || "");
  if (!Number.isFinite(num) || num <= 0) return null;
  return num.toFixed(1);
}

type AvailabilityScope = "all" | "india" | "global_only";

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

const LANG_LABEL: Record<string, string> = {
  te: "Telugu",
  hi: "Hindi",
  en: "English",
  ml: "Malayalam",
  ta: "Tamil",
  kn: "Kannada",
  ko: "Korean",
  ja: "Japanese",
  es: "Spanish",
  fr: "French",
};

function formatLangLabel(code?: string): string {
  const c = (code || "").toLowerCase();
  return LANG_LABEL[c] || (c ? c.toUpperCase() : "Global");
}

function getPlatformSummary(movie: Movie): string | null {
  const plats = movie.platforms || [];
  if (plats.length === 0) return null;
  return plats.slice(0, 2).join(" · ");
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
  const [matchMode, setMatchMode] = useState<SimilarMatchMode>("all");
  const [languageScope, setLanguageScope] = useState<SimilarLanguageScope>("all");
  const [availabilityScope, setAvailabilityScope] = useState<AvailabilityScope>("all");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [globalPickerResults, setGlobalPickerResults] = useState<Movie[]>([]);
  const [globalPickerLoading, setGlobalPickerLoading] = useState(false);

  const [globalMatches, setGlobalMatches] = useState<SimilarMovieMatch[]>([]);
  const [globalLoading, setGlobalLoading] = useState(false);
  const [globalEnabled, setGlobalEnabled] = useState(true);
  const [globalCollectionName, setGlobalCollectionName] = useState<string | null>(null);

  const pickerInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (pickerOpen) {
      window.setTimeout(() => pickerInputRef.current?.focus(), 40);
    }
  }, [pickerOpen]);

  // Fetch live global TMDB recommendations (including movies NOT streaming in India!)
  useEffect(() => {
    if (!anchorMovie) {
      setGlobalMatches([]);
      return;
    }
    const controller = new AbortController();
    setGlobalLoading(true);
    setGlobalCollectionName(null);

    const url = getWebApiUrl(
      `/api/similar/?tmdbId=${encodeURIComponent(String(anchorMovie.id))}&mode=${encodeURIComponent(matchMode)}&limit=18`
    );

    void fetch(url, {
      method: "GET",
      mode: isCrossOriginWebApi() ? "cors" : undefined,
      credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            ok?: boolean;
            globalEnabled?: boolean;
            collectionName?: string | null;
            items?: Array<{
              movie: Movie;
              score: number;
              matchPct: number;
              reason: string;
              indiaAvailable: boolean;
              isGlobalExpansion?: boolean;
            }>;
          } | null
        ) => {
          if (controller.signal.aborted || !data) return;
          if (data.globalEnabled === false) {
            setGlobalEnabled(false);
            setGlobalMatches([]);
            return;
          }
          setGlobalEnabled(true);
          setGlobalCollectionName(data.collectionName || null);
          const items = Array.isArray(data.items)
            ? data.items.map((it) => ({
                movie: it.movie,
                score: it.score,
                matchPct: it.matchPct,
                reason: it.reason,
                indiaAvailable: it.indiaAvailable,
                isGlobalExpansion: true,
              }))
            : [];
          setGlobalMatches(items);
        }
      )
      .catch(() => {
        if (!controller.signal.aborted) {
          setGlobalMatches([]);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setGlobalLoading(false);
        }
      });

    return () => controller.abort();
  }, [anchorMovie?.id, matchMode]);

  // Live global TMDB search inside the Anchor Picker so users can select ANY movie worldwide
  useEffect(() => {
    if (!pickerOpen) return;
    const trimmed = pickerQuery.trim();
    if (trimmed.length < 2) {
      setGlobalPickerResults([]);
      setGlobalPickerLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setGlobalPickerLoading(true);
      void fetch(
        getWebApiUrl(`/api/similar/?q=${encodeURIComponent(trimmed)}`),
        {
          method: "GET",
          mode: isCrossOriginWebApi() ? "cors" : undefined,
          credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
          signal: controller.signal,
        }
      )
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { movies?: Movie[] } | null) => {
          if (controller.signal.aborted) return;
          setGlobalPickerResults(Array.isArray(data?.movies) ? data.movies : []);
        })
        .catch(() => {
          if (!controller.signal.aborted) setGlobalPickerResults([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setGlobalPickerLoading(false);
        });
    }, 280);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [pickerOpen, pickerQuery]);

  // Quick-pick anchor candidates (rated favorites -> recent acclaimed hits)
  const quickAnchors = useMemo(() => {
    const rated = catalog
      .filter((m) => (ratings[String(m.id)] || 0) >= 4)
      .sort((a, b) => (ratings[String(b.id)] || 0) - (ratings[String(a.id)] || 0));
    const fallback = [...catalog]
      .filter((m) => m.is_released && (m.bayesian_quality || 0) >= 0.72)
      .sort((a, b) => (b.bayesian_quality || 0) - (a.bayesian_quality || 0));
    const seen = new Set<number>();
    const out: Movie[] = [];
    for (const m of [...rated, ...fallback]) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      out.push(m);
      if (out.length >= 10) break;
    }
    return out;
  }, [catalog, ratings]);

  const pickerResults = useMemo(() => {
    const q = pickerQuery.trim();
    if (!q) return quickAnchors;
    const local = searchAnchorMovies(q, catalog, 8);
    const seen = new Set<number>(local.map((m) => m.id));
    const merged = [...local];
    for (const gm of globalPickerResults) {
      if (!seen.has(gm.id)) {
        seen.add(gm.id);
        merged.push(gm);
      }
    }
    return merged.slice(0, 12);
  }, [pickerQuery, catalog, quickAnchors, globalPickerResults]);

  const anchorFranchise = useMemo(() => {
    if (!anchorMovie) return null;
    return resolveMovieFranchise(anchorMovie, catalog);
  }, [anchorMovie, catalog]);

  const effectiveFranchiseName =
    anchorFranchise?.franchiseLabel || globalCollectionName || null;

  const modeOptions = useMemo(() => {
    if (effectiveFranchiseName) {
      return [
        SIMILAR_MATCH_OPTIONS[0],
        {
          key: "franchise" as SimilarMatchMode,
          label: "Same Franchise",
          description: `Parts & chapters in ${effectiveFranchiseName}`,
        },
        ...SIMILAR_MATCH_OPTIONS.slice(1),
      ];
    }
    return SIMILAR_MATCH_OPTIONS;
  }, [effectiveFranchiseName]);

  useEffect(() => {
    if (matchMode === "franchise" && !effectiveFranchiseName) {
      setMatchMode("all");
    }
  }, [anchorMovie?.id, effectiveFranchiseName, matchMode]);

  // Local catalog matches (instant, zero latency)
  const localMatches = useMemo(() => {
    if (!anchorMovie) return [];
    const effectiveExcluded = new Set<number>(excludedIds ? Array.from(excludedIds) : []);
    return rankSimilarMovies(anchorMovie, catalog, matchMode, effectiveExcluded, 24, {
      languageScope,
      includeWatchedInFranchise: true,
    });
  }, [anchorMovie, catalog, matchMode, excludedIds, languageScope]);

  // Blend local + global TMDB matches seamlessly, deduplicating by movie ID and preserving non-India-OTT titles!
  const allBlendedMatches = useMemo(() => {
    if (!anchorMovie) return [];
    const excluded = excludedIds || new Set<number>();
    const byId = new Map<number, SimilarMovieMatch>();

    for (const lm of localMatches) {
      if (lm.movie.id === anchorMovie.id || excluded.has(lm.movie.id)) continue;
      byId.set(lm.movie.id, lm);
    }

    for (const gm of globalMatches) {
      if (gm.movie.id === anchorMovie.id || excluded.has(gm.movie.id)) continue;
      if (languageScope === "same" && anchorMovie.lang_code) {
        const gLang = (gm.movie.original_language || gm.movie.lang_code || "").toLowerCase();
        const aLang = (anchorMovie.original_language || anchorMovie.lang_code || "").toLowerCase();
        if (gLang && aLang && gLang !== aLang && !gm.reason.toLowerCase().includes("franchise")) {
          continue;
        }
      }
      const existing = byId.get(gm.movie.id);
      if (existing) {
        // Corroboration boost when BOTH local engine & TMDB global agree!
        byId.set(gm.movie.id, {
          ...existing,
          matchPct: Math.min(99, Math.max(existing.matchPct || 80, gm.matchPct || 80) + 2),
          score: existing.score + 2.5,
        });
      } else {
        byId.set(gm.movie.id, gm);
      }
    }

    const list = Array.from(byId.values());
    list.sort((a, b) => {
      const pctDiff = (b.matchPct ?? 0) - (a.matchPct ?? 0);
      if (pctDiff !== 0) return pctDiff;
      return b.score - a.score;
    });
    return list;
  }, [anchorMovie, localMatches, globalMatches, excludedIds, languageScope]);

  const indiaCount = useMemo(
    () => allBlendedMatches.filter((m) => m.indiaAvailable ?? (m.movie.platforms || []).length > 0).length,
    [allBlendedMatches]
  );
  const globalOnlyCount = useMemo(
    () => allBlendedMatches.filter((m) => !(m.indiaAvailable ?? (m.movie.platforms || []).length > 0)).length,
    [allBlendedMatches]
  );

  // Apply user's availability filter (default "all" includes BOTH Indian OTT and Global/non-India picks!)
  const matches = useMemo(() => {
    if (availabilityScope === "india") {
      return allBlendedMatches.filter(
        (m) => m.indiaAvailable ?? (m.movie.platforms || []).length > 0
      );
    }
    if (availabilityScope === "global_only") {
      return allBlendedMatches.filter(
        (m) => !(m.indiaAvailable ?? (m.movie.platforms || []).length > 0)
      );
    }
    return allBlendedMatches;
  }, [allBlendedMatches, availabilityScope]);

  const backdropSrc = anchorMovie?.backdrop_url || anchorMovie?.poster_url || "";
  const anchorScore = anchorMovie ? formatMovieScore(anchorMovie) : null;
  const anchorPlatforms = anchorMovie ? getPlatformSummary(anchorMovie) : null;

  return (
    <section
      id="section-similar-podium"
      aria-label="Similar Movies Explorer"
      className="space-y-7 pb-10"
    >
      {/* Top Podium Hero Card */}
      <div className="relative overflow-hidden rounded-2xl border border-white/[0.1] bg-[#141414]">
        {backdropSrc && (
          <div className="pointer-events-none absolute inset-0" aria-hidden="true">
            <img
              src={backdropSrc}
              alt=""
              className="h-full w-full object-cover opacity-30 blur-[2px] scale-105"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-[#0B0B0B] via-[#0B0B0B]/85 to-[#0B0B0B]/40" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#0B0B0B] via-transparent to-transparent" />
          </div>
        )}

        <div className="relative z-10 p-5 sm:p-7">
          {/* Header Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#F5C518]">
                Global Cinema Match Engine
              </p>
              <h1 className="mt-1 text-xl font-extrabold tracking-tight text-white sm:text-2xl">
                Movies Similar to {anchorMovie ? anchorMovie.title : "Your Pick"}
              </h1>
              <p className="mt-0.5 text-xs text-[#A3A3A3]">
                Blends franchise, filmmaker, plot &amp; global TMDB picks — including acclaimed films not currently on Indian OTT.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setPickerOpen((v) => !v)}
              data-rail-id="similar-controls"
              data-rail-item="0"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-white px-4 text-xs font-bold text-black transition-colors hover:bg-white/90"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}>
                <circle cx="11" cy="11" r="7" />
                <path strokeLinecap="round" d="m20 20-3.5-3.5" />
              </svg>
              {pickerOpen ? "Close Picker" : "Change Anchor Movie"}
            </button>
          </div>

          {/* Anchor Movie Picker Drawer (local + global TMDB worldwide search!) */}
          {pickerOpen && (
            <div className="mt-4 rounded-xl border border-white/[0.12] bg-[#101010]/95 p-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  ref={pickerInputRef}
                  type="search"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder="Search any movie worldwide (Telugu, Hindi, English, Korean, Japanese, etc.)…"
                  aria-label="Search anchor movie worldwide"
                  className="min-h-[44px] flex-1 rounded-xl border border-white/[0.15] bg-[#1A1A1A] px-3.5 text-sm text-white placeholder:text-[#8C8C8C] focus:border-white/50 focus:outline-none"
                />
                {globalPickerLoading && (
                  <span className="text-xs text-[#A3A3A3]">Searching worldwide…</span>
                )}
              </div>

              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {pickerResults.map((m) => {
                  const active = anchorMovie?.id === m.id;
                  const plats = getPlatformSummary(m);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        onSelectAnchor(m);
                        setPickerOpen(false);
                        setPickerQuery("");
                      }}
                      className={`flex min-h-[60px] items-center gap-3 rounded-xl border p-2 text-left transition-colors ${
                        active
                          ? "border-[#E50914] bg-[#E50914]/15"
                          : "border-white/[0.08] bg-[#181818] hover:border-white/30 hover:bg-[#222222]"
                      }`}
                    >
                      {m.poster_url ? (
                        <img
                          src={m.poster_url}
                          alt=""
                          className="h-12 w-8 shrink-0 rounded object-cover"
                        />
                      ) : (
                        <div className="flex h-12 w-8 shrink-0 items-center justify-center rounded bg-white/[0.08] text-[10px] font-bold text-[#8C8C8C]">
                          {m.year || "Film"}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-bold text-white">{m.title}</p>
                        <p className="truncate text-[11px] text-[#A3A3A3]">
                          {m.year || "—"} · {formatLangLabel(m.lang_code)}
                          {plats ? ` · ${plats}` : " · Global"}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Selected Anchor Spotlight */}
          {anchorMovie && (
            <div className="mt-5 flex flex-col gap-5 sm:flex-row sm:items-end">
              {anchorMovie.poster_url ? (
                <img
                  src={anchorMovie.poster_url}
                  alt={anchorMovie.title}
                  className="h-44 w-28 shrink-0 rounded-xl border border-white/[0.12] object-cover shadow-2xl sm:h-48 sm:w-32"
                />
              ) : (
                <div className="flex h-44 w-28 shrink-0 items-center justify-center rounded-xl border border-white/[0.12] bg-[#1E1E1E] text-sm font-bold text-[#8C8C8C]">
                  {anchorMovie.year}
                </div>
              )}

              <div className="min-w-0 flex-1 space-y-2.5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-[#D4D4D4] ht-tabular">
                  <span className="font-bold text-white">{anchorMovie.year}</span>
                  <span>·</span>
                  <span>{formatLangLabel(anchorMovie.lang_code)}</span>
                  {anchorMovie.runtime ? (
                    <>
                      <span>·</span>
                      <span>{anchorMovie.runtime}m</span>
                    </>
                  ) : null}
                  {anchorScore && (
                    <>
                      <span>·</span>
                      <span className="font-bold text-[#F5C518]">★ {anchorScore}</span>
                    </>
                  )}
                  <span>·</span>
                  <span className={anchorPlatforms ? "text-[#46D369] font-semibold" : "text-[#A3A3A3]"}>
                    {anchorPlatforms ? `Streaming in India: ${anchorPlatforms}` : "Not on Indian OTT · Global Title"}
                  </span>
                </div>

                {anchorMovie.genres && anchorMovie.genres.length > 0 && (
                  <p className="text-xs font-semibold text-[#B3B3B3]">
                    {anchorMovie.genres.slice(0, 4).join(" · ")}
                    {anchorMovie.director ? `  |  Dir. ${anchorMovie.director}` : ""}
                  </p>
                )}

                {anchorMovie.overview && (
                  <p className="line-clamp-2 max-w-2xl text-sm leading-relaxed text-[#CCCCCC]">
                    {anchorMovie.overview}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => onOpenMovie(anchorMovie)}
                    className="min-h-[44px] rounded-xl bg-[#E50914] px-5 text-xs font-bold text-white transition-colors hover:bg-[#F40612]"
                  >
                    Watch &amp; Details
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleWatchlist(anchorMovie)}
                    className="min-h-[44px] rounded-xl border border-white/[0.16] bg-white/[0.08] px-4 text-xs font-semibold text-white transition-colors hover:bg-white/[0.15]"
                  >
                    {watchlistIds.has(anchorMovie.id) ? "✓ In My List" : "+ My List"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Dimension + Availability Filter Controls */}
      <div className="space-y-3">
        {/* Match Dimension Tabs */}
        <div
          className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] pb-3"
          role="tablist"
          aria-label="Similarity dimensions"
        >
          {modeOptions.map((opt) => {
            const active = matchMode === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setMatchMode(opt.key)}
                className={`min-h-[44px] rounded-xl px-4 text-xs font-semibold transition-colors ${
                  active
                    ? "bg-white text-black"
                    : "border border-white/[0.1] bg-[#181818] text-[#CCCCCC] hover:border-white/30 hover:text-white"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Availability & Language Scope Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Worldwide vs India vs Global-only availability toggle */}
          <div
            className="inline-flex rounded-xl border border-white/[0.1] bg-[#141414] p-1"
            role="group"
            aria-label="Country availability filter"
          >
            <button
              type="button"
              onClick={() => setAvailabilityScope("all")}
              className={`min-h-[38px] rounded-lg px-3.5 text-xs font-semibold transition-colors ${
                availabilityScope === "all"
                  ? "bg-white/[0.16] text-white"
                  : "text-[#A3A3A3] hover:text-white"
              }`}
            >
              All Worldwide ({allBlendedMatches.length})
            </button>
            <button
              type="button"
              onClick={() => setAvailabilityScope("india")}
              className={`min-h-[38px] rounded-lg px-3.5 text-xs font-semibold transition-colors ${
                availabilityScope === "india"
                  ? "bg-white/[0.16] text-white"
                  : "text-[#A3A3A3] hover:text-white"
              }`}
            >
              Streaming in India ({indiaCount})
            </button>
            <button
              type="button"
              onClick={() => setAvailabilityScope("global_only")}
              className={`min-h-[38px] rounded-lg px-3.5 text-xs font-semibold transition-colors ${
                availabilityScope === "global_only"
                  ? "bg-white/[0.16] text-white"
                  : "text-[#A3A3A3] hover:text-white"
              }`}
            >
              Not on Indian OTT ({globalOnlyCount})
            </button>
          </div>

          {/* Language Scope + Live Global Status */}
          <div className="flex flex-wrap items-center gap-3">
            {globalLoading && (
              <span className="text-xs text-[#A3A3A3]">
                Loading global recommendations…
              </span>
            )}
            <div className="inline-flex rounded-xl border border-white/[0.1] bg-[#141414] p-1">
              <button
                type="button"
                onClick={() => setLanguageScope("all")}
                className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                  languageScope === "all"
                    ? "bg-white/[0.16] text-white"
                    : "text-[#A3A3A3] hover:text-white"
                }`}
              >
                All Languages
              </button>
              <button
                type="button"
                onClick={() => setLanguageScope("same")}
                className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                  languageScope === "same"
                    ? "bg-white/[0.16] text-white"
                    : "text-[#A3A3A3] hover:text-white"
                }`}
              >
                Same Language ({formatLangLabel(anchorMovie?.lang_code)})
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Ranked Recommendations Grid */}
      {matches.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#141414] p-8 text-center">
          <p className="text-sm font-semibold text-white">
            {availabilityScope === "global_only" && !globalEnabled
              ? "Global TMDB expansion is offline in this environment."
              : "No movies match this exact filter combination."}
          </p>
          <p className="mt-1 text-xs text-[#8C8C8C]">
            Switch to &ldquo;All Worldwide&rdquo; or &ldquo;All Similar&rdquo; to see full predictions.
          </p>
          <button
            type="button"
            onClick={() => {
              setAvailabilityScope("all");
              setLanguageScope("all");
              setMatchMode("all");
            }}
            className="mt-4 min-h-[44px] rounded-xl bg-white px-4 text-xs font-bold text-black hover:bg-white/90"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div
          className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
          data-rail-id="similar-matches-grid"
        >
          {matches.map((match, idx) => {
            const { movie, reason, matchPct, indiaAvailable } = match;
            const inIndia = indiaAvailable ?? (movie.platforms || []).length > 0;
            const platformLabel = getPlatformSummary(movie);
            const inWatchlist = watchlistIds.has(movie.id);
            const scoreFormatted = formatMovieScore(movie);

            return (
              <article
                key={movie.id}
                className="group flex flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-[#161616] transition-transform duration-200 hover:-translate-y-0.5 hover:border-white/25"
              >
                {/* Poster Button */}
                <button
                  type="button"
                  data-movie-id={movie.id}
                  data-rail-id="similar-matches-grid"
                  data-rail-item={idx}
                  onClick={() => onOpenMovie(movie)}
                  className="relative aspect-[2/3] w-full overflow-hidden bg-[#1E1E1E] text-left focus-visible:outline-2 focus-visible:outline-[#E50914]"
                >
                  {movie.poster_url ? (
                    <img
                      src={movie.poster_url}
                      alt={movie.title}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center p-3 text-center text-xs font-bold text-[#8C8C8C]">
                      {movie.title}
                    </div>
                  )}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/95 via-black/50 to-transparent" />

                  {/* Match % Overlay (clean crisp typography, no pill spam) */}
                  {matchPct ? (
                    <span className="absolute left-2.5 top-2.5 rounded-md bg-black/80 px-2 py-0.5 text-[11px] font-bold text-[#46D369] backdrop-blur-sm ht-tabular">
                      {matchPct}% Match
                    </span>
                  ) : null}

                  {/* Bottom Poster Metadata */}
                  <div className="absolute inset-x-2.5 bottom-2.5">
                    <p className="line-clamp-1 text-xs font-bold text-white drop-shadow">
                      {movie.title}
                    </p>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#D4D4D4] ht-tabular">
                      <span>{movie.year || "—"}</span>
                      <span>·</span>
                      <span>{formatLangLabel(movie.lang_code)}</span>
                      {scoreFormatted && (
                        <>
                          <span>·</span>
                          <span className="font-semibold text-[#F5C518]">★ {scoreFormatted}</span>
                        </>
                      )}
                    </div>
                  </div>
                </button>

                {/* Card Body: Match Reason + Honest Availability + Quick Actions */}
                <div className="flex flex-1 flex-col justify-between gap-2.5 p-3">
                  <div className="space-y-1">
                    <p className="line-clamp-1 text-xs font-semibold text-[#E5E5E5]">
                      {reason}
                    </p>
                    <p
                      className={`line-clamp-1 text-[11px] font-medium ${
                        inIndia ? "text-[#46D369]" : "text-[#A3A3A3]"
                      }`}
                    >
                      {inIndia && platformLabel
                        ? `India OTT · ${platformLabel}`
                        : "Not on Indian OTT · Global Pick"}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => onSelectAnchor(movie)}
                      className="min-h-[38px] flex-1 rounded-lg border border-white/[0.12] bg-white/[0.06] px-2 text-[11px] font-semibold text-white transition-colors hover:bg-white/[0.14]"
                    >
                      Match This
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleWatchlist(movie)}
                      aria-label={inWatchlist ? `Remove ${movie.title} from My List` : `Add ${movie.title} to My List`}
                      className={`min-h-[38px] rounded-lg px-2.5 text-[11px] font-bold transition-colors ${
                        inWatchlist
                          ? "bg-[#46D369]/20 text-[#46D369] hover:bg-[#46D369]/30"
                          : "border border-white/[0.12] bg-white/[0.06] text-white hover:bg-white/[0.14]"
                      }`}
                    >
                      {inWatchlist ? "✓ Saved" : "+ List"}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
