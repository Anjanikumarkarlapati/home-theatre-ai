"use client";

import React from "react";

export type MobileNavTab = "home" | "taste" | "filters" | "search" | "profile";

interface MobileBottomNavProps {
  activeTab: MobileNavTab;
  activeFilterCount?: number;
  onSelect: (tab: MobileNavTab) => void;
}

/**
 * Strictly 5 equal tabs inside #ht-bottom-nav, each >=52px height touch target.
 * Crisp 20px SVG icons, active filter count badge, zero backdrop-filter: blur.
 */
export function MobileBottomNav({
  activeTab,
  activeFilterCount = 0,
  onSelect,
}: MobileBottomNavProps) {
  const tabs: Array<{ key: MobileNavTab; label: string; icon: React.ReactNode }> = [
    {
      key: "home",
      label: "Home",
      icon: (
        <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
          <path
            d="M3.5 9.2 10 3.8l6.5 5.4v6.6a1 1 0 0 1-1 1h-3.8v-4.3H8.3v4.3H4.5a1 1 0 0 1-1-1V9.2Z"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
        </svg>
      ),
    },
    {
      key: "taste",
      label: "Taste",
      icon: (
        <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
          <path
            d="m10 3.2 2.1 4.4 4.8.7-3.5 3.3.8 4.8L10 14.1l-4.2 2.3.8-4.8-3.5-3.3 4.8-.7L10 3.2Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>
      ),
    },
    {
      key: "filters",
      label: "Filters",
      icon: (
        <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
          <path
            d="M3.5 5.5h13M6 10h8M8.5 14.5h3"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      ),
    },
    {
      key: "search",
      label: "Search",
      icon: (
        <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
          <circle cx="9" cy="9" r="5.3" stroke="currentColor" strokeWidth="1.7" />
          <path d="m13.2 13.2 3.3 3.3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      ),
    },
    {
      key: "profile",
      label: "Profile",
      icon: (
        <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
          <circle cx="10" cy="7" r="3.2" stroke="currentColor" strokeWidth="1.7" />
          <path
            d="M4.2 16.5a5.8 5.8 0 0 1 11.6 0"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </svg>
      ),
    },
  ];

  return (
    <nav
      id="ht-bottom-nav"
      aria-label="Mobile Navigation"
      className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-[#f0ebe1]/12 bg-[#141210] pb-[env(safe-area-inset-bottom)] md:hidden"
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
            className={`relative flex min-h-[56px] flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-semibold transition-colors ${
              active ? "text-[#e66c49]" : "text-[#b5ada0]"
            }`}
          >
            <span className="relative flex items-center justify-center">
              {tab.icon}
              {tab.key === "filters" && activeFilterCount > 0 && (
                <span className="absolute -right-2.5 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#e66c49] px-1 text-[10px] font-bold text-[#0e0d0b]">
                  {activeFilterCount}
                </span>
              )}
            </span>
            <span>{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
