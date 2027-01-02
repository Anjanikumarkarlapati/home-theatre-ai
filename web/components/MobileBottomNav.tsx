"use client";

import React from "react";
import type { AppDestination } from "./TopNavBar";

export type MobileNavTab = AppDestination;

interface MobileBottomNavProps {
  activeTab: MobileNavTab;
  onSelect: (tab: MobileNavTab) => void;
}

/**
 * Apple TV style floating Liquid Glass mobile bottom tab bar (Home / Dubbed / Search / My List).
 * >=44px touch targets, safe-area inset bottom, <=15% combined sticky height, crisp tap compression.
 * Solid matte fallback automatically activates under TV mode or prefers-reduced-transparency.
 */
export function MobileBottomNav({ activeTab, onSelect }: MobileBottomNavProps) {
  const tabs: Array<{ key: MobileNavTab; label: string; icon: (active: boolean) => React.ReactNode }> = [
    {
      key: "home",
      label: "Home",
      icon: (active) => (
        <svg viewBox="0 0 20 20" fill={active ? "currentColor" : "none"} className="h-[21px] w-[21px]" aria-hidden="true">
          <path
            d="M3.5 9.2 10 3.8l6.5 5.4v6.6a1 1 0 0 1-1 1h-3.8v-4.3H8.3v4.3H4.5a1 1 0 0 1-1-1V9.2Z"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinejoin="round"
          />
        </svg>
      ),
    },
    {
      key: "search",
      label: "Search",
      icon: (active) => (
        <svg viewBox="0 0 20 20" fill="none" className="h-[21px] w-[21px]" aria-hidden="true">
          <circle cx="9" cy="9" r="5.3" stroke="currentColor" strokeWidth={active ? "2.1" : "1.7"} />
          <path d="m13.2 13.2 3.3 3.3" stroke="currentColor" strokeWidth={active ? "2.1" : "1.7"} strokeLinecap="round" />
        </svg>
      ),
    },
    {
      key: "similar",
      label: "Similar",
      icon: (active) => (
        <svg viewBox="0 0 20 20" fill={active ? "currentColor" : "none"} className="h-[21px] w-[21px]" aria-hidden="true">
          <path
            d="m10 2.5 1.8 4.4 4.7.4-3.6 3.1 1.1 4.6L10 12.6 6 15l1.1-4.6L3.5 7.3l4.7-.4L10 2.5Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>
      ),
    },
    {
      key: "list",
      label: "My List",
      icon: (active) => (
        <svg viewBox="0 0 20 20" fill={active ? "currentColor" : "none"} className="h-[21px] w-[21px]" aria-hidden="true">
          <path d="M5 3.5h10v13l-5-3-5 3v-13Z" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" />
        </svg>
      ),
    },
  ];

  return (
    <nav
      id="ht-bottom-nav"
      aria-label="Mobile Navigation"
      className="ht-glass fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      {tabs.map((tab) => {
        const active = activeTab === tab.key;
        return (
          <button
            key={tab.key}
            type="button"
            data-mobile-tab={tab.key}
            aria-current={active ? "page" : undefined}
            onClick={() => onSelect(tab.key)}
            className={`relative flex min-h-[54px] cursor-pointer flex-col items-center justify-center gap-1 px-1 text-[11px] font-medium transition-[color,transform] duration-150 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#E6B84C] ${
              active ? "font-semibold text-[#E6B84C]" : "text-[#C2BEB6] hover:text-[#F5F2EB]"
            }`}
          >
            {active && (
              <span
                aria-hidden="true"
                className="absolute inset-x-4 top-0 h-[2.5px] rounded-b-full bg-[#E6B84C]"
              />
            )}
            {tab.icon(active)}
            <span className="leading-none">{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
