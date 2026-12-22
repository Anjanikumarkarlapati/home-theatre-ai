"use client";

import React, { useEffect, useRef } from "react";
import { OttLogo } from "@/components/OttLogo";
import { FILTER_PLATFORMS } from "@/lib/ottPlatforms";
import { trapFocusInContainer } from "@/lib/spatialNav";
import type { MenuItem } from "@/lib/types";

interface MobileFilterSheetProps {
  open: boolean;
  activeLang: "all" | "te" | "hi" | "en";
  activeMood: string;
  activePlatform: string;
  menu: MenuItem[];
  onLangChange: (lang: "all" | "te" | "hi" | "en") => void;
  onMoodChange: (mood: string) => void;
  onPlatformChange: (plat: string) => void;
  onReset: () => void;
  onClose: () => void;
}

const LANGS: Array<{ key: "all" | "te" | "hi" | "en"; label: string }> = [
  { key: "te", label: "Telugu" },
  { key: "hi", label: "Hindi" },
  { key: "en", label: "English" },
  { key: "all", label: "All" },
];

export function MobileFilterSheet({
  open,
  activeLang,
  activeMood,
  activePlatform,
  menu,
  onLangChange,
  onMoodChange,
  onPlatformChange,
  onReset,
  onClose,
}: MobileFilterSheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const cleanup = trapFocusInContainer(sheetRef.current);
    const firstBtn = sheetRef.current?.querySelector<HTMLElement>("button");
    firstBtn?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cleanup();
      window.removeEventListener("keydown", onKeyDown);
      restoreFocusRef.current?.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      id="ht-filter-sheet"
      role="dialog"
      aria-modal="true"
      aria-label="Filter movies"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#0e0d0b]/90 md:items-center md:p-4"
    >
      <div
        ref={sheetRef}
        className="flex max-h-[88dvh] w-full max-w-lg flex-col rounded-t-2xl border border-[#f0ebe1]/15 bg-[#1b1916] text-[#f0ebe1] md:rounded-2xl"
      >
        <div className="flex justify-center pt-2.5 md:hidden">
          <span className="h-1 w-10 rounded-full bg-[#f0ebe1]/25" aria-hidden="true" />
        </div>

        <div className="flex items-center justify-between border-b border-[#f0ebe1]/10 px-5 py-3.5">
          <h2 className="text-base font-bold">Filter Catalog</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close filters"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-[#f0ebe1]/20 bg-[#0e0d0b] text-lg"
          >
            ×
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Language */}
          <section>
            <div className="mb-2 text-xs font-semibold uppercase tracking-widest text-[#8f877b]">
              Language
            </div>
            <div className="grid grid-cols-4 gap-2">
              {LANGS.map((l) => (
                <button
                  key={l.key}
                  type="button"
                  onClick={() => onLangChange(l.key)}
                  className={`min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                    activeLang === l.key
                      ? "bg-[#e66c49] text-[#0e0d0b]"
                      : "border border-[#f0ebe1]/12 bg-[#141210] text-[#b5ada0]"
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>
          </section>

          {/* Streaming Apps with OTT logos */}
          <section>
            <div className="mb-2 text-xs font-semibold uppercase tracking-widest text-[#8f877b]">
              Streaming Apps
            </div>
            <div className="flex flex-wrap gap-2">
              {FILTER_PLATFORMS.map((plat) => {
                const active = activePlatform === plat;
                return (
                  <button
                    key={plat}
                    type="button"
                    data-sheet-plat={plat}
                    onClick={() => onPlatformChange(plat)}
                    className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl px-3 text-xs font-semibold transition-colors ${
                      active
                        ? "bg-[#e66c49] text-[#0e0d0b]"
                        : "border border-[#f0ebe1]/12 bg-[#141210] text-[#b5ada0]"
                    }`}
                  >
                    {plat !== "ALL" && <OttLogo platform={plat} size={16} />}
                    <span>{plat === "ALL" ? "All OTT" : plat}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Moods */}
          <section>
            <div className="mb-2 text-xs font-semibold uppercase tracking-widest text-[#8f877b]">
              Moods
            </div>
            <div className="grid grid-cols-2 gap-2">
              {menu.slice(0, 12).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onMoodChange(item.key)}
                  className={`flex min-h-[44px] items-center gap-2 rounded-xl px-3 text-left text-xs font-semibold transition-colors ${
                    activeMood === item.key
                      ? "bg-[#25221d] text-[#f0ebe1] ring-1 ring-[#e66c49]"
                      : "border border-[#f0ebe1]/10 bg-[#141210] text-[#b5ada0]"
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
        </div>

        <div className="flex gap-2.5 border-t border-[#f0ebe1]/10 px-5 pt-3 pb-[calc(16px+env(safe-area-inset-bottom))] md:pb-4">
          <button
            type="button"
            onClick={onReset}
            className="min-h-[48px] flex-1 rounded-xl border border-[#f0ebe1]/20 bg-[#141210] text-sm font-semibold text-[#b5ada0]"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[48px] flex-[2] rounded-xl bg-[#e66c49] text-sm font-semibold text-[#0e0d0b]"
          >
            Apply Filters
          </button>
        </div>
      </div>
    </div>
  );
}
