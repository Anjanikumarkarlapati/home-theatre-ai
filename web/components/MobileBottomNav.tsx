"use client";

import React from "react";

export type MobileNavTab = "home" | "search" | "list" | "profile";

interface MobileBottomNavProps {
  activeTab: MobileNavTab;
  onSelect: (tab: MobileNavTab) => void;
}

/**
 * Four primary destinations matching the cross-device design thesis.
 * Crisp 20px SVG icons, active filter count badge, zero backdrop-filter: blur.
 */
export function MobileBottomNav({
  activeTab,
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
      key: "list",
      label: "My List",
      icon: (
        <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
          <path d="M5 3.5h10v13l-5-3-5 3v-13Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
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
      className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t border-[#f0ebe1]/12 bg-[#141210] pb-[env(safe-area-inset-bottom)] md:hidden"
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
            className={`relative flex min-h-[56px] flex-col items-center justify-center gap-0.5 px-1 text-xs font-semibold transition-colors ${
              active ? "text-[#e66c49]" : "text-[#b5ada0]"
            }`}
          >
            <span className="relative flex items-center justify-center">
              {tab.icon}
            </span>
            <span>{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
