"use client";

import React, { useEffect, useRef, useState } from "react";
import { OttLogo } from "@/components/OttLogo";
import { filterOutDislikedMovies } from "@/lib/nlg";
import type { NlgUserSignals } from "@/lib/nlpTypes";
import { isSafeHttpsUrl } from "@/lib/ottPlatforms";
import { INDIAN_OTT_UNAVAILABLE_MSG } from "@/lib/outlierDetector";
import type { SmartSearchResult } from "@/lib/smartSearch";
import type { Movie } from "@/lib/types";

interface SmartSearchBoxProps {
  id: string;
  value: string;
  placeholder?: string;
  searchResult: SmartSearchResult;
  userSignals?: NlgUserSignals | null;
  onChange: (value: string) => void;
  onSelectMovie: (movie: Movie, source: "search_direct" | "search_nearby", pos: number) => void;
  dropdownAlign?: "left" | "full";
}

export function SmartSearchBox({
  id,
  value,
  placeholder = "Search title, actor, director, mood, year...",
  searchResult,
  userSignals = null,
  onChange,
  onSelectMovie,
  dropdownAlign = "left",
}: SmartSearchBoxProps) {
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);

  const topDirect = filterOutDislikedMovies(
    searchResult.directMatches.map((d) => ({ id: d.movie.id, title: d.movie.title, hit: d })),
    userSignals
  )
    .map((x) => x.hit)
    .slice(0, 4);
  const topNearby = filterOutDislikedMovies(
    searchResult.nearbyMovies.map((n) => ({ id: n.movie.id, title: n.movie.title, near: n })),
    userSignals
  )
    .map((x) => x.near)
    .slice(0, 4);
  const flatItems: Array<{ movie: Movie; source: "search_direct" | "search_nearby"; pos: number }> = [
    ...topDirect.map((d, i) => ({ movie: d.movie, source: "search_direct" as const, pos: i })),
    ...topNearby.map((n, i) => ({ movie: n.movie, source: "search_nearby" as const, pos: i })),
  ];

  const hasQuery = value.trim().length >= 2;
  const showDropdown = open && hasQuery && (flatItems.length > 0 || Boolean(searchResult.didYouMean));

  useEffect(() => {
    setActiveIdx(-1);
  }, [value]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown, { passive: true });
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
    };
  }, [open]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showDropdown) {
      if (e.key === "Escape") {
        setOpen(false);
        (e.target as HTMLInputElement).blur();
      }
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((prev) => (prev + 1) % flatItems.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((prev) => (prev <= 0 ? flatItems.length - 1 : prev - 1));
    } else if (e.key === "Enter" && activeIdx >= 0 && flatItems[activeIdx]) {
      e.preventDefault();
      const chosen = flatItems[activeIdx];
      onSelectMovie(chosen.movie, chosen.source, chosen.pos);
      setOpen(false);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      (e.target as HTMLInputElement).blur();
    }
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <div className="relative flex items-center">
        <input
          id={id}
          type="search"
          role="combobox"
          aria-expanded={showDropdown}
          aria-controls={`${id}-listbox`}
          aria-autocomplete="list"
          value={value}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label="Search movies, actors, directors, moods, or nearby titles"
          className="min-h-[44px] w-full rounded-xl border border-[#FFFFFF]/15 bg-[#141414] py-2 pl-3 pr-12 text-sm text-[#FFFFFF] placeholder:text-[#8C8C8C] focus:border-white/40 focus:outline-none"
        />
        {value.length > 0 && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => {
              onChange("");
              setOpen(false);
            }}
            className="absolute right-0.5 flex h-11 w-11 items-center justify-center rounded-lg text-sm font-bold text-[#8C8C8C] hover:bg-[#181818] hover:text-[#FFFFFF]"
          >
            ×
          </button>
        )}
      </div>

      {showDropdown && (
        <div
          id={`${id}-listbox`}
          role="listbox"
          className={`absolute top-full z-50 mt-1.5 max-h-[70vh] overflow-y-auto rounded-2xl border border-[#FFFFFF]/20 bg-[#181818] p-2 shadow-2xl ht-rail-scroll ${
            dropdownAlign === "full"
              ? "left-0 right-0 w-full"
              : "left-0 w-[min(360px,calc(100vw-2rem))]"
          }`}
        >
          {searchResult.didYouMean && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[#F5C518]/30 bg-[#181818] px-2.5 py-1.5 text-xs">
              <span className="text-[#B3B3B3]">Did you mean</span>
              <button
                type="button"
                onClick={() => onChange(searchResult.didYouMean!)}
                className="font-semibold text-[#F5C518] underline decoration-[#F5C518]/50 underline-offset-2 hover:text-[#FFFFFF]"
              >
                {searchResult.didYouMean}
              </button>
            </div>
          )}

          {topDirect.length > 0 && (
            <div className="mb-2">
              <div className="mb-1 flex items-center justify-between px-2 text-xs font-semibold text-[#8C8C8C]">
                <span>Best matches</span>
                <span className="tabular-nums text-[#B3B3B3]">
                  {searchResult.totalDirectCount} found
                </span>
              </div>
              <div className="space-y-1">
                {topDirect.map((hit, idx) => {
                  const isActive = activeIdx === idx;
                  return (
                    <button
                      key={`direct-${hit.movie.id}`}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => {
                        onSelectMovie(hit.movie, "search_direct", idx);
                        setOpen(false);
                      }}
                      className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors ${
                        isActive ? "bg-[#232323] ring-1 ring-white/40" : "hover:bg-[#181818]"
                      }`}
                    >
                      {isSafeHttpsUrl(hit.movie.poster_url) ? (
                        <img
                          src={hit.movie.poster_url.trim()}
                          alt=""
                          width={32}
                          height={48}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="h-12 w-8 shrink-0 rounded-md object-cover bg-[#141414]"
                        />
                      ) : (
                        <div className="flex h-12 w-8 shrink-0 items-center justify-center rounded-md bg-[#141414] text-xs text-[#8C8C8C]">
                          Film
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-xs font-semibold text-[#FFFFFF]">
                            {hit.movie.title}
                          </span>
                          <span className="shrink-0 text-xs font-semibold tabular-nums text-[#F5C518]">
                            {hit.movie.year}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-xs text-[#B3B3B3]">
                          {hit.matchReason}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5">
                          {hit.availableInIndia && hit.primaryOtt ? (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-[#46D369]">
                              <OttLogo platform={hit.primaryOtt} size={13} />
                              <span>{hit.primaryOtt}</span>
                            </span>
                          ) : (
                            <span
                              data-ott-unavailable="true"
                              className="truncate text-xs font-medium text-[#E6B84C]"
                            >
                              {INDIAN_OTT_UNAVAILABLE_MSG}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {topNearby.length > 0 && (
            <div>
              <div className="mb-1 flex items-center justify-between border-t border-white/[0.08] px-2 pt-2 text-xs font-semibold text-[#46D369]">
                <span>Nearby movies</span>
                <span className="text-xs font-normal text-[#8C8C8C]">
                  Similar vibe &amp; cast
                </span>
              </div>
              <div className="space-y-1">
                {topNearby.map((near, idx) => {
                  const flatIndex = topDirect.length + idx;
                  const isActive = activeIdx === flatIndex;
                  return (
                    <button
                      key={`nearby-${near.movie.id}`}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onMouseEnter={() => setActiveIdx(flatIndex)}
                      onClick={() => {
                        onSelectMovie(near.movie, "search_nearby", idx);
                        setOpen(false);
                      }}
                      className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors ${
                        isActive ? "bg-[#232323] ring-1 ring-[#46D369]" : "hover:bg-[#181818]"
                      }`}
                    >
                      {isSafeHttpsUrl(near.movie.poster_url) ? (
                        <img
                          src={near.movie.poster_url.trim()}
                          alt=""
                          width={32}
                          height={48}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="h-12 w-8 shrink-0 rounded-md object-cover bg-[#141414]"
                        />
                      ) : (
                        <div className="flex h-12 w-8 shrink-0 items-center justify-center rounded-md bg-[#141414] text-xs text-[#8C8C8C]">
                          Film
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-xs font-semibold text-[#FFFFFF]">
                            {near.movie.title}
                          </span>
                          <span className="shrink-0 text-xs font-semibold tabular-nums text-[#8C8C8C]">
                            {near.movie.year}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-xs text-[#B3B3B3]">
                          {near.nearbyReason}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5">
                          {near.availableInIndia && near.primaryOtt ? (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-[#46D369]">
                              <OttLogo platform={near.primaryOtt} size={13} />
                              <span>{near.primaryOtt}</span>
                            </span>
                          ) : (
                            <span
                              data-ott-unavailable="true"
                              className="truncate text-xs font-medium text-[#E6B84C]"
                            >
                              {INDIAN_OTT_UNAVAILABLE_MSG}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
