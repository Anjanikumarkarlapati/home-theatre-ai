"use client";

import React from "react";

interface MobileBottomNavProps {
  activeTab: "home" | "taste" | "muse" | "search" | "profile";
  onSelect: (tab: "home" | "taste" | "muse" | "search" | "profile") => void;
}

/**
 * Strictly <=5 tabs inside #ht-bottom-nav, each >=44x44px touch target.
 * Zero backdrop-filter: blur.
 */
export function MobileBottomNav({ activeTab, onSelect }: MobileBottomNavProps) {
  const tabs: Array<{ key: MobileBottomNavProps["activeTab"]; label: string }> = [
    { key: "home", label: "Home" },
    { key: "taste", label: "Taste" },
    { key: "muse", label: "Muse" },
    { key: "search", label: "Search" },
    { key: "profile", label: "Profile" },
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
            onClick={() => onSelect(tab.key)}
            className={`flex min-h-[52px] flex-col items-center justify-center px-1 text-[11px] font-semibold transition-colors ${
              active ? "text-[#e66c49]" : "text-[#b5ada0]"
            }`}
          >
            <span
              className={`mb-1 h-1 w-6 rounded-full ${active ? "bg-[#e66c49]" : "bg-transparent"}`}
            />
            <span>{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
