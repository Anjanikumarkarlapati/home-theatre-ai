"use client";

import React, { useEffect, useRef, useState } from "react";
import { OttLogo } from "@/components/OttLogo";
import { isSafeHttpsUrl } from "@/lib/ottPlatforms";
import { INDIAN_OTT_UNAVAILABLE_MSG } from "@/lib/outlierDetector";
import type { SmartSearchResult } from "@/lib/smartSearch";
import type { Movie } from "@/lib/types";

interface SmartSearchBoxProps {
  id: string;
  value: string;
  placeholder?: string;
  searchResult: SmartSearchResult;
  onChange: (value: string) => void;
  onSelectMovie: (movie: Movie, source: "search_direct" | "search_nearby", pos: number) => void;
  dropdownAlign?: "left" | "full";
}

export function SmartSearchBox({
  id,
  value,
  placeholder = "Search title, actor, director, mood, year...",
  searchResult,
  onChange,
  onSelectMovie,
  dropdownAlign = "left",
}: SmartSearchBoxProps) {
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);

  const topDirect = searchResult.directMatches.slice(0, 4);
  const topNearby = searchResult.nearbyMovies.slice(0, 4);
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
          className="min-h-[44px] w-full rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] py-2 pl-3 pr-9 text-sm text-[#f0ebe1] placeholder:text-[#8f877b] focus:border-[#e66c49] focus:outline-none"
        />
        {value.length > 0 && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => {
              onChange("");
              setOpen(false);
            }}
            className="absolute right-1.5 flex h-8 w-8 items-center justify-center rounded-lg text-sm font-bold text-[#8f877b] hover:bg-[#1b1916] hover:text-[#f0ebe1]"
          >
            ×
          </button>
        )}
      </div>

      {showDropdown && (
        <div
          id={`${id}-listbox`}
          role="listbox"
          className={`absolute top-full z-50 mt-1.5 max-h-[70vh] overflow-y-auto rounded-2xl border border-[#f0ebe1]/20 bg-[#181613] p-2 shadow-2xl ht-rail-scroll ${
            dropdownAlign === "full"
              ? "left-0 right-0 w-full"
              : "left-0 w-[min(360px,calc(100vw-2rem))]"
          }`}
        >
          {searchResult.didYouMean && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[#c9a461]/30 bg-[#1b1916] px-2.5 py-1.5 text-xs">
              <span className="text-[#b5ada0]">Did you mean</span>
              <button
                type="button"
                onClick={() => onChange(searchResult.didYouMean!)}
                className="font-semibold text-[#c9a461] underline decoration-[#c9a461]/50 underline-offset-2 hover:text-[#f0ebe1]"
              >
                {searchResult.didYouMean}
              </button>
            </div>
          )}

          {topDirect.length > 0 && (
            <div className="mb-2">
              <div className="mb-1 flex items-center justify-between px-2 text-[10px] font-semibold uppercase tracking-widest text-[#8f877b]">
                <span>Best Matches</span>
                <span className="tabular-nums text-[#b5ada0]">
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
                        isActive ? "bg-[#25221d] ring-1 ring-[#e66c49]" : "hover:bg-[#1b1916]"
                      }`}
                    >
                      {isSafeHttpsUrl(hit.movie.poster_url) ? (
                        <img
                          src={hit.movie.poster_url.trim()}
                          alt=""
                          className="h-12 w-8 shrink-0 rounded-md object-cover bg-[#131210]"
                        />
                      ) : (
                        <div className="flex h-12 w-8 shrink-0 items-center justify-center rounded-md bg-[#131210] text-[10px] text-[#8f877b]">
                          Film
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-xs font-semibold text-[#f0ebe1]">
                            {hit.movie.title}
                          </span>
                          <span className="shrink-0 text-[10px] font-semibold tabular-nums text-[#c9a461]">
                            {hit.movie.year}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-[#b5ada0]">
                          {hit.matchReason}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5">
                          {hit.availableInIndia && hit.primaryOtt ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[#63b58b]">
                              <OttLogo platform={hit.primaryOtt} size={13} />
                              <span>{hit.primaryOtt}</span>
                            </span>
                          ) : (
                            <span
                              data-ott-unavailable="true"
                              className="truncate text-[10px] font-medium text-[#e66c49]"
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
              <div className="mb-1 flex items-center justify-between border-t border-[#f0ebe1]/10 px-2 pt-2 text-[10px] font-semibold uppercase tracking-widest text-[#63b58b]">
                <span>Nearby Movies Detected</span>
                <span className="text-[10px] font-normal normal-case text-[#8f877b]">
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
                        isActive ? "bg-[#25221d] ring-1 ring-[#63b58b]" : "hover:bg-[#1b1916]"
                      }`}
                    >
                      {isSafeHttpsUrl(near.movie.poster_url) ? (
                        <img
                          src={near.movie.poster_url.trim()}
                          alt=""
                          className="h-12 w-8 shrink-0 rounded-md object-cover bg-[#131210]"
                        />
                      ) : (
                        <div className="flex h-12 w-8 shrink-0 items-center justify-center rounded-md bg-[#131210] text-[10px] text-[#8f877b]">
                          Film
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-xs font-semibold text-[#f0ebe1]">
                            {near.movie.title}
                          </span>
                          <span className="shrink-0 text-[10px] font-semibold tabular-nums text-[#8f877b]">
                            {near.movie.year}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-[#b5ada0]">
                          {near.nearbyReason}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5">
                          {near.availableInIndia && near.primaryOtt ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[#63b58b]">
                              <OttLogo platform={near.primaryOtt} size={13} />
                              <span>{near.primaryOtt}</span>
                            </span>
                          ) : (
                            <span
                              data-ott-unavailable="true"
                              className="truncate text-[10px] font-medium text-[#e66c49]"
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
