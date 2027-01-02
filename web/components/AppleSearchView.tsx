"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActorGenreFilmographyView } from "@/components/ActorGenreFilmographyView";
import { MovieCard } from "@/components/MovieCard";
import { MovieRail } from "@/components/MovieRail";
import { OttLogo } from "@/components/OttLogo";
import { CineqButton } from "@/components/ui/CineqButton";
import { CineqChip } from "@/components/ui/CineqChip";
import { VOICE_AND_PAIRING_CONFIG } from "@/lib/cineqConfig";
import { detectActorQueryInCatalog } from "@/lib/actorFilmography";
import type { SmartSearchApiItem, SmartSearchApiResponse } from "@/lib/apiClient";
import {
  formatDubbedLabel,
  resolveMovieArtwork,
  sanitizeImageUrl,
  type MovieDerivedEntry,
} from "@/lib/artworkSegregation";
import {
  buildFallbackOttUrl,
  getOttActionLabel,
  normalizeOttKey,
  resolveMovieOttActions,
  resolveTrailerUrl,
} from "@/lib/ottPlatforms";
import { assessIndianOttAvailability } from "@/lib/outlierDetector";
import {
  buildHumanSearchReply,
  buildUserStudySummary,
  humanizeStreamingReply,
} from "@/lib/nlg";
import { buildNlgMovieContexts } from "@/lib/nlpClient";
import {
  buildInteractiveConstraintChips,
  buildSuggestedFollowUps,
  type NlgUserSignals,
  type NluConstraintChip,
  type NluConstraints,
} from "@/lib/nlpTypes";
import type { SmartSearchResult } from "@/lib/smartSearch";
import { launchOttDeepLink } from "@/lib/tvBridge";
import type { Movie } from "@/lib/types";

const RECENT_SEARCHES_KEY = "ht_recent_searches_v1";

function loadRecentSearches(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 8)
      : [];
  } catch {
    return [];
  }
}

function saveRecentSearch(query: string): string[] {
  const clean = query.trim();
  if (clean.length < 2 || typeof window === "undefined") return loadRecentSearches();
  const prev = loadRecentSearches().filter((q) => q.toLowerCase() !== clean.toLowerCase());
  const next = [clean, ...prev].slice(0, 8);
  try {
    window.localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

const VOICE_PROMPTS = VOICE_AND_PAIRING_CONFIG.sampleVoiceQueries;

const BROWSE_CATEGORIES: Array<{
  label: string;
  subtitle: string;
  query: string;
  gradient: string;
}> = [
  {
    label: "Dubbed Movies",
    subtitle: "Acclaimed Films in Telugu Audio",
    query: "dubbed",
    gradient: "from-[#E6B84C]/25 via-[#241E12] to-[#131317]",
  },
  {
    label: "Bedtime & Wind-Down",
    subtitle: "Calm, Warm Late-Night Watches",
    query: "feel-good",
    gradient: "from-[#F5C518]/28 via-[#262012] to-[#181818]",
  },
  {
    label: "Crime & Thriller",
    subtitle: "Edge-of-Seat Investigations",
    query: "thriller",
    gradient: "from-[#3B82F6]/30 via-[#151D2B] to-[#181818]",
  },
  {
    label: "Family & Feel-Good",
    subtitle: "Warm Living-Room Picks",
    query: "family",
    gradient: "from-[#46D369]/28 via-[#12241A] to-[#181818]",
  },
  {
    label: "Action Spectacles",
    subtitle: "Big-Screen Mass Entertainers",
    query: "action",
    gradient: "from-[#EF4444]/30 via-[#291416] to-[#181818]",
  },
  {
    label: "Comedy",
    subtitle: "Laugh-Out-Loud Favorites",
    query: "comedy",
    gradient: "from-[#F97316]/28 via-[#281B12] to-[#181818]",
  },
  {
    label: "Horror & Mystery",
    subtitle: "Late-Night Chills",
    query: "horror",
    gradient: "from-[#A855F7]/30 via-[#21152B] to-[#181818]",
  },
  {
    label: "2000s Classics",
    subtitle: "Timeless Modern Hits",
    query: "2005",
    gradient: "from-[#14B8A6]/28 via-[#112423] to-[#181818]",
  },
];

const OTT_BROWSE_TILES = [
  "Netflix",
  "Prime Video",
  "JioHotstar",
  "Aha",
  "ZEE5",
  "SonyLIV",
];

function resolveExternalPoster(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\/[a-zA-Z0-9._-]+$/.test(trimmed)) {
    return `https://image.tmdb.org/t/p/w342${trimmed}`;
  }
  return sanitizeImageUrl(trimmed);
}

interface AppleSearchViewProps {
  query: string;
  onQueryChange: (q: string) => void;
  result: SmartSearchResult;
  activeNlu?: NluConstraints | null;
  nluLoading?: boolean;
  nlgSummary?: string;
  nlgStreaming?: boolean;
  remoteSearch?: SmartSearchApiResponse | null;
  remoteLoading?: boolean;
  isTv: boolean;
  isCompactViewport?: boolean;
  isGuest: boolean;
  voiceListening: boolean;
  voiceTranscript?: string;
  voiceLabel: string;
  catalog?: Movie[];
  derivedIndex: Map<number, MovieDerivedEntry>;
  watchlistIds: Set<number>;
  ratings: Record<string, number>;
  preferredPlatform?: string;
  userSignals?: NlgUserSignals | null;
  onTriggerVoice: () => void;
  onOpenPairMic?: () => void;
  onRemoveConstraintChip?: (chip: NluConstraintChip) => void;
  onApplyFollowUp?: (followUp: string) => void;
  onSubmitConversationalSearch?: (query: string) => void;
  onOpenMovie: (movie: Movie, surface: string, pos: number) => void;
  onQuickToggleWatchlist?: (movie: Movie) => void;
  onOttLaunch?: (movie: Movie, platform: string) => void;
  onOpenAssistant?: () => void;
  onDismissMovie?: (movie: Movie) => void;
  onFocusStart?: (surface: string, movieId: number, pos: number) => void;
  onFocusEnd?: (surface: string, movieId: number) => void;
}

/**
 * Dedicated Apple TV Full-Stage Search & Voice Hub.
 * - Zero overlapping floating dropdowns.
 * - Zero-query discovery stage: Recent Searches, Voice Prompt Chips, Tier-5 Genre & OTT tiles.
 * - Live deferred stage: Interactive NLU Filter Chips + Grounded NLG Summary + 16:9 Top Result Spotlight + Direct Matches Grid + Nearby Rail + Online fallback.
 */
export function AppleSearchView({
  query,
  onQueryChange,
  result,
  activeNlu = null,
  nluLoading = false,
  nlgSummary = "",
  nlgStreaming = false,
  remoteSearch,
  remoteLoading = false,
  isTv,
  isCompactViewport = false,
  isGuest,
  voiceListening,
  voiceTranscript,
  voiceLabel,
  catalog = [],
  derivedIndex,
  watchlistIds,
  ratings,
  preferredPlatform,
  userSignals = null,
  onTriggerVoice,
  onOpenPairMic,
  onRemoveConstraintChip,
  onApplyFollowUp,
  onSubmitConversationalSearch,
  onOpenMovie,
  onQuickToggleWatchlist,
  onOttLaunch,
  onOpenAssistant,
  onDismissMovie,
  onFocusStart,
  onFocusEnd,
}: AppleSearchViewProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [topHitImgFailed, setTopHitImgFailed] = useState(false);
  const [simIndex, setSimIndex] = useState(0);
  const [simulatingVoice, setSimulatingVoice] = useState(false);

  useEffect(() => {
    setRecentSearches(loadRecentSearches());
  }, []);

  useEffect(() => {
    setTopHitImgFailed(false);
  }, [result.directMatches[0]?.movie.id]);

  useEffect(() => {
    if (!isTv && inputRef.current) {
      inputRef.current.focus();
    }
  }, [isTv]);

  const applyQuery = (next: string) => {
    onQueryChange(next);
    if (next.trim().length >= 2) {
      setRecentSearches(saveRecentSearch(next));
    }
  };

  const clearRecentSearches = () => {
    setRecentSearches([]);
    try {
      window.localStorage.removeItem(RECENT_SEARCHES_KEY);
    } catch {
      // ignore storage errors
    }
  };

  const trimmed = query.trim();
  const hasQuery = trimmed.length >= 2;
  const directMovies = result.directMatches.map((m) => m.movie);
  const topHit = result.directMatches[0] || null;
  const remainingDirect = topHit ? directMovies.slice(1) : directMovies;
  const nearbyMovies = result.nearbyMovies.map((n) => n.movie);
  const nearbySubtitles = Object.fromEntries(
    result.nearbyMovies.map((n) => [n.movie.id, n.nearbyReason])
  );
  const detectedActorName = useMemo(() => {
    if (!hasQuery || catalog.length === 0) return null;
    return detectActorQueryInCatalog(trimmed, catalog);
  }, [hasQuery, trimmed, catalog]);

  const topHitOtt = topHit ? assessIndianOttAvailability(topHit.movie, preferredPlatform) : null;
  const topHitActions = topHit ? resolveMovieOttActions(topHit.movie) : [];
  const topHitPrimary =
    topHitOtt?.availableInIndia
      ? topHitActions.find(
          (a) =>
            topHitOtt.primaryPlatform &&
            normalizeOttKey(a.platform) === normalizeOttKey(topHitOtt.primaryPlatform)
        ) || topHitActions[0] || null
      : null;
  const topHitArt = topHit ? resolveMovieArtwork(topHit.movie, "still_frame", false) : null;
  const topHitDubLabel = topHit ? formatDubbedLabel(topHit.movie) : null;

  const activeChips = hasQuery ? buildInteractiveConstraintChips(activeNlu) : [];
  const followUpSuggestions = hasQuery
    ? buildSuggestedFollowUps(activeNlu, topHit?.movie.title)
    : [];
  const effectiveUserSignals: NlgUserSignals = {
    ...(userSignals ?? {}),
    recentSearches:
      userSignals?.recentSearches?.length ? userSignals.recentSearches : recentSearches,
    preferredPlatform: userSignals?.preferredPlatform ?? preferredPlatform,
  };
  const nlgContexts = hasQuery
    ? buildNlgMovieContexts(result, preferredPlatform, effectiveUserSignals)
    : { matches: [], nearbyMatches: [] };
  const resolvedNlgSummary = hasQuery
    ? nlgSummary.trim()
      ? nlgStreaming
        ? nlgSummary
        : humanizeStreamingReply(nlgSummary, {
            query: trimmed,
            nlu: activeNlu,
            matches: nlgContexts.matches,
            nearbyMatches: nlgContexts.nearbyMatches,
            userSignals: effectiveUserSignals,
          })
      : !nlgStreaming && (nlgContexts.matches.length > 0 || nlgContexts.nearbyMatches.length > 0)
        ? buildHumanSearchReply({
            query: trimmed,
            nlu: activeNlu,
            matches: nlgContexts.matches,
            nearbyMatches: nlgContexts.nearbyMatches,
            userSignals: effectiveUserSignals,
          })
        : ""
    : "";
  const zeroQueryTasteNote = !hasQuery && userSignals ? buildUserStudySummary(effectiveUserSignals) : "";

  return (
    <section id="section-apple-search" aria-label="Search Movies" className="ht-view-enter">
      {/* Natural-Language Search Bar + Frosted Cinema Mic (QR) Status Card */}
      <div className="mb-7 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (trimmed.length >= 2) {
              setRecentSearches(saveRecentSearch(trimmed));
              onSubmitConversationalSearch?.(trimmed);
            }
          }}
          className="flex items-center gap-2.5 rounded-2xl border border-[#E6B84C]/22 bg-[#131317] px-4 py-2.5 shadow-[0_12px_32px_rgba(0,0,0,0.38)] focus-within:border-[#E6B84C]/65"
        >
          <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5 shrink-0 text-[#E6B84C]" aria-hidden="true">
            <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.8" />
            <path d="m13.4 13.4 3.4 3.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>

          <input
            ref={inputRef}
            id="ht-apple-search-input"
            type="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Movies, actors, directors, dubbed movies, OTT apps…"
            aria-label="Search movies, cast, director, dubbed films, or streaming app"
            autoComplete="off"
            className="min-h-[44px] w-full bg-transparent text-base font-medium text-[#F5F2EB] placeholder:text-[#8E8A82] focus:outline-none sm:text-lg"
          />

          {query.trim().length > 0 && (
            <button
              type="button"
              id="ht-search-clear-btn"
              aria-label="Clear search"
              onClick={() => {
                onQueryChange("");
                inputRef.current?.focus();
              }}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/12 bg-white/[0.06] text-base font-semibold text-[#C2BEB6] hover:border-[#E6B84C]/50 hover:bg-white/[0.12] hover:text-[#F5F2EB] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C]"
            >
              ×
            </button>
          )}

          <button
            type="button"
            id="ht-search-voice-btn"
            aria-label={voiceLabel}
            title={voiceLabel}
            onClick={onTriggerVoice}
            className={`relative flex h-11 shrink-0 items-center gap-2 rounded-xl px-4 text-sm font-semibold transition-colors active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] ${
              voiceListening || simulatingVoice
                ? "ht-voice-pulse border border-[#E6B84C]/70 bg-[#1D1D23] text-[#E6B84C]"
                : "border border-[#E6B84C]/28 bg-[#E6B84C]/12 text-[#F2CA63] hover:bg-[#E6B84C]/22"
            }`}
          >
            <svg viewBox="0 0 20 20" fill="none" className="h-[18px] w-[18px]" aria-hidden="true">
              <rect x="7.5" y="3" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.7" />
              <path
                d="M4.8 9.8a5.2 5.2 0 0 0 10.4 0M10 15v2.4M7.5 17.4h5"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              />
            </svg>
            <span className="hidden sm:inline">
              {voiceListening || simulatingVoice ? "Listening…" : isTv ? "TV Mic" : "Voice"}
            </span>
          </button>
        </form>

        {/* Cinema Mic (QR) Status Card + Live Voice-Query Simulator */}
        <div
          id="ht-cinema-mic-card"
          className="ht-glass-l2 flex flex-col justify-between gap-2.5 rounded-2xl border border-[#E6B84C]/20 p-3.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border ${
                  voiceListening || simulatingVoice
                    ? "ht-voice-pulse border-[#E6B84C] bg-[#E6B84C]/20 text-[#E6B84C]"
                    : "border-[#E6B84C]/35 bg-[#09090B] text-[#E6B84C]"
                }`}
                aria-hidden="true"
              >
                <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4">
                  <rect x="7.5" y="3" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.7" />
                  <path d="M4.8 9.8a5.2 5.2 0 0 0 10.4 0M10 15v2.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
              </span>
              <div className="min-w-0">
                <p className="text-xs font-bold text-[#F5F2EB]">Cinema Mic (QR)</p>
                <p className="truncate text-[11px] text-[#A6A29A]">
                  {voiceListening || simulatingVoice
                    ? "Listening for movie mood…"
                    : "Phone-to-TV voice search ready"}
                </p>
              </div>
            </div>
            <span className="ht-tabular rounded-md border border-[#38C976]/35 bg-[#38C976]/12 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#38C976]">
              Live
            </span>
          </div>

          <div className="flex items-center gap-2">
            <CineqButton
              id="ht-simulate-voice-btn"
              variant="primary"
              size="sm"
              loading={simulatingVoice}
              loadingLabel="Listening…"
              className="flex-1"
              onClick={() => {
                const sample = VOICE_PROMPTS[simIndex % VOICE_PROMPTS.length];
                setSimulatingVoice(true);
                setSimIndex((i) => i + 1);
                window.setTimeout(() => {
                  setSimulatingVoice(false);
                  applyQuery(sample);
                  onSubmitConversationalSearch?.(sample);
                }, 320);
              }}
            >
              Test Voice Query
            </CineqButton>
            {onOpenPairMic && (
              <CineqButton
                id="ht-search-pair-mic-btn"
                variant="glass"
                size="sm"
                onClick={onOpenPairMic}
              >
                Pair QR
              </CineqButton>
            )}
          </div>
        </div>
      </div>

      {/* Live Voice Interim Transcript Banner */}
      {voiceListening && (
        <div
          role="status"
          aria-live="polite"
          className="mb-6 flex items-center gap-3 rounded-2xl border border-white/20 bg-[#181818] px-4 py-3 text-sm text-white"
        >
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[#F5C518]" />
          <span>{voiceTranscript ? `Heard: "${voiceTranscript}"` : "Listening… speak a movie title, actor, or mood."}</span>
        </div>
      )}

      {/* ZERO-QUERY APPLE TV DISCOVERY STAGE */}
      {!hasQuery ? (
        <div className="space-y-9">
          {zeroQueryTasteNote && (
            <p
              id="ht-search-taste-note"
              className="rounded-2xl border border-white/[0.08] bg-[#181818] px-4 py-3 text-sm leading-relaxed text-[#D4D4D4]"
            >
              {zeroQueryTasteNote}
            </p>
          )}
          {recentSearches.length > 0 && (
            <div>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold uppercase tracking-wider text-[#8C8C8C]">
                  Recent Searches
                </h2>
                <button
                  type="button"
                  onClick={clearRecentSearches}
                  className="text-xs font-medium text-[#8C8C8C] hover:text-white"
                >
                  Clear
                </button>
              </div>
              <div data-rail-id="search-recent-rail" className="flex flex-wrap gap-2">
                {recentSearches.map((item) => (
                  <button
                    key={item}
                    type="button"
                    data-rail-item="true"
                    onClick={() => applyQuery(item)}
                    className="min-h-[44px] rounded-xl border border-white/[0.1] bg-[#181818] px-4 text-sm font-medium text-white transition-colors hover:bg-[#232323] active:scale-[0.97]"
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Voice & Natural Prompt Chips */}
          <div>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-[#8C8C8C]">
              Try Saying or Searching
            </h2>
            <div data-rail-id="search-prompts-rail" className="flex flex-wrap gap-2">
              {VOICE_PROMPTS.map((prompt) => (
                <CineqChip
                  key={prompt}
                  data-rail-item="true"
                  onClick={() => applyQuery(prompt)}
                >
                  &ldquo;{prompt}&rdquo;
                </CineqChip>
              ))}
            </div>
          </div>

          {/* Tier-5 Editorial Category Tiles (16:9 Tinted Cards — Never Reuses Vertical Posters) */}
          <div>
            <h2 className="ht-section-title mb-4 font-semibold text-white">Browse by Category</h2>
            <div
              data-rail-id="search-category-grid"
              className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4"
            >
              {BROWSE_CATEGORIES.map((cat) => (
                <button
                  key={cat.label}
                  type="button"
                  data-rail-item="true"
                  onClick={() => applyQuery(cat.query)}
                  className={`ht-card-focus relative flex aspect-video flex-col justify-end overflow-hidden rounded-2xl border border-white/[0.1] bg-gradient-to-br ${cat.gradient} p-4 text-left`}
                >
                  <div aria-hidden="true" className="ht-card-halo" />
                  <span className="text-base font-bold tracking-[-0.015em] text-white sm:text-lg">
                    {cat.label}
                  </span>
                  <span className="mt-0.5 text-xs text-[#B3B3B3]">{cat.subtitle}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Tier-5 Indian OTT Channel Tiles */}
          <div>
            <h2 className="ht-section-title mb-4 font-semibold text-white">Browse by Streaming App</h2>
            <div
              data-rail-id="search-ott-grid"
              className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
            >
              {OTT_BROWSE_TILES.map((ottName) => (
                <button
                  key={ottName}
                  type="button"
                  data-rail-item="true"
                  onClick={() => applyQuery(ottName)}
                  className="ht-card-focus relative flex min-h-[76px] items-center justify-center gap-2.5 rounded-2xl border border-white/[0.1] bg-[#181818] px-4 py-4 text-sm font-semibold text-white hover:bg-[#232323]"
                >
                  <div aria-hidden="true" className="ht-card-halo" />
                  <OttLogo platform={ottName} size={22} />
                  <span className="truncate">{ottName}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        /* LIVE INSTANT RESULTS STAGE */
        <div className="space-y-8">
          {/* Instant Interactive NLU Filter Chips (removable) */}
          {(activeChips.length > 0 || nluLoading) && (
            <div
              id="ht-search-nlu-chips"
              data-rail-id="search-nlu-chips"
              className="flex flex-wrap items-center gap-2"
            >
              {activeChips.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  data-rail-item="true"
                  onClick={() => onRemoveConstraintChip?.(chip)}
                  aria-label={`Remove filter ${chip.label}`}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/[0.12] bg-[#181818] px-3.5 text-xs font-medium text-white transition-colors hover:border-white/40 hover:bg-[#232323] sm:pointer-fine:min-h-[36px]"
                >
                  <span>{chip.label}</span>
                  <span aria-hidden="true" className="text-[#9CA3AF]">
                    ×
                  </span>
                </button>
              ))}
              {nluLoading && (
                <span
                  aria-busy="true"
                  role="status"
                  className="inline-flex min-h-[36px] items-center gap-2 rounded-xl border border-white/[0.08] bg-[#181818] px-3 text-xs text-[#B3B3B3]"
                >
                  <span className="h-2 w-2 animate-pulse rounded-full bg-[#F5C518]" aria-hidden="true" />
                  <span>Refining filters…</span>
                </span>
              )}
            </div>
          )}

          {/* Grounded Streaming NLG Summary & 1-Tap Refinements */}
          {(resolvedNlgSummary || nlgStreaming) && (
            <div
              id="ht-search-nlg-summary"
              aria-live="polite"
              aria-busy={nlgStreaming}
              className="rounded-2xl border border-white/[0.08] bg-[#181818] px-4 py-3.5"
            >
              {resolvedNlgSummary ? (
                <p className="text-sm leading-relaxed text-[#E5E5E5]">{resolvedNlgSummary}</p>
              ) : (
                <div className="space-y-2 py-0.5" aria-label="Generating recommendation summary">
                  <div className="h-3.5 w-5/6 animate-pulse rounded bg-[#232323]" />
                  <div className="h-3.5 w-2/3 animate-pulse rounded bg-[#232323]" />
                </div>
              )}
              {followUpSuggestions.length > 0 && onApplyFollowUp && (
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {followUpSuggestions.map((item) => (
                    <button
                      key={item}
                      type="button"
                      onClick={() => onApplyFollowUp(item)}
                      className="min-h-[44px] rounded-lg border border-white/[0.08] bg-[#0D0D0D] px-3 text-xs font-medium text-[#B3B3B3] transition-colors hover:border-white/25 hover:text-white sm:pointer-fine:min-h-[34px]"
                    >
                      + {item}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Header & Did You Mean */}
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2 className="ht-section-title font-semibold text-white">
                Results for &ldquo;{result.query}&rdquo;
              </h2>
              <p className="ht-tabular mt-1 text-xs text-[#8C8C8C]">
                {result.totalDirectCount} direct {result.totalDirectCount === 1 ? "match" : "matches"} ·{" "}
                {nearbyMovies.length} nearby
              </p>
              {result.didYouMean && (
                <p className="mt-1.5 text-xs text-[#B3B3B3]">
                  Did you mean{" "}
                  <button
                    type="button"
                    onClick={() => applyQuery(result.didYouMean!)}
                    className="font-semibold text-[#F5C518] underline underline-offset-2 hover:text-white"
                  >
                    {result.didYouMean}
                  </button>
                  ?
                </p>
              )}
            </div>
          </div>

          {/* Complete Zero-Omission Actor Filmography Divided by Genre */}
          {detectedActorName && catalog.length > 0 && (
            <ActorGenreFilmographyView
              actorName={detectedActorName.actorName}
              catalog={catalog}
              derivedIndex={derivedIndex}
              watchlistIds={watchlistIds}
              ratings={ratings}
              isTv={isTv}
              onOpenMovie={(m) => onOpenMovie(m, "actor_filmography", 0)}
              onQuickToggleWatchlist={onQuickToggleWatchlist}
            />
          )}

          {/* Apple TV Top Result Spotlight Card */}
          {topHit && topHitArt && (
            <div className="overflow-hidden rounded-[20px] border border-white/[0.1] bg-[#181818]">
              <div className="grid grid-cols-1 md:grid-cols-[minmax(280px,0.95fr)_minmax(0,1.25fr)]">
                <button
                  type="button"
                  onClick={() => onOpenMovie(topHit.movie, "search_direct", 0)}
                  className="relative aspect-video w-full overflow-hidden bg-[#101012] text-left md:aspect-auto md:min-h-[220px]"
                >
                  {topHitArt.src && !topHitImgFailed ? (
                    <img
                      src={topHitArt.src}
                      alt={topHit.movie.title}
                      width={640}
                      height={360}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={() => setTopHitImgFailed(true)}
                      className={`h-full w-full ${
                        topHitArt.needsPillarbox ? "object-contain" : `object-cover ${topHitArt.objectPosition}`
                      }`}
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-[#232323] text-sm font-semibold text-white">
                      {topHit.movie.title}
                    </div>
                  )}
                </button>

                <div className="flex flex-col justify-center p-5 sm:p-6">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#E6B84C]">
                    Top Result · {topHit.matchReason}
                  </p>
                  <h3 className="mt-1 text-2xl font-bold tracking-[-0.02em] text-white sm:text-3xl">
                    {topHit.movie.title}
                  </h3>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#B3B3B3]">
                    <span className="ht-tabular">{topHit.movie.year}</span>
                    {topHit.movie.score && (
                      <>
                        <span>·</span>
                        <span className="ht-tabular font-semibold text-[#46D369]">{topHit.movie.score}</span>
                      </>
                    )}
                    {topHitDubLabel && (
                      <>
                        <span>·</span>
                        <span className="font-medium text-white">{topHitDubLabel}</span>
                      </>
                    )}
                    {topHit.movie.genres?.length > 0 && (
                      <>
                        <span>·</span>
                        <span>{topHit.movie.genres.slice(0, 3).join(" / ")}</span>
                      </>
                    )}
                  </div>
                  <p className="mt-3 line-clamp-2 text-sm leading-relaxed text-[#B3B3B3]">
                    {topHit.movie.why || topHit.movie.overview}
                  </p>

                  <div className="mt-5 flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        const platform = topHitPrimary ? topHitPrimary.platform : "YouTube";
                        const url = topHitPrimary ? topHitPrimary.launch_url : resolveTrailerUrl(topHit.movie);
                        launchOttDeepLink(platform, topHitPrimary?.package, topHitPrimary?.tv_url, url);
                        if (topHitPrimary?.is_direct) onOttLaunch?.(topHit.movie, topHitPrimary.platform);
                      }}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#E6B84C] px-5 text-sm font-semibold text-[#09090B] hover:bg-[#F2CA63] active:scale-[0.97]"
                    >
                      <OttLogo platform={topHitPrimary ? topHitPrimary.platform : "YouTube"} size={16} />
                      <span>{topHitPrimary ? getOttActionLabel(topHitPrimary) : "Watch Trailer"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenMovie(topHit.movie, "search_direct", 0)}
                      className="min-h-[44px] rounded-xl bg-[#232323] px-5 text-sm font-semibold text-white hover:bg-[#2D2D2D] active:scale-[0.97]"
                    >
                      Details
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Direct Matches Responsive Poster Grid */}
          {remainingDirect.length > 0 && (
            <div>
              <h3 className="mb-4 text-lg font-semibold text-white">More Matches</h3>
              <div
                id="rail-search-direct"
                data-rail-id="search-direct-grid"
                className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
              >
                {remainingDirect.map((mv, idx) => (
                  <MovieCard
                    key={mv.id}
                    movie={mv}
                    fluidWidth
                    isCompactViewport={isCompactViewport}
                    derived={derivedIndex.get(mv.id)}
                    inWatchlist={watchlistIds.has(mv.id)}
                    preferredPlatform={preferredPlatform}
                    userRating={ratings[String(mv.id)]}
                    onOpen={(m) => onOpenMovie(m, "search_direct", idx + 1)}
                    onQuickToggleWatchlist={onQuickToggleWatchlist}
                    onDismiss={onDismissMovie}
                    onFocusStart={onFocusStart ? (mid) => onFocusStart("search_direct", mid, idx + 1) : undefined}
                    onFocusEnd={onFocusEnd ? (mid) => onFocusEnd("search_direct", mid) : undefined}
                  />
                ))}
              </div>
            </div>
          )}

          {/* Similar & Nearby Movies Rail */}
          {nearbyMovies.length > 0 && (
            <MovieRail
              id="section-search-nearby"
              railId="rail-search-nearby"
              title={topHit ? `More Like ${topHit.movie.title}` : "Similar & Nearby Movies"}
              subtitle="Matched by director, cast, mood, era, and Indian OTT availability"
              movies={nearbyMovies}
              isCompactViewport={isCompactViewport}
              isTv={isTv}
              derivedIndex={derivedIndex}
              watchlistIds={watchlistIds}
              subtitlesById={nearbySubtitles}
              ratings={ratings}
              preferredPlatform={preferredPlatform}
              onOpenMovie={(m, pos) => onOpenMovie(m, "search_nearby", pos ?? 0)}
              onQuickToggleWatchlist={onQuickToggleWatchlist}
              onDismissMovie={onDismissMovie}
              onFocusStart={onFocusStart ? (mid, pos) => onFocusStart("search_nearby", mid, pos) : undefined}
              onFocusEnd={onFocusEnd ? (mid) => onFocusEnd("search_nearby", mid) : undefined}
            />
          )}

          {/* Remote / Online Search Fallback Skeleton */}
          {remoteLoading && (
            <div
              id="ht-search-remote-skeleton"
              role="status"
              aria-busy="true"
              aria-label="Checking extended online catalog"
              className="space-y-3"
            >
              <div className="h-4 w-44 animate-pulse rounded bg-[#232323]" />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {Array.from({ length: 3 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-[#181818] p-3"
                  >
                    <div className="h-16 w-11 shrink-0 animate-pulse rounded-lg bg-[#232323]" />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="h-4 w-3/4 animate-pulse rounded bg-[#232323]" />
                      <div className="h-3 w-1/2 animate-pulse rounded bg-[#232323]" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {!remoteLoading && remoteSearch && remoteSearch.external_items && remoteSearch.external_items.length > 0 && (
            <div id="section-search-online">
              <h3 className="mb-3 text-base font-semibold text-[#F5C518]">
                Found Online ({remoteSearch.external_items.length})
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {remoteSearch.external_items.map((item: SmartSearchApiItem) => {
                  const primaryPlat = item.platforms[0] || "Netflix";
                  const ottUrl = buildFallbackOttUrl(
                    primaryPlat,
                    item.title,
                    item.year ? String(item.year) : undefined
                  );
                  const posterUrl = resolveExternalPoster(item.poster_path);
                  return (
                    <button
                      key={`ext-${item.tmdb_id}`}
                      type="button"
                      onClick={() => launchOttDeepLink(primaryPlat, undefined, undefined, ottUrl)}
                      className="flex min-h-[88px] items-center gap-3 rounded-2xl border border-white/[0.1] bg-[#181818] p-3 text-left transition-colors hover:border-[#F5C518]/60 hover:bg-[#232323]"
                    >
                      {posterUrl ? (
                        <img
                          src={posterUrl}
                          alt={item.title}
                          width={44}
                          height={64}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="h-16 w-11 shrink-0 rounded-lg object-cover"
                        />
                      ) : (
                        <div className="flex h-16 w-11 shrink-0 items-center justify-center rounded-lg bg-[#232323] text-xs text-[#8C8C8C]">
                          Film
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-white">
                          {item.title} {item.year ? `(${item.year})` : ""}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-[#B3B3B3]">
                          {item.platforms.length > 0 ? item.platforms.join(" · ") : "Search streaming apps"}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Clean Empty State */}
          {directMovies.length === 0 &&
            nearbyMovies.length === 0 &&
            (!remoteSearch || remoteSearch.external_items.length === 0) && (
              <div className="rounded-2xl border border-white/[0.08] bg-[#181818] p-8 text-center">
                <p className="text-base font-semibold text-white">
                  No matches found for &ldquo;{result.query}&rdquo;
                </p>
                <p className="mt-1.5 text-sm text-[#8C8C8C]">
                  Try checking the spelling, searching an actor or director, or browsing a category.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  {onOpenAssistant && !isGuest && (
                    <button
                      type="button"
                      onClick={onOpenAssistant}
                      className="min-h-[44px] rounded-xl border border-[#F5C518]/45 bg-[#232323] px-5 text-sm font-semibold text-[#F5C518] hover:border-[#F5C518]"
                    >
                      Ask Voice Concierge
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onQueryChange("")}
                    className="min-h-[44px] rounded-xl bg-[#E6B84C] px-5 text-sm font-semibold text-[#09090B] hover:bg-[#F2CA63]"
                  >
                    Back to Categories
                  </button>
                </div>
              </div>
            )}
        </div>
      )}
    </section>
  );
}
