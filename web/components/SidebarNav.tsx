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
  activeDestination: "home" | "search" | "similar" | "list" | "profile";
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
  onNavigate: (destination: "home" | "search" | "similar" | "list" | "profile") => void;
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

function NavIcon({ kind, active }: { kind: "home" | "search" | "similar" | "list" | "profile"; active: boolean }) {
  const cls = `h-5 w-5 shrink-0 ${active ? "text-[#E6B84C]" : "text-[#B3B3B3]"}`;
  switch (kind) {
    case "home":
      return (
        <svg viewBox="0 0 20 20" fill={active ? "currentColor" : "none"} className={cls} aria-hidden="true">
          <path
            d="M3.5 9.2 10 3.8l6.5 5.4v6.6a1 1 0 0 1-1 1h-3.8v-4.3H8.3v4.3H4.5a1 1 0 0 1-1-1V9.2Z"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "search":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={cls} aria-hidden="true">
          <circle cx="9" cy="9" r="5.3" stroke="currentColor" strokeWidth={active ? "2.1" : "1.7"} />
          <path d="m13.2 13.2 3.3 3.3" stroke="currentColor" strokeWidth={active ? "2.1" : "1.7"} strokeLinecap="round" />
        </svg>
      );
    case "similar":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={cls} aria-hidden="true">
          <path
            d="m10 2.5 1.8 4.4 4.7.4-3.6 3.1 1.1 4.6L10 12.6 6 15l1.1-4.6L3.5 7.3l4.7-.4L10 2.5Z"
            stroke="currentColor"
            strokeWidth={active ? "1.9" : "1.6"}
            strokeLinejoin="round"
            fill={active ? "currentColor" : "none"}
          />
        </svg>
      );
    case "list":
      return (
        <svg viewBox="0 0 20 20" fill={active ? "currentColor" : "none"} className={cls} aria-hidden="true">
          <path
            d="M5 3.5h10v13l-5-3-5 3v-13Z"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "profile":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={cls} aria-hidden="true">
          <circle cx="10" cy="7" r="3.2" stroke="currentColor" strokeWidth={active ? "2" : "1.7"} />
          <path d="M4.2 16.5a5.8 5.8 0 0 1 11.6 0" stroke="currentColor" strokeWidth={active ? "2" : "1.7"} strokeLinecap="round" />
        </svg>
      );
  }
}

/**
 * Adaptive Apple TV Navigation Rail:
 * - Laptop / Desktop / Tablet Landscape: steady 72px slot that expands into a floating 256px
 *   Liquid Glass overlay on hover, focus-within, or toggle — ZERO horizontal content reflow.
 * - Smart TV (10-foot mode): permanently expanded 264px solid matte #0D0D0D rail (zero blur).
 */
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
  const [pinnedExpanded, setPinnedExpanded] = useState(false);
  const [hoverExpanded, setHoverExpanded] = useState(false);
  const [focusExpanded, setFocusExpanded] = useState(false);
  const isTv = deviceProfile.isTv;

  const isExpanded = isTv || pinnedExpanded || hoverExpanded || focusExpanded;

  const navItems: Array<{ key: "home" | "search" | "similar" | "list" | "profile"; label: string }> = [
    { key: "home", label: "Home" },
    { key: "search", label: "Search" },
    { key: "similar", label: "Similar" },
    { key: "list", label: "My List" },
    { key: "profile", label: "Profile" },
  ];

  return (
    <aside
      id="ht-sidebar"
      aria-label="Primary Navigation"
      data-expanded={isExpanded ? "true" : "false"}
      className={`relative hidden shrink-0 md:sticky md:top-0 md:z-30 md:block md:h-screen ${
        isTv ? "w-[264px]" : "w-[72px]"
      }`}
    >
      <div
        onMouseEnter={() => {
          if (!isTv) setHoverExpanded(true);
        }}
        onMouseLeave={() => {
          if (!isTv) setHoverExpanded(false);
        }}
        onFocus={() => {
          if (!isTv) setFocusExpanded(true);
        }}
        onBlur={(e) => {
          if (!isTv && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setFocusExpanded(false);
          }
        }}
        className={`flex h-full flex-col border-r transition-[width,box-shadow] duration-200 ${
          isTv
            ? "w-[264px] border-white/[0.08] bg-[#0D0D0D]"
            : `ht-glass absolute inset-y-0 left-0 ${
                isExpanded
                  ? "w-[256px] shadow-[16px_0_48px_rgba(0,0,0,0.6)]"
                  : "w-[72px]"
              }`
        }`}
        style={{ transitionTimingFunction: "var(--ease-apple-expo)" }}
      >
        {/* Minimal Apple TV brand zone */}
        <div className="flex items-center justify-between gap-2 px-3.5 py-4">
          <button
            type="button"
            onClick={() => onNavigate("home")}
            className="flex min-w-0 items-center gap-3 rounded-xl px-1 py-1 text-left transition-opacity hover:opacity-90"
          >
            <img
              src={withBasePath("/logo.svg")}
              alt="CineQ"
              width={36}
              height={36}
              decoding="async"
              className="h-9 w-9 shrink-0 rounded-[10px]"
            />
            {isExpanded && (
              <span className="ht-brand-wordmark truncate text-[22px] text-white">
                Cine<span className="text-[#E6B84C]">Q</span>
              </span>
            )}
          </button>
          {!isTv && isExpanded && (
            <button
              type="button"
              id="ht-rail-toggle"
              aria-expanded={pinnedExpanded}
              aria-label={pinnedExpanded ? "Unpin sidebar" : "Pin sidebar"}
              title={pinnedExpanded ? "Unpin sidebar" : "Pin sidebar open"}
              onClick={() => setPinnedExpanded((v) => !v)}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.06] text-xs font-semibold text-[#B3B3B3] transition-colors hover:bg-white/[0.12] hover:text-white"
            >
              {pinnedExpanded ? "«" : "›"}
            </button>
          )}
        </div>

        {/* Compact Icon Rail (at rest on Desktop & Tablet) */}
        {!isExpanded ? (
          <div className="ht-rail-scroll flex flex-1 flex-col items-center gap-2 overflow-y-auto py-2">
            {navItems.map((item) => {
              const active = activeDestination === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  title={item.label}
                  aria-label={item.label}
                  aria-current={active ? "page" : undefined}
                  onClick={() => onNavigate(item.key)}
                  className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
                    active ? "bg-white/[0.12]" : "hover:bg-white/[0.07]"
                  }`}
                >
                  <NavIcon kind={item.key} active={active} />
                </button>
              );
            })}
            <div className="my-1.5 h-px w-7 bg-white/[0.08]" aria-hidden="true" />
            <button
              type="button"
              title="Voice Search"
              aria-label="Voice Search"
              onClick={onVoiceSearch}
              className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
                isListeningVoice
                  ? "bg-[#E6B84C] text-[#09090B]"
                  : "bg-white/[0.05] text-[#B3B3B3] hover:bg-white/[0.12] hover:text-white"
              }`}
            >
              <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
                <rect x="7.5" y="3" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.7" />
                <path d="M4.8 9.8a5.2 5.2 0 0 0 10.4 0M10 15v2.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              </svg>
            </button>
            <button
              type="button"
              title="Roll Tonight"
              aria-label="Roll Tonight random pick"
              onClick={onDiceRoll}
              className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.05] text-[#B3B3B3] transition-colors hover:bg-white/[0.12] hover:text-white"
            >
              <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
                <rect x="3.5" y="3.5" width="13" height="13" rx="3" stroke="currentColor" strokeWidth="1.7" />
                <circle cx="7.5" cy="7.5" r="1.1" fill="currentColor" />
                <circle cx="12.5" cy="12.5" r="1.1" fill="currentColor" />
                <circle cx="10" cy="10" r="1.1" fill="currentColor" />
              </svg>
            </button>
            <div className="mt-auto pb-2">
              <button
                type="button"
                title="Switch Profile"
                aria-label="Switch Profile"
                onClick={onLockSwitch}
                className="flex h-11 w-11 items-center justify-center rounded-full bg-[#E6B84C] text-sm font-bold text-[#09090B] transition-transform hover:scale-105"
              >
                {activeProfile.name.charAt(0).toUpperCase()}
              </button>
            </div>
          </div>
        ) : (
          /* Expanded Apple TV Left Rail (floating glass on desktop/tablet, solid on TV) */
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="ht-rail-scroll flex-1 overflow-y-auto px-3 pb-4">
              <nav aria-label="Primary destinations" className="mb-6 grid gap-1">
                {navItems.map((item) => {
                  const active = activeDestination === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => onNavigate(item.key)}
                      className={`ht-magnetic flex min-h-[44px] items-center gap-3 rounded-xl px-3.5 text-left text-[15px] font-medium transition-colors ${
                        active
                          ? "bg-white/[0.12] font-semibold text-white"
                          : "text-[#B3B3B3] hover:bg-white/[0.06] hover:text-white"
                      }`}
                    >
                      <NavIcon kind={item.key} active={active} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>

              {/* Compact Search on TV / Tablet expanded (Desktop has sticky glass top bar) */}
              <section className={`mb-6 ${isTv ? "block" : "lg:hidden"}`}>
                <div className="mb-2 flex items-center justify-between px-1">
                  <span className="text-xs font-medium text-[#8C8C8C]">Search</span>
                  <kbd className="hidden rounded border border-white/15 bg-[#181818] px-1.5 py-0.5 font-mono text-xs text-[#8C8C8C] pointer-fine:inline-flex">
                    /
                  </kbd>
                </div>
                <SmartSearchBox
                  id="ht-sidebar-search"
                  value={searchQuery}
                  placeholder="Title, actor, mood..."
                  searchResult={searchResult}
                  onChange={onSearchChange}
                  onSelectMovie={onSelectSearchMovie}
                />
              </section>

              <div className="mb-6 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  id="ht-sidebar-voice-btn"
                  onClick={onVoiceSearch}
                  className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold transition-colors ${
                    isListeningVoice
                      ? "bg-[#E6B84C] text-[#09090B]"
                      : "bg-white/[0.07] text-white hover:bg-white/[0.13]"
                  }`}
                >
                  <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
                    <rect x="7.5" y="3" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
                    <path d="M4.8 9.8a5.2 5.2 0 0 0 10.4 0M10 15v2.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                  <span className="truncate">{isListeningVoice ? "Listening" : isTv ? "Phone mic" : "Voice mic"}</span>
                </button>
                <button
                  type="button"
                  id="ht-dice-btn"
                  onClick={onDiceRoll}
                  className="min-h-[44px] rounded-xl bg-white/[0.07] px-2.5 text-xs font-semibold text-white transition-colors hover:bg-white/[0.13]"
                >
                  Surprise me
                </button>
              </div>

              {/* Language selector */}
              <section className="mb-6">
                <div className="mb-2 px-1 text-xs font-medium text-[#8C8C8C]">Language</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {LANGS.map((l) => {
                    const active = activeLang === l.key;
                    return (
                      <button
                        key={l.key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onLangChange(l.key)}
                        className={`min-h-[40px] rounded-xl px-2 text-xs font-semibold transition-colors ${
                          active
                            ? "bg-[#E6B84C] text-[#09090B]"
                            : "bg-white/[0.05] text-[#B3B3B3] hover:bg-white/[0.12] hover:text-white"
                        }`}
                      >
                        {l.label}
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Moods */}
              <section className="mb-6">
                <div className="mb-2 px-1 text-xs font-medium text-[#8C8C8C]">Moods</div>
                <div className="flex flex-col gap-0.5">
                  {menu.slice(0, 11).map((item, idx) => {
                    const active = activeMood === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        data-mood-btn={item.key}
                        aria-pressed={active}
                        onClick={() => onMoodChange(item.key)}
                        className={`flex min-h-[40px] items-center justify-between gap-2 rounded-xl px-3 text-left text-[13px] font-medium transition-colors ${
                          active
                            ? "bg-white/[0.12] font-semibold text-white"
                            : "text-[#B3B3B3] hover:bg-white/[0.06] hover:text-white"
                        }`}
                      >
                        <span className="truncate">{item.label}</span>
                        {active ? (
                          <span className="text-xs font-semibold text-[#E6B84C]">Active</span>
                        ) : (
                          isTv && idx < 9 && <span className="text-xs text-[#8C8C8C]">{idx + 1}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* OTT Streaming Apps */}
              <section className="mb-3">
                <div className="mb-2 px-1 text-xs font-medium text-[#8C8C8C]">Streaming apps</div>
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
                        className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold transition-colors ${
                          active
                            ? "bg-[#E6B84C] text-[#09090B]"
                            : "bg-white/[0.06] text-[#B3B3B3] hover:bg-white/[0.12] hover:text-white"
                        }`}
                      >
                        {plat !== "ALL" && <OttLogo platform={plat} size={15} />}
                        <span className="whitespace-nowrap">{plat === "ALL" ? "All OTT" : plat}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            </div>

            {/* Footer utilities */}
            <div className="border-t border-white/[0.08] p-3">
              <PWAInstallButton className="mb-2 w-full" />
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={onOpenPlus}
                  className="min-h-[40px] rounded-xl bg-white/[0.06] px-2 text-xs font-medium text-white transition-colors hover:bg-white/[0.12]"
                >
                  Add / Data
                </button>
                <button
                  type="button"
                  onClick={onOpenPairPhone}
                  className="min-h-[40px] rounded-xl bg-white/[0.06] px-2 text-xs font-medium text-white transition-colors hover:bg-white/[0.12]"
                >
                  TV Remote
                </button>
              </div>
              <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={onToggleEasyMode}
                  className={`min-h-[38px] rounded-xl px-2 text-xs font-medium transition-colors ${
                    easyMode
                      ? "bg-[#232323] text-[#F5C518] ring-1 ring-[#F5C518]/50"
                      : "bg-white/[0.05] text-[#B3B3B3] hover:text-white"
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
                  className={`min-h-[38px] truncate rounded-xl px-2 text-xs font-medium transition-colors ${
                    isTv
                      ? "bg-[#232323] text-[#46D369] ring-1 ring-[#46D369]/50"
                      : "bg-white/[0.05] text-[#B3B3B3] hover:text-white"
                  }`}
                >
                  {tvOverride === "auto" && deviceProfile.autoDetectedTv
                    ? "TV: Auto"
                    : isTv
                      ? "TV: On"
                      : "TV: Off"}
                </button>
              </div>
              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl bg-white/[0.06] px-2.5 py-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#E6B84C] text-xs font-bold text-[#09090B]">
                    {activeProfile.name.charAt(0).toUpperCase()}
                  </span>
                  <span className="truncate text-xs font-semibold text-white">{activeProfile.name}</span>
                </div>
                <button
                  type="button"
                  id="ht-lock-switch-btn"
                  onClick={onLockSwitch}
                  className="min-h-[34px] shrink-0 rounded-lg bg-white/[0.08] px-2.5 text-xs font-medium text-[#B3B3B3] transition-colors hover:bg-white/[0.16] hover:text-white"
                >
                  Switch
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
