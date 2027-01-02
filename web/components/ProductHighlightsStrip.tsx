"use client";

import React from "react";
import { PRODUCT_HIGHLIGHTS, type ProductHighlightConfig } from "@/lib/cineqConfig";

interface ProductHighlightsStripProps {
  catalogCount: number;
  watchlistCount: number;
  onOpenChoose: () => void;
  onOpenSimilar: () => void;
  onOpenSocialShare: () => void;
  onOpenOttImport: () => void;
  onOpenMicQr?: () => void;
}

function HighlightIcon({ iconKey }: { iconKey: ProductHighlightConfig["iconKey"] }) {
  switch (iconKey) {
    case "sparkles":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 text-[#E6B84C]" aria-hidden="true">
          <path
            d="m10 2.5 1.8 4.4 4.7.4-3.6 3.1 1.1 4.6L10 12.6 6 15l1.1-4.6L3.5 7.3l4.7-.4L10 2.5Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "mic":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 text-[#E6B84C]" aria-hidden="true">
          <rect x="7.5" y="3" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.6" />
          <path d="M4.8 9.8a5.2 5.2 0 0 0 10.4 0M10 15v2.4M7.5 17.4h5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case "play":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 text-[#E6B84C]" aria-hidden="true">
          <path d="M6.5 4.8 15.5 10l-9 5.2V4.8Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        </svg>
      );
    case "devices":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 text-[#E6B84C]" aria-hidden="true">
          <rect x="2.5" y="4" width="11" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
          <path d="M6 15h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <rect x="13.5" y="8" width="4" height="8" rx="1" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
  }
}

/**
 * Senior-designed IMAX Prestige Product Highlights strip driven by PRODUCT_HIGHLIGHTS
 * in lib/cineqConfig.ts (AI Mood Fit · Cinema Mic QR · 4-App Deep-Link · All-Screen Sync).
 * Renders 4-column on Tablet/Laptop/Desktop (2-column compact on Phone), hidden on Smart TV.
 */
export function ProductHighlightsStrip({
  catalogCount,
  watchlistCount,
  onOpenChoose,
  onOpenSimilar,
  onOpenSocialShare,
  onOpenOttImport,
  onOpenMicQr,
}: ProductHighlightsStripProps) {
  const resolveHandler = (target: ProductHighlightConfig["targetAction"]) => {
    switch (target) {
      case "choose":
        return onOpenChoose;
      case "mic-qr":
        return onOpenMicQr || onOpenSocialShare;
      case "similar":
        return onOpenSimilar;
      case "sync":
        return onOpenOttImport;
    }
  };

  return (
    <section
      id="ht-product-highlights"
      aria-label="CineQ Product Highlights"
      data-rail-id="product-highlights"
      className="ht-tv-hide-redundant ht-ambient-stage mt-6"
    >
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 className="ht-type-meta font-bold uppercase tracking-[0.16em] text-[#E6B84C]">
          Signature Experience
        </h2>
        <span className="ht-type-meta hidden text-[#8E8A82] sm:inline">
          {catalogCount > 0 ? `${catalogCount.toLocaleString()}+ Verified Titles` : "1,350+ Verified Titles"}
          {watchlistCount > 0 ? ` · ${watchlistCount} in My List` : ""}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
        {PRODUCT_HIGHLIGHTS.map((item) => {
          const metricLabel =
            item.id === "ai-mood-fit" && catalogCount > 0
              ? `${catalogCount.toLocaleString()}+`
              : item.metric;
          return (
            <button
              key={item.id}
              id={`ht-highlight-${item.id}`}
              type="button"
              data-rail-item="true"
              onClick={resolveHandler(item.targetAction)}
              className="ht-glass-l2 group flex min-h-[124px] flex-col justify-between rounded-2xl border border-[#E6B84C]/18 p-4 text-left transition-all duration-150 hover:-translate-y-0.5 hover:border-[#E6B84C]/50 hover:bg-[#1D1D23]/90 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090B]"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="ht-tabular text-lg font-extrabold leading-none tracking-[-0.03em] text-[#E6B84C] sm:text-[22px]">
                    {metricLabel}
                  </span>
                  <HighlightIcon iconKey={item.iconKey} />
                </div>
                <p className="ht-type-meta truncate font-semibold uppercase tracking-[0.08em] text-[#8E8A82]">
                  {item.eyebrow}
                </p>
                <p className="ht-type-body truncate font-bold text-[#F5F2EB] transition-colors group-hover:text-[#F2CA63]">
                  {item.title}
                </p>
                <p className="ht-type-meta line-clamp-2 text-[#A6A29A]">
                  {item.benefit}
                </p>
              </div>
              <span className="ht-type-meta mt-3 inline-flex items-center font-semibold text-[#E6B84C] transition-transform duration-150 group-hover:translate-x-0.5">
                {item.actionLabel}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
