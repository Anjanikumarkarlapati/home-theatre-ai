"use client";

import React, { useState } from "react";
import { OttLogo } from "@/components/OttLogo";
import { PWAInstallButton } from "@/components/PWAInstallButton";
import { SmartSearchBox } from "@/components/SmartSearchBox";
import { withBasePath } from "@/lib/apiClient";
import type { DeviceProfile, TvOverrideMode } from "@/lib/deviceProfile";
import { FILTER_PLATFORMS } from "@/lib/ottPlatforms";
import type { SmartSearchResult } from "@/lib/smartSearch";
import type { MenuItem, Movie, Profile } from "@/lib/types";

interface SidebarNavProps {
  activeProfile: Profile;
  deviceProfile: DeviceProfile;
  activeMood: string;
  activePlatform: string;
  activeLang: "all" | "te" | "hi" | "en";
  activeDestination: "home" | "search" | "list" | "profile";
  menu: MenuItem[];
  searchQuery: string;
  searchResult: SmartSearchResult;
  easyMode: boolean;
  tvOverride: TvOverrideMode;
  isListeningVoice: boolean;
  onMoodChange: (mood: string) => void;
  onPlatformChange: (plat: string) => void;
  onLangChange: (lang: "all" | "te" | "hi" | "en") => void;
  onSearchChange: (q: string) => void;
  onSelectSearchMovie: (movie: Movie, source: "search_direct" | "search_nearby", pos: number) => void;
  onVoiceSearch: () => void;
  onNavigate: (destination: "home" | "search" | "list" | "profile") => void;
  onOpenPairPhone: () => void;
  onOpenPlus: () => void;
  onToggleEasyMode: () => void;
  onToggleTvMode: () => void;
  onLockSwitch: () => void;
  onDiceRoll: () => void;
}

const LANGS: Array<{ key: "all" | "te" | "hi" | "en"; label: string }> = [
  { key: "te", label: "Telugu" },
  { key: "hi", label: "Hindi" },
  { key: "en", label: "English" },
  { key: "all", label: "All" },
];

export function SidebarNav({
  activeProfile,
  deviceProfile,
  activeMood,
  activePlatform,
  activeLang,
  activeDestination,
  menu,
  searchQuery,
  searchResult,
  easyMode,
  tvOverride,
  isListeningVoice,
  onMoodChange,
  onPlatformChange,
  onLangChange,
  onSearchChange,
  onSelectSearchMovie,
  onVoiceSearch,
  onNavigate,
  onOpenPairPhone,
  onOpenPlus,
  onToggleEasyMode,
  onToggleTvMode,
  onLockSwitch,
  onDiceRoll,
}: SidebarNavProps) {
  // Tablet/Foldable (768px-1023px) defaults to compact 68px icon rail, expandable to 248px
  const [tabletExpanded, setTabletExpanded] = useState(false);
  const isTv = deviceProfile.isTv;

  return (
    <aside
      id="ht-sidebar"
      aria-label="Primary Navigation"
      data-expanded={tabletExpanded ? "true" : "false"}
      className={`hidden shrink-0 flex-col border-r border-[#f0ebe1]/10 bg-[#141210] transition-[width] duration-150 md:sticky md:top-0 md:flex md:h-screen ${
        tabletExpanded ? "md:w-[248px]" : "md:w-[68px]"
      } ${isTv ? "lg:w-[264px]" : "lg:w-[248px]"}`}
    >
      {/* Brand header + Tablet expand toggle */}
      <div className="flex items-center justify-between gap-2 border-b border-[#f0ebe1]/10 px-3 py-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <img
            src={withBasePath("/logo.svg")}
            alt="Home Theatre AI"
            className="h-9 w-9 shrink-0 rounded-lg border border-[#f0ebe1]/15 bg-[#1b1916] p-0.5"
          />
          <div className={`min-w-0 ${tabletExpanded ? "block" : "hidden lg:block"}`}>
            <div className="truncate text-sm font-bold tracking-tight text-[#f0ebe1]">
              Home Theatre AI
            </div>
            <div className="truncate text-xs text-[#8f877b]">
              {isTv ? "10-Foot Cinema Hub" : "Matinee Hub"}
            </div>
          </div>
        </div>
        <button
          type="button"
          id="ht-rail-toggle"
          aria-expanded={tabletExpanded}
          aria-label={tabletExpanded ? "Collapse sidebar" : "Expand sidebar"}
          onClick={() => setTabletExpanded((v) => !v)}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#f0ebe1]/15 bg-[#1b1916] text-sm font-bold text-[#f0ebe1] hover:border-[#e66c49] lg:hidden"
        >
          {tabletExpanded ? "‹" : "›"}
        </button>
      </div>

      {/* Compact Tablet Icon Rail (visible only when collapsed on 768-1023px) */}
      {!tabletExpanded && (
        <div className="flex flex-1 flex-col items-center gap-2.5 overflow-y-auto py-3 lg:hidden ht-rail-scroll">
          <button type="button" title="Home" aria-label="Home" onClick={() => onNavigate("home")} className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#f0ebe1]/12 bg-[#1b1916] text-[#f0ebe1] hover:border-[#e66c49]">⌂</button>
          <button
            type="button"
            title="Search"
            aria-label="Search"
            onClick={() => onNavigate("search")}
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#f0ebe1]/12 bg-[#1b1916] text-[#f0ebe1] hover:border-[#e66c49]"
          >
            <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
              <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.8" />
              <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
          <button type="button" title="My List" aria-label="My List" onClick={() => onNavigate("list")} className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#f0ebe1]/12 bg-[#1b1916] text-[#f0ebe1] hover:border-[#e66c49]">▤</button>
          <button
            type="button"
            title={isTv ? "Phone Mic Remote" : "Voice Search"}
            aria-label={isTv ? "Phone Mic Remote" : "Voice Search"}
            onClick={onVoiceSearch}
            className={`flex h-11 w-11 items-center justify-center rounded-xl border transition-colors ${
              isListeningVoice
                ? "border-[#e66c49] bg-[#e66c49] text-[#0e0d0b]"
                : "border-[#f0ebe1]/12 bg-[#1b1916] text-[#f0ebe1] hover:border-[#e66c49]"
            }`}
          >
            <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
              <rect x="7.5" y="3" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
              <path d="M4.8 9.8a5.2 5.2 0 0 0 10.4 0M10 15v2.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
          <button
            type="button"
            title="Roll Tonight"
            aria-label="Roll Tonight random pick"
            onClick={onDiceRoll}
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#f0ebe1]/12 bg-[#1b1916] text-[#c9a461] hover:border-[#c9a461]"
          >
            <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
              <rect x="3.5" y="3.5" width="13" height="13" rx="3" stroke="currentColor" strokeWidth="1.7" />
              <circle cx="7.5" cy="7.5" r="1.1" fill="currentColor" />
              <circle cx="12.5" cy="12.5" r="1.1" fill="currentColor" />
              <circle cx="10" cy="10" r="1.1" fill="currentColor" />
            </svg>
          </button>
          <button
            type="button"
            title="Profile & Data"
            aria-label="Open profile and data"
            onClick={() => onNavigate("profile")}
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#f0ebe1]/12 bg-[#1b1916] text-xs font-bold text-[#c9a461] hover:border-[#c9a461]"
          >
            {activeProfile.name.charAt(0).toUpperCase()}
          </button>
          <div className="mt-auto">
            <button
              type="button"
              title="Lock or Switch Profile"
              aria-label="Lock or Switch Profile"
              onClick={onLockSwitch}
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#f0ebe1]/15 bg-[#25221d] text-[#b5ada0] hover:border-[#e66c49] hover:text-[#f0ebe1]"
            >
              <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
                <rect x="4.5" y="9" width="11" height="8" rx="2" stroke="currentColor" strokeWidth="1.7" />
                <path d="M7 9V6.5a3 3 0 0 1 6 0V9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>
      )}

      {/* Full Expanded Navigation (always shown on lg+, or on md when tabletExpanded) */}
      <div
        className={`flex-1 flex-col overflow-hidden ${
          tabletExpanded ? "flex" : "hidden lg:flex"
        }`}
      >
        <div className="flex-1 overflow-y-auto px-3 py-3 ht-rail-scroll">
          <nav aria-label="Primary destinations" className="mb-5 grid gap-1">
            {([
              ["home", "Home", "⌂"],
              ["search", "Search", "⌕"],
              ["list", "My List", "▤"],
            ] as const).map(([destination, label, icon]) => (
              <button
                key={destination}
                type="button"
                aria-current={activeDestination === destination ? "page" : undefined}
                onClick={() => onNavigate(destination)}
                className={`flex min-h-[44px] items-center gap-3 rounded-lg border-l-2 px-3 text-left text-sm font-semibold transition-colors ${
                  activeDestination === destination
                    ? "border-[#e66c49] bg-[#1b1916] text-[#f0ebe1]"
                    : "border-transparent text-[#b5ada0] hover:bg-[#1b1916] hover:text-[#f0ebe1]"
                }`}
              >
                <span aria-hidden="true" className="w-5 text-center text-lg text-[#c9a461]">{icon}</span>
                {label}
              </button>
            ))}
            <button
              type="button"
              aria-current={activeDestination === "profile" ? "page" : undefined}
              onClick={() => onNavigate("profile")}
              className={`flex min-h-[44px] items-center gap-3 rounded-lg border-l-2 px-3 text-left text-sm font-semibold transition-colors ${
                activeDestination === "profile"
                  ? "border-[#e66c49] bg-[#1b1916] text-[#f0ebe1]"
                  : "border-transparent text-[#b5ada0] hover:bg-[#1b1916] hover:text-[#f0ebe1]"
              }`}
            >
              <span aria-hidden="true" className="w-5 text-center text-lg text-[#c9a461]">◉</span>
              Profile
            </button>
          </nav>
          {/* Find */}
          <section className="mb-6">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="text-xs font-medium text-[#8f877b]">
                Find
              </span>
              <kbd className="hidden rounded border border-[#f0ebe1]/15 bg-[#0e0d0b] px-1.5 py-0.5 font-mono text-xs font-medium text-[#8f877b] pointer-fine:inline-flex">
                /
              </kbd>
            </div>
            <SmartSearchBox
              id="ht-sidebar-search"
              value={searchQuery}
              placeholder="Search title, actor, mood"
              searchResult={searchResult}
              onChange={onSearchChange}
              onSelectMovie={onSelectSearchMovie}
            />
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                id="ht-sidebar-voice-btn"
                onClick={onVoiceSearch}
                className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors ${
                  isListeningVoice
                    ? "border-[#e66c49] bg-[#e66c49] text-[#0e0d0b]"
                    : "border-[#f0ebe1]/15 bg-[#1b1916] text-[#f0ebe1] hover:border-[#e66c49]"
                }`}
              >
                <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
                  <rect x="7.5" y="3" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
                  <path d="M4.8 9.8a5.2 5.2 0 0 0 10.4 0M10 15v2.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
                <span className="truncate">
                  {isListeningVoice ? "Listening" : isTv ? "Phone mic" : "Voice mic"}
                </span>
              </button>
              <button
                type="button"
                id="ht-dice-btn"
                onClick={onDiceRoll}
                className="min-h-[44px] rounded-lg border border-[#f0ebe1]/15 bg-[#1b1916] px-2 text-xs font-medium text-[#c9a461] transition-colors hover:border-[#c9a461]"
              >
                Roll tonight
              </button>
            </div>
          </section>

          {/* Languages */}
          <section className="mb-6">
            <div className="mb-2 px-1 text-xs font-medium text-[#8f877b]">
              Language
            </div>
            <div className="grid grid-cols-2 gap-2">
              {LANGS.map((l) => (
                <button
                  key={l.key}
                  type="button"
                  aria-pressed={activeLang === l.key}
                  onClick={() => onLangChange(l.key)}
                  className={`min-h-[40px] rounded-lg px-2 text-xs font-semibold transition-colors ${
                    activeLang === l.key
                      ? "bg-[#e66c49] text-[#0e0d0b]"
                      : "border border-[#f0ebe1]/10 bg-[#1b1916] text-[#b5ada0] hover:text-[#f0ebe1]"
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>
          </section>

          {/* Moods */}
          <section className="mb-4">
            <div className="mb-2 px-1 text-xs font-medium text-[#8f877b]">
              Moods
            </div>
            <div className="flex flex-col gap-1">
              {menu.slice(0, 11).map((item, idx) => (
                <button
                  key={item.key}
                  type="button"
                  data-mood-btn={item.key}
                  aria-pressed={activeMood === item.key}
                  onClick={() => onMoodChange(item.key)}
                  className={`flex min-h-[40px] items-center justify-between gap-2 rounded-lg px-2.5 text-left text-xs font-medium transition-colors ${
                    activeMood === item.key
                      ? "bg-[#25221d] text-[#f0ebe1] ring-1 ring-[#e66c49]"
                      : "text-[#b5ada0] hover:bg-[#1b1916] hover:text-[#f0ebe1]"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: item.color || "#c9a461" }}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {isTv && idx < 9 && (
                    <span className="text-xs font-semibold text-[#8f877b]">{idx + 1}</span>
                  )}
                </button>
              ))}
            </div>
          </section>

          {/* OTT Platforms with crisp SVG Brand Logos */}
          <section className="mb-4">
            <div className="mb-2 px-1 text-xs font-medium text-[#8f877b]">
              Streaming Apps
            </div>
            <div className="flex flex-wrap gap-1.5">
              {FILTER_PLATFORMS.map((plat) => {
                const active = activePlatform === plat;
                return (
                  <button
                    key={plat}
                    type="button"
                    data-filter-plat={plat}
                    aria-pressed={active}
                    onClick={() => onPlatformChange(plat)}
                    className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                      active
                        ? "bg-[#e66c49] text-[#0e0d0b]"
                        : "border border-[#f0ebe1]/12 bg-[#1b1916] text-[#b5ada0] hover:border-[#f0ebe1]/30 hover:text-[#f0ebe1]"
                    }`}
                  >
                    {plat !== "ALL" && <OttLogo platform={plat} size={15} />}
                    <span>{plat === "ALL" ? "All OTT" : plat}</span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {/* Tools / Profile Footer */}
        <div className="border-t border-[#f0ebe1]/10 p-3">
          <PWAInstallButton className="mb-2 w-full" />
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={onOpenPlus}
              className="min-h-[40px] rounded-lg border border-[#f0ebe1]/15 bg-[#1b1916] px-2 text-xs font-medium text-[#f0ebe1] hover:border-[#c9a461]"
            >
              + Add / Data
            </button>
            <button
              type="button"
              onClick={onOpenPairPhone}
              className="min-h-[40px] rounded-lg border border-[#f0ebe1]/15 bg-[#1b1916] px-2 text-xs font-medium text-[#f0ebe1] hover:border-[#63b58b]"
            >
              Pair Remote
            </button>
          </div>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={onToggleEasyMode}
              className={`min-h-[38px] rounded-lg border px-2 text-xs font-medium ${
                easyMode
                  ? "border-[#c9a461] bg-[#c9a461]/15 text-[#c9a461]"
                  : "border-[#f0ebe1]/10 bg-[#1b1916] text-[#b5ada0]"
              }`}
            >
              Easy: {easyMode ? "On" : "Off"}
            </button>
            <button
              type="button"
              id="ht-tv-mode-btn"
              title={
                deviceProfile.autoDetectedTv && tvOverride === "auto"
                  ? `Auto-detected ${deviceProfile.label} (${deviceProfile.tvDetectionSource})`
                  : "Toggle 10-Foot Smart TV Mode"
              }
              onClick={onToggleTvMode}
              className={`min-h-[38px] truncate rounded-lg border px-2 text-xs font-medium ${
                isTv
                  ? "border-[#63b58b] bg-[#63b58b]/15 text-[#63b58b]"
                  : "border-[#f0ebe1]/10 bg-[#1b1916] text-[#b5ada0]"
              }`}
            >
              {tvOverride === "auto" && deviceProfile.autoDetectedTv
                ? "TV: Auto"
                : isTv
                  ? "TV Mode: On"
                  : "TV Mode: Off"}
            </button>
          </div>
          <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-[#1b1916] px-2.5 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#25221d] text-xs font-bold text-[#c9a461]">
                {activeProfile.name.charAt(0).toUpperCase()}
              </span>
              <span className="truncate text-xs font-semibold text-[#f0ebe1]">
                {activeProfile.name}
              </span>
            </div>
            <button
              type="button"
              id="ht-lock-switch-btn"
              onClick={onLockSwitch}
              className="min-h-[36px] shrink-0 rounded-lg border border-[#f0ebe1]/15 bg-[#25221d] px-2.5 text-xs font-medium text-[#b5ada0] hover:border-[#e66c49] hover:text-[#f0ebe1]"
            >
              Lock / Switch
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
