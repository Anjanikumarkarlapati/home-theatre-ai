"use client";

import React, { useEffect, useRef } from "react";
import { OttLogo } from "@/components/OttLogo";
import type { RecommendedOttPlatform } from "@/lib/outlierDetector";
import {
  isTvBackKeyEvent,
  moveSpatialFocus,
  trapFocusInContainer,
} from "@/lib/spatialNav";
import { normalizeTvKey } from "@/lib/tvBridge";

interface OttPlatformPickerModalProps {
  open: boolean;
  activePlatform: string;
  availablePlatforms: Array<{ name: string; count: number }>;
  recommendedOtts: RecommendedOttPlatform[];
  isTv?: boolean;
  onSelect: (platform: string) => void;
  onClose: () => void;
}

export function OttPlatformPickerModal({
  open,
  activePlatform,
  availablePlatforms,
  recommendedOtts,
  isTv = false,
  onSelect,
  onClose,
}: OttPlatformPickerModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const cleanupTrap = trapFocusInContainer(panelRef.current);
    const frame = window.requestAnimationFrame(() => {
      panelRef.current?.querySelector<HTMLElement>("button")?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || isTvBackKeyEvent(e)) {
        e.preventDefault();
        closeRef.current();
        return;
      }
      const action = normalizeTvKey(e.key, e.keyCode);
      if (
        (action.type === "up" ||
          action.type === "down" ||
          action.type === "left" ||
          action.type === "right") &&
        (isTv || document.documentElement.dataset.inputMode === "dpad")
      ) {
        const moved = moveSpatialFocus(action.type, {
          container: panelRef.current || undefined,
          strictAxis: false,
        });
        if (moved) e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      cleanupTrap();
      window.removeEventListener("keydown", onKey);
      restoreFocusRef.current?.focus();
    };
  }, [open, isTv]);

  if (!open) return null;

  const recNames = new Set(recommendedOtts.map((r) => r.filterValue.toLowerCase()));

  return (
    <div
      id="ht-ott-picker-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Choose OTT Platform"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 p-0 sm:items-center sm:p-6"
    >
      <div
        ref={panelRef}
        className="ht-modal-in max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-t-[24px] border border-white/15 bg-[#151518] p-5 pb-[calc(24px+env(safe-area-inset-bottom))] text-white shadow-2xl sm:rounded-[24px] sm:p-6"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/20 sm:hidden" aria-hidden="true" />
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold tracking-[-0.02em] text-white">OTT Platforms</h2>
            <p className="text-xs text-[#9CA3AF]">Filter movies verified on your streaming apps in India</p>
          </div>
          <button
            type="button"
            aria-label="Close OTT picker"
            onClick={onClose}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-lg text-white hover:bg-white/20"
          >
            ×
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            onSelect("ALL");
            onClose();
          }}
          className={`mb-4 flex min-h-[46px] w-full items-center justify-between rounded-xl px-4 text-sm font-semibold transition-colors ${
            activePlatform === "ALL"
              ? "bg-white text-black"
              : "border border-white/12 bg-white/[0.04] text-white hover:bg-white/[0.1]"
          }`}
        >
          <span>All Indian OTT Platforms</span>
          {activePlatform === "ALL" && <span className="text-xs font-bold">Active</span>}
        </button>

        {recommendedOtts.length > 0 && (
          <div className="mb-5">
            <p className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-[#F5C518]">
              Recommended For Your Taste
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {recommendedOtts.map((ott) => {
                const selected = activePlatform.toLowerCase() === ott.filterValue.toLowerCase();
                return (
                  <button
                    key={ott.key}
                    type="button"
                    data-ott-option={ott.filterValue}
                    onClick={() => {
                      onSelect(ott.filterValue);
                      onClose();
                    }}
                    className={`flex min-h-[52px] items-center gap-3 rounded-xl border px-3.5 py-2 text-left transition-colors ${
                      selected
                        ? "border-[#F5C518] bg-[#F5C518]/15 text-white"
                        : "border-white/10 bg-[#1E1E22] text-white hover:border-white/25"
                    }`}
                  >
                    <OttLogo platform={ott.platform} size={22} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{ott.shortLabel}</p>
                      <p className="truncate text-xs text-[#B3B3B3]">{ott.movieCount} tailored picks</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-[#9CA3AF]">
            All Available Platforms
          </p>
          <div className="grid grid-cols-2 gap-2">
            {availablePlatforms
              .filter((p) => !recNames.has(p.name.toLowerCase()))
              .map((p) => {
                const selected = activePlatform.toLowerCase() === p.name.toLowerCase();
                return (
                  <button
                    key={p.name}
                    type="button"
                    data-ott-option={p.name}
                    onClick={() => {
                      onSelect(p.name);
                      onClose();
                    }}
                    className={`flex min-h-[46px] items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors ${
                      selected
                        ? "border-white bg-white/15 text-white"
                        : "border-white/10 bg-white/[0.04] text-[#E5E5E5] hover:bg-white/[0.1]"
                    }`}
                  >
                    <OttLogo platform={p.name} size={18} />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold">{p.name}</p>
                      <p className="ht-tabular text-xs text-[#9CA3AF]">{p.count} titles</p>
                    </div>
                  </button>
                );
              })}
          </div>
        </div>
      </div>
    </div>
  );
}
