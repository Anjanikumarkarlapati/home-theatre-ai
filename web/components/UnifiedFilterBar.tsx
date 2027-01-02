"use client";

import React from "react";
import { CineqButton } from "@/components/ui/CineqButton";
import { CineqChip } from "@/components/ui/CineqChip";
import {
  LANGUAGE_FILTERS,
  MOOD_PRESETS,
  OTT_PROVIDERS,
  type LanguageFilterConfig,
  type MoodPresetConfig,
} from "@/lib/cineqConfig";

export type HomeCatalogViewMode = "auto" | "rails" | "grid";

export interface UnifiedFilterBarProps {
  activeLanguage: LanguageFilterConfig["id"];
  onSelectLanguage: (lang: LanguageFilterConfig["id"]) => void;
  activePlatform: string;
  onSelectPlatform: (platform: string) => void;
  activeMoodId: MoodPresetConfig["id"] | null;
  onSelectMood: (moodId: MoodPresetConfig["id"] | null) => void;
  viewMode: HomeCatalogViewMode;
  effectiveView: "rails" | "grid";
  onChangeViewMode: (mode: HomeCatalogViewMode) => void;
  matchCount: number;
  totalCount: number;
  onResetAll: () => void;
  isTv?: boolean;
}

/**
 * Unified Cinema Filter Bar combining:
 * - 1–4 Flagship Mood Theatre presets (with monospace keycaps on Laptop & TV)
 * - Language filters (All, Telugu, Hindi, Tamil, Malayalam, English)
 * - OTT App filters (Sun NXT, Prime Video, Aha, JioHotstar, Netflix, ZEE5)
 * - Explicit Rails | Grid display switcher & one-tap Reset Filters
 */
export function UnifiedFilterBar({
  activeLanguage,
  onSelectLanguage,
  activePlatform,
  onSelectPlatform,
  activeMoodId,
  onSelectMood,
  viewMode,
  effectiveView,
  onChangeViewMode,
  matchCount,
  totalCount,
  onResetAll,
  isTv = false,
}: UnifiedFilterBarProps) {
  const activeFilterCount =
    (activeLanguage !== "all" ? 1 : 0) +
    (activePlatform !== "ALL" ? 1 : 0) +
    (activeMoodId !== null ? 1 : 0);
  const hasFilters = activeFilterCount > 0;

  return (
    <section
      id="ht-unified-filter-bar"
      aria-label="Mood Theatre, Language, and OTT Filters"
      className={`mb-8 rounded-2xl border border-[#E6B84C]/18 bg-[#131317]/95 p-3.5 shadow-[0_12px_36px_rgba(0,0,0,0.38)] sm:p-4 ${
        isTv ? "p-5" : ""
      }`}
    >
      {/* Header bar: Mood Theatre title + live match counter + Rails/Grid switcher + Reset */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.07] pb-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#E6B84C]">
            Mood Theatre &amp; Filters
          </span>
          <span
            id="ht-filter-match-count"
            className="ht-tabular rounded-md border border-white/10 bg-[#09090B] px-2 py-0.5 text-[11px] font-semibold text-[#C2BEB6]"
          >
            {hasFilters ? `${matchCount} of ${totalCount} titles` : `${totalCount} curated titles`}
          </span>
          {!isTv && (
            <span className="hidden text-[11px] text-[#8E8A82] lg:inline">
              Press <kbd className="ht-tabular font-semibold text-[#C2BEB6]">1–4</kbd> for instant Mood Theatre
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {hasFilters && (
            <button
              type="button"
              id="ht-reset-filters-btn"
              onClick={onResetAll}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#E6B84C]/35 bg-[#E6B84C]/10 px-3 text-xs font-semibold text-[#F2CA63] transition-colors hover:bg-[#E6B84C]/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C]"
            >
              <span>Reset Filters ({activeFilterCount})</span>
            </button>
          )}

          {/* Segmented Rails | Grid Switcher */}
          <div
            role="group"
            aria-label="Catalog display layout"
            className="inline-flex items-center rounded-xl border border-white/12 bg-[#09090B] p-0.5"
          >
            <button
              type="button"
              id="ht-view-mode-rails"
              aria-pressed={effectiveView === "rails"}
              onClick={() => onChangeViewMode(viewMode === "rails" ? "auto" : "rails")}
              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-[10px] px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] ${
                effectiveView === "rails"
                  ? "bg-[#E6B84C] text-[#09090B]"
                  : "text-[#A6A29A] hover:text-[#F5F2EB]"
              }`}
            >
              <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
                <rect x="1.5" y="2.5" width="13" height="3" rx="1" fill="currentColor" />
                <rect x="1.5" y="7" width="9.5" height="3" rx="1" fill="currentColor" opacity="0.7" />
                <rect x="1.5" y="11.5" width="11.5" height="2.5" rx="1" fill="currentColor" opacity="0.5" />
              </svg>
              <span>Rails</span>
            </button>
            <button
              type="button"
              id="ht-view-mode-grid"
              aria-pressed={effectiveView === "grid"}
              onClick={() => onChangeViewMode(viewMode === "grid" ? "auto" : "grid")}
              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-[10px] px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] ${
                effectiveView === "grid"
                  ? "bg-[#E6B84C] text-[#09090B]"
                  : "text-[#A6A29A] hover:text-[#F5F2EB]"
              }`}
            >
              <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
                <rect x="2" y="2" width="5" height="5" rx="1" fill="currentColor" />
                <rect x="9" y="2" width="5" height="5" rx="1" fill="currentColor" />
                <rect x="2" y="9" width="5" height="5" rx="1" fill="currentColor" />
                <rect x="9" y="9" width="5" height="5" rx="1" fill="currentColor" />
              </svg>
              <span>Grid</span>
            </button>
          </div>
        </div>
      </div>

      {/* Row 1: 4 Flagship Mood Theatre Presets (Keys 1-4) */}
      <div className="mb-3 flex items-center gap-2">
        <span className="hidden shrink-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8E8A82] sm:inline-block sm:w-[74px]">
          Mood
        </span>
        <div
          data-rail-id="unified-mood-presets"
          className="flex flex-1 items-center gap-2 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {MOOD_PRESETS.map((preset) => {
            const active = activeMoodId === preset.id;
            return (
              <CineqChip
                key={preset.id}
                data-rail-item="true"
                data-mood-preset={preset.id}
                active={active}
                shortcutKey={preset.shortcutKey}
                onClick={() => onSelectMood(active ? null : preset.id)}
              >
                {preset.label}
              </CineqChip>
            );
          })}
        </div>
      </div>

      {/* Row 2: Language + OTT App filter strips */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:gap-4">
        {/* Language Strip */}
        <div className="flex items-center gap-2 lg:shrink-0">
          <span className="hidden shrink-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8E8A82] sm:inline-block sm:w-[74px]">
            Language
          </span>
          <div
            data-rail-id="unified-lang-filters"
            className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {LANGUAGE_FILTERS.map((lang) => (
              <CineqChip
                key={lang.id}
                data-rail-item="true"
                data-lang-filter={lang.id}
                active={activeLanguage === lang.id}
                onClick={() => onSelectLanguage(lang.id)}
              >
                {lang.label}
              </CineqChip>
            ))}
          </div>
        </div>

        <span aria-hidden="true" className="hidden h-5 w-px bg-white/10 lg:block" />

        {/* OTT Apps Strip */}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="hidden shrink-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8E8A82] sm:inline-block sm:w-[74px] lg:w-auto">
            OTT Apps
          </span>
          <div
            data-rail-id="unified-ott-filters"
            className="flex flex-1 items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <CineqChip
              data-rail-item="true"
              data-ott-filter="ALL"
              active={activePlatform === "ALL"}
              onClick={() => onSelectPlatform("ALL")}
            >
              All Apps
            </CineqChip>
            {OTT_PROVIDERS.map((provider) => {
              const active = activePlatform === provider.catalogKey;
              return (
                <CineqChip
                  key={provider.id}
                  data-rail-item="true"
                  data-ott-filter={provider.catalogKey}
                  active={active}
                  accentDotColor={provider.badgeColor}
                  onClick={() => onSelectPlatform(active ? "ALL" : provider.catalogKey)}
                >
                  {provider.name}
                </CineqChip>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

export interface ZeroMatchEmptyStateProps {
  activeLanguageLabel?: string;
  activePlatform?: string;
  activeMoodLabel?: string;
  onReset: () => void;
}

export function ZeroMatchEmptyState({
  activeLanguageLabel,
  activePlatform,
  activeMoodLabel,
  onReset,
}: ZeroMatchEmptyStateProps) {
  const activeSummary = [
    activeLanguageLabel && activeLanguageLabel !== "All" ? activeLanguageLabel : null,
    activePlatform && activePlatform !== "ALL" ? activePlatform : null,
    activeMoodLabel || null,
  ].filter(Boolean);

  return (
    <div
      id="ht-zero-match-empty-state"
      role="status"
      className="my-6 flex flex-col items-center justify-center rounded-2xl border border-[#E6B84C]/22 bg-[#131317] px-6 py-12 text-center shadow-[0_18px_48px_rgba(0,0,0,0.45)]"
    >
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-[#E6B84C]/35 bg-[#E6B84C]/12 text-[#E6B84C]">
        <svg viewBox="0 0 24 24" fill="none" className="h-6 w-6" aria-hidden="true">
          <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="1.8" />
          <path d="m16.2 16.2 4.3 4.3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M8.5 11h5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </div>
      <h3 className="text-lg font-bold tracking-[-0.02em] text-[#F5F2EB]">
        No titles match this exact combination
      </h3>
      <p className="mt-1.5 max-w-md text-sm leading-relaxed text-[#A6A29A]">
        {activeSummary.length > 0
          ? `No catalog titles currently match ${activeSummary.join(" + ")}. Reset your filters to return to the full CineQ collection.`
          : "Try clearing one of your active filters to see more curated picks."}
      </p>
      <div className="mt-5">
        <CineqButton
          id="ht-zero-match-reset-btn"
          variant="primary"
          size="md"
          onClick={onReset}
        >
          Reset All Filters
        </CineqButton>
      </div>
    </div>
  );
}
