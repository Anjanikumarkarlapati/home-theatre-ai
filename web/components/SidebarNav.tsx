"use client";

import React from "react";
import { withBasePath } from "@/lib/apiClient";
import type { MenuItem, Profile } from "@/lib/types";

interface SidebarNavProps {
  activeProfile: Profile;
  activeMood: string;
  activePlatform: string;
  activeLang: "all" | "te" | "hi" | "en";
  menu: MenuItem[];
  searchQuery: string;
  easyMode: boolean;
  onMoodChange: (mood: string) => void;
  onPlatformChange: (plat: string) => void;
  onLangChange: (lang: "all" | "te" | "hi" | "en") => void;
  onSearchChange: (q: string) => void;
  onVoiceSearch: () => void;
  onOpenPairPhone: () => void;
  onOpenPlus: () => void;
  onToggleEasyMode: () => void;
  onLockSwitch: () => void;
  onDiceRoll: () => void;
}

const PLATFORMS = ["ALL", "Netflix", "Prime Video", "JioHotstar", "aha", "ZEE5", "SonyLIV"];
const LANGS: Array<{ key: "all" | "te" | "hi" | "en"; label: string }> = [
  { key: "te", label: "Telugu" },
  { key: "hi", label: "Hindi" },
  { key: "en", label: "English" },
  { key: "all", label: "All" },
];

export function SidebarNav({
  activeProfile,
  activeMood,
  activePlatform,
  activeLang,
  menu,
  searchQuery,
  easyMode,
  onMoodChange,
  onPlatformChange,
  onLangChange,
  onSearchChange,
  onVoiceSearch,
  onOpenPairPhone,
  onOpenPlus,
  onToggleEasyMode,
  onLockSwitch,
  onDiceRoll,
}: SidebarNavProps) {
  return (
    <aside
      aria-label="Primary Navigation"
      className="hidden shrink-0 flex-col border-r border-[#f0ebe1]/10 bg-[#141210] md:sticky md:top-0 md:flex md:h-screen md:w-[228px] lg:w-[248px]"
    >
      <div className="flex items-center gap-2.5 border-b border-[#f0ebe1]/10 px-4 py-4">
        <img
          src={withBasePath("/logo.svg")}
          alt="Home Theatre AI"
          className="h-8 w-8 rounded-md border border-[#f0ebe1]/15 bg-[#1b1916] p-0.5"
        />
        <div className="min-w-0">
          <div className="truncate text-sm font-bold tracking-tight text-[#f0ebe1]">
            Home Theatre AI
          </div>
          <div className="truncate text-[11px] text-[#8f877b]">Matinee Hub</div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-3 ht-rail-scroll">
        {/* Find */}
        <section className="mb-4">
          <div className="mb-2 px-1 text-[10px] font-semibold uppercase tracking-widest text-[#8f877b]">
            Find
          </div>
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search movies, cast..."
            aria-label="Search movies"
            className="min-h-[40px] w-full rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] px-3 text-sm text-[#f0ebe1] placeholder:text-[#8f877b]"
          />
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={onVoiceSearch}
              className="min-h-[40px] rounded-xl border border-[#f0ebe1]/12 bg-[#1b1916] px-2 text-xs font-medium text-[#f0ebe1] hover:border-[#e66c49]"
            >
              Voice
            </button>
            <button
              type="button"
              id="ht-dice-btn"
              onClick={onDiceRoll}
              className="min-h-[40px] rounded-xl border border-[#f0ebe1]/12 bg-[#1b1916] px-2 text-xs font-medium text-[#c9a461] hover:border-[#c9a461]"
            >
              Roll Tonight
            </button>
          </div>
        </section>

        {/* Languages */}
        <section className="mb-4">
          <div className="mb-1.5 px-1 text-[10px] font-semibold uppercase tracking-widest text-[#8f877b]">
            Language
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {LANGS.map((l) => (
              <button
                key={l.key}
                type="button"
                onClick={() => onLangChange(l.key)}
                className={`min-h-[36px] rounded-lg px-2 text-xs font-medium transition-colors ${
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
          <div className="mb-1.5 px-1 text-[10px] font-semibold uppercase tracking-widest text-[#8f877b]">
            Moods
          </div>
          <div className="flex flex-col gap-1">
            {menu.slice(0, 11).map((item) => (
              <button
                key={item.key}
                type="button"
                data-mood-btn={item.key}
                onClick={() => onMoodChange(item.key)}
                className={`flex min-h-[36px] items-center gap-2 rounded-lg px-2.5 text-left text-xs font-medium transition-colors ${
                  activeMood === item.key
                    ? "bg-[#25221d] text-[#f0ebe1] ring-1 ring-[#e66c49]"
                    : "text-[#b5ada0] hover:bg-[#1b1916] hover:text-[#f0ebe1]"
                }`}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: item.color || "#c9a461" }}
                />
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </div>
        </section>

        {/* OTT Platforms */}
        <section className="mb-4">
          <div className="mb-1.5 px-1 text-[10px] font-semibold uppercase tracking-widest text-[#8f877b]">
            Platforms
          </div>
          <div className="flex flex-wrap gap-1.5">
            {PLATFORMS.map((plat) => (
              <button
                key={plat}
                type="button"
                data-filter-plat={plat}
                onClick={() => onPlatformChange(plat)}
                className={`min-h-[32px] rounded-full px-2.5 text-[11px] font-medium transition-colors ${
                  activePlatform === plat
                    ? "bg-[#e66c49] text-[#0e0d0b]"
                    : "border border-[#f0ebe1]/12 bg-[#1b1916] text-[#b5ada0] hover:text-[#f0ebe1]"
                }`}
              >
                {plat === "ALL" ? "All OTT" : plat}
              </button>
            ))}
          </div>
        </section>
      </div>

      {/* Tools / Profile Footer */}
      <div className="border-t border-[#f0ebe1]/10 p-3">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onOpenPlus}
            className="min-h-[38px] rounded-lg border border-[#f0ebe1]/15 bg-[#1b1916] px-2 text-xs font-medium text-[#f0ebe1] hover:border-[#c9a461]"
          >
            + Add / Data
          </button>
          <button
            type="button"
            onClick={onOpenPairPhone}
            className="min-h-[38px] rounded-lg border border-[#f0ebe1]/15 bg-[#1b1916] px-2 text-xs font-medium text-[#f0ebe1] hover:border-[#63b58b]"
          >
            Phone Mic
          </button>
        </div>
        <button
          type="button"
          onClick={onToggleEasyMode}
          className={`mt-1.5 min-h-[36px] w-full rounded-lg border px-2 text-xs font-medium ${
            easyMode
              ? "border-[#c9a461] bg-[#c9a461]/15 text-[#c9a461]"
              : "border-[#f0ebe1]/10 bg-[#1b1916] text-[#b5ada0]"
          }`}
        >
          Easy Mode: {easyMode ? "On" : "Off"}
        </button>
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
            className="min-h-[32px] shrink-0 rounded-lg border border-[#f0ebe1]/15 bg-[#25221d] px-2 text-[11px] font-medium text-[#b5ada0] hover:border-[#e66c49] hover:text-[#f0ebe1]"
          >
            Lock / Switch
          </button>
        </div>
      </div>
    </aside>
  );
}
