"use client";

import React, { useMemo, useState, useTransition } from "react";
import {
  isMalayalamTeluguDub,
  isTamilTeluguDub,
  type MovieDerivedEntry,
} from "@/lib/artworkSegregation";
import { matchPlatformFilter } from "@/lib/ottPlatforms";
import type { Movie } from "@/lib/types";
import { MovieCard } from "./MovieCard";
import { MovieRail } from "./MovieRail";

export type DubbedLangFilter = "all" | "ml" | "ta";

interface DubbedHubViewProps {
  malayalamDubs: Movie[];
  tamilDubs: Movie[];
  underratedGems: Movie[];
  pinnedOtts: string[];
  derivedIndex: Map<number, MovieDerivedEntry>;
  watchlistIds: Set<number>;
  ratings: Record<string, number>;
  onOpenMovie: (movie: Movie, position?: number) => void;
  onQuickToggleWatchlist?: (movie: Movie) => void;
  onDismissMovie?: (movie: Movie) => void;
  onFocusStart?: (movieId: number, position: number) => void;
  onFocusEnd?: (movieId: number) => void;
}

const MOOD_FILTERS = [
  { key: "ALL", label: "All Moods" },
  { key: "thriller", label: "Thriller" },
  { key: "action", label: "Action" },
  { key: "comedy", label: "Comedy" },
  { key: "family", label: "Family" },
  { key: "drama", label: "Drama" },
  { key: "horror", label: "Horror" },
];

/**
 * Dedicated Apple TV "Dubbed" Hub restoring Malayalam & Tamil movies dubbed in Telugu
 * plus Underrated South Gems (Telugu, Malayalam & Tamil), with instant inline filters.
 */
export function DubbedHubView({
  malayalamDubs,
  tamilDubs,
  underratedGems,
  pinnedOtts,
  derivedIndex,
  watchlistIds,
  ratings,
  onOpenMovie,
  onQuickToggleWatchlist,
  onDismissMovie,
  onFocusStart,
  onFocusEnd,
}: DubbedHubViewProps) {
  const [langFilter, setLangFilter] = useState<DubbedLangFilter>("all");
  const [moodFilter, setMoodFilter] = useState<string>("ALL");
  const [ottFilter, setOttFilter] = useState<string>("ALL");
  const [, startTransition] = useTransition();

  const allDubbed = useMemo(() => {
    const out: Movie[] = [];
    const maxLen = Math.max(malayalamDubs.length, tamilDubs.length);
    const seen = new Set<number>();
    for (let i = 0; i < maxLen; i++) {
      if (i < malayalamDubs.length && !seen.has(malayalamDubs[i].id)) {
        seen.add(malayalamDubs[i].id);
        out.push(malayalamDubs[i]);
      }
      if (i < tamilDubs.length && !seen.has(tamilDubs[i].id)) {
        seen.add(tamilDubs[i].id);
        out.push(tamilDubs[i]);
      }
    }
    return out;
  }, [malayalamDubs, tamilDubs]);

  const filteredGrid = useMemo(() => {
    return allDubbed.filter((m) => {
      if (langFilter === "ml" && !isMalayalamTeluguDub(m)) return false;
      if (langFilter === "ta" && !isTamilTeluguDub(m)) return false;
      if (moodFilter !== "ALL") {
        const moods = (m.moods || []).map((x) => x.toLowerCase());
        const genres = (m.genres || []).map((x) => x.toLowerCase());
        if (!moods.includes(moodFilter) && !genres.some((g) => g.includes(moodFilter))) {
          return false;
        }
      }
      if (ottFilter !== "ALL" && !matchPlatformFilter(m.platforms, ottFilter)) return false;
      return true;
    });
  }, [allDubbed, langFilter, moodFilter, ottFilter]);

  return (
    <div id="section-telugu_dubbed" className="ht-view-enter">
      {/* Editorial Hub Header */}
      <div className="mb-7 rounded-[20px] border border-white/[0.08] bg-[#181818] p-5 sm:p-7">
        <p className="text-xs font-semibold uppercase tracking-wider text-[#E50914]">
          South Cinema in Telugu Audio
        </p>
        <h1 className="ht-hero-title mt-1.5 font-bold text-white">
          Malayalam &amp; Tamil Dubbed in Telugu
        </h1>
        <p className="mt-2 max-w-[65ch] text-sm text-[#B3B3B3] sm:text-[15px]">
          Acclaimed Malayalam thrillers, feel-good dramas, and Tamil blockbusters streaming with Telugu audio across Indian OTT apps.
        </p>

        {/* Inline Apple Segmented Language Filter */}
        <div
          data-rail-id="dubbed-lang-filter"
          className="mt-5 flex flex-wrap items-center gap-2"
          role="tablist"
          aria-label="Filter dubbed original language"
        >
          {[
            { key: "all" as const, label: `All Dubbed (${allDubbed.length})` },
            { key: "ml" as const, label: `Malayalam → Telugu (${malayalamDubs.length})` },
            { key: "ta" as const, label: `Tamil → Telugu (${tamilDubs.length})` },
          ].map((opt) => {
            const active = langFilter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                role="tab"
                data-rail-item="true"
                aria-selected={active}
                onClick={() => startTransition(() => setLangFilter(opt.key))}
                className={`min-h-[42px] whitespace-nowrap rounded-xl px-4 text-sm font-semibold transition-colors active:scale-[0.97] ${
                  active
                    ? "bg-[#E50914] text-white"
                    : "bg-[#232323] text-[#B3B3B3] hover:bg-[#2D2D2D] hover:text-white"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Mood & Pinned OTT Filters */}
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          {MOOD_FILTERS.map((mood) => (
            <button
              key={mood.key}
              type="button"
              onClick={() => startTransition(() => setMoodFilter(mood.key))}
              className={`min-h-[36px] whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition-colors ${
                moodFilter === mood.key
                  ? "bg-white text-black"
                  : "bg-white/[0.06] text-[#B3B3B3] hover:text-white"
              }`}
            >
              {mood.label}
            </button>
          ))}
          <span aria-hidden="true" className="mx-1 hidden text-white/20 sm:inline">|</span>
          <button
            type="button"
            onClick={() => startTransition(() => setOttFilter("ALL"))}
            className={`min-h-[36px] whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition-colors ${
              ottFilter === "ALL"
                ? "bg-white text-black"
                : "bg-white/[0.06] text-[#B3B3B3] hover:text-white"
            }`}
          >
            All OTTs
          </button>
          {pinnedOtts.slice(0, 6).map((ott) => (
            <button
              key={ott}
              type="button"
              onClick={() => startTransition(() => setOttFilter(ott))}
              className={`min-h-[36px] whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition-colors ${
                ottFilter === ott
                  ? "bg-white text-black"
                  : "bg-white/[0.06] text-[#B3B3B3] hover:text-white"
              }`}
            >
              {ott}
            </button>
          ))}
        </div>
      </div>

      {/* Filtered Dubbed Poster Grid */}
      <section aria-label="Filtered Telugu-dubbed movies">
        <div className="mb-4 flex items-baseline justify-between">
          <h2 className="ht-section-title font-semibold text-white">
            {langFilter === "ml"
              ? "Malayalam Movies Dubbed in Telugu"
              : langFilter === "ta"
                ? "Tamil Movies Dubbed in Telugu"
                : "All Malayalam & Tamil Dubbed in Telugu"}
          </h2>
          <span className="ht-tabular text-xs font-medium text-[#8C8C8C]">
            {filteredGrid.length} {filteredGrid.length === 1 ? "title" : "titles"}
          </span>
        </div>

        {filteredGrid.length === 0 ? (
          <div className="rounded-2xl border border-white/[0.08] bg-[#181818] p-8 text-center">
            <p className="text-sm text-[#B3B3B3]">
              No Telugu-dubbed titles match the selected Mood and OTT filters.
            </p>
            <button
              type="button"
              onClick={() => {
                setLangFilter("all");
                setMoodFilter("ALL");
                setOttFilter("ALL");
              }}
              className="mt-4 min-h-[44px] rounded-xl bg-[#E50914] px-5 text-sm font-semibold text-white hover:bg-[#F40612]"
            >
              Reset Dubbed Filters
            </button>
          </div>
        ) : (
          <div
            id="rail-dubbed-hub-grid"
            data-rail-id="dubbed-hub-grid"
            className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
          >
            {filteredGrid.map((mv, idx) => (
              <MovieCard
                key={mv.id}
                movie={mv}
                fluidWidth
                derived={derivedIndex.get(mv.id)}
                inWatchlist={watchlistIds.has(mv.id)}
                preferredPlatform={ottFilter === "ALL" ? undefined : ottFilter}
                userRating={ratings[String(mv.id)]}
                onOpen={(m) => onOpenMovie(m, idx)}
                onQuickToggleWatchlist={onQuickToggleWatchlist}
                onDismiss={onDismissMovie}
                onFocusStart={onFocusStart ? (mid) => onFocusStart(mid, idx) : undefined}
                onFocusEnd={onFocusEnd}
              />
            ))}
          </div>
        )}
      </section>

      {/* Spotlight Rails */}
      <MovieRail
        id="section-dubbed-malayalam-spotlight"
        railId="rail-dubbed_ml_spotlight"
        title="Malayalam → Telugu Spotlight"
        subtitle="Top-rated Malayalam thrillers, mysteries & dramas with Telugu audio"
        movies={malayalamDubs}
        derivedIndex={derivedIndex}
        watchlistIds={watchlistIds}
        ratings={ratings}
        onOpenMovie={onOpenMovie}
        onQuickToggleWatchlist={onQuickToggleWatchlist}
        onDismissMovie={onDismissMovie}
        onFocusStart={onFocusStart}
        onFocusEnd={onFocusEnd}
      />

      <MovieRail
        id="section-dubbed-tamil-spotlight"
        railId="rail-dubbed_ta_spotlight"
        title="Tamil → Telugu Blockbusters"
        subtitle="Iconic Tamil entertainers & thrillers dubbed in Telugu"
        movies={tamilDubs}
        derivedIndex={derivedIndex}
        watchlistIds={watchlistIds}
        ratings={ratings}
        onOpenMovie={onOpenMovie}
        onQuickToggleWatchlist={onQuickToggleWatchlist}
        onDismissMovie={onDismissMovie}
        onFocusStart={onFocusStart}
        onFocusEnd={onFocusEnd}
      />

      <MovieRail
        id="section-underrated-south-gems"
        railId="rail-underrated_gems"
        title="Underrated South Gems"
        subtitle="Hidden Telugu, Malayalam & Tamil favorites worth discovering"
        movies={underratedGems}
        derivedIndex={derivedIndex}
        watchlistIds={watchlistIds}
        ratings={ratings}
        onOpenMovie={onOpenMovie}
        onQuickToggleWatchlist={onQuickToggleWatchlist}
        onDismissMovie={onDismissMovie}
        onFocusStart={onFocusStart}
        onFocusEnd={onFocusEnd}
      />
    </div>
  );
}
