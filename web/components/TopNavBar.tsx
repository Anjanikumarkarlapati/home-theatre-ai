"use client";

import React, { useEffect, useRef, useState } from "react";
import { PWAInstallButton } from "@/components/PWAInstallButton";
import { SyncStatusPill } from "@/components/SyncStatusPill";
import { withBasePath } from "@/lib/apiClient";
import type { NavLayoutMode } from "@/lib/uiPreferences";
import { useMagneticHover } from "@/lib/useApplePhysics";

export type AppDestination = "home" | "search" | "similar" | "list";

interface TopNavBarProps {
  activeDestination: AppDestination;
  onSelectDestination: (dest: AppDestination) => void;
  navLayout: NavLayoutMode;
  autoMinimizeBar: boolean;
  isTv: boolean;
  tvEdition?: boolean;
  isGuest: boolean;
  profileName: string;
  profileAvatarUrl?: string | null;
  profileEmail?: string | null;
  voiceListening?: boolean;
  voiceLabel: string;
  watchlistCount: number;
  dubbedCount?: number;
  pinnedOtts: string[];
  activePlatform: string;
  onSelectPlatform: (platform: string) => void;
  onOpenVoice: () => void;
  onOpenAccount: () => void;
  onLockSwitch: () => void;
  syncStatus?: {
    mode: "device_local" | "neon_central";
    pendingCount: number;
    syncing?: boolean;
    needsReconnect: boolean;
    error?: string | null;
    onReconnect?: () => void;
    onRetry?: () => void;
  };
}

const DESTINATIONS: Array<{ key: AppDestination; label: string }> = [
  { key: "home", label: "Home" },
  { key: "search", label: "Search" },
  { key: "similar", label: "Similar" },
  { key: "list", label: "My List" },
];

/**
 * Real Apple TV 3-Zone Top Navigation Bar + optional GPU-only Collapsible Side Drawer.
 * - Zero layout-reflow width animations (drawer uses translate3d only).
 * - Liquid Glass on Desktop/Tablet; solid matte #0D0D0D with >=48px D-pad targets on Smart TV.
 * - Scroll-aware auto-minimize via compositor transform/opacity when enabled.
 */
export function TopNavBar({
  activeDestination,
  onSelectDestination,
  navLayout,
  autoMinimizeBar,
  isTv,
  tvEdition = false,
  isGuest,
  profileName,
  profileAvatarUrl,
  profileEmail,
  voiceListening = false,
  voiceLabel,
  watchlistCount,
  pinnedOtts,
  activePlatform,
  onSelectPlatform,
  onOpenVoice,
  onOpenAccount,
  onLockSwitch,
  syncStatus,
}: TopNavBarProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [compactScroll, setCompactScroll] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const lastScrollYRef = useRef(0);
  const voiceMag = useMagneticHover<HTMLButtonElement>(2.5);
  const accountMag = useMagneticHover<HTMLButtonElement>(2.5);

  useEffect(() => {
    setAvatarFailed(false);
  }, [profileAvatarUrl]);

  const showDrawerTrigger = navLayout === "drawer";

  useEffect(() => {
    if (!autoMinimizeBar || isTv) {
      setCompactScroll(false);
      return;
    }
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(() => {
        ticking = false;
        const y = window.scrollY;
        const delta = y - lastScrollYRef.current;
        if (y < 48) {
          setCompactScroll(false);
        } else if (delta > 10 && y > 120) {
          setCompactScroll(true);
        } else if (delta < -8) {
          setCompactScroll(false);
        }
        lastScrollYRef.current = y;
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [autoMinimizeBar, isTv]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "GoBack" || e.keyCode === 10009 || e.keyCode === 461) {
        e.preventDefault();
        setDrawerOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  const initial = (profileName || "G").trim().slice(0, 1).toUpperCase();

  return (
    <>
      {/* Desktop, Landscape Tablet & Smart TV Top Navigation Bar */}
      <header
        id="ht-top-nav"
        aria-label="Primary Navigation"
        className={`ht-desktop-topbar ht-glass ht-scroll-edge-top sticky top-0 z-40 hidden border-b transition-transform duration-200 md:block ${
          compactScroll ? "-translate-y-1.5 opacity-95" : "translate-y-0 opacity-100"
        }`}
        style={{
          paddingLeft: "var(--tv-safe-x)",
          paddingRight: "var(--tv-safe-x)",
        }}
      >
        <div
          data-rail-id="top-nav-tabs"
          className={`mx-auto flex max-w-[var(--stage-max-width)] items-center justify-between gap-2 lg:gap-4 ${
            isTv ? "h-[76px]" : "h-[56px] lg:h-[60px]"
          }`}
        >
          {/* Left Zone: Brand & optional Drawer button */}
          <div className="flex shrink-0 items-center gap-3">
            {showDrawerTrigger && (
              <button
                type="button"
                data-rail-item="true"
                aria-label="Open navigation drawer"
                aria-expanded={drawerOpen}
                onClick={() => setDrawerOpen(true)}
                className="flex h-11 w-11 items-center justify-center rounded-xl text-[#B3B3B3] transition-colors hover:bg-white/[0.08] hover:text-white"
              >
                <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
                  <path
                    d="M3.5 5.5h13M3.5 10h13M3.5 14.5h9"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            )}
            <button
              type="button"
              data-rail-item="true"
              onClick={() => onSelectDestination("home")}
              className="flex items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition-opacity hover:opacity-90"
            >
              <img
                src={withBasePath("/logo.svg")}
                alt=""
                aria-hidden="true"
                width={isTv ? 36 : 28}
                height={isTv ? 36 : 28}
                decoding="async"
                className={isTv ? "h-9 w-9 shrink-0 rounded-lg" : "h-7 w-7 shrink-0 rounded-lg"}
              />
              <span
                className={`whitespace-nowrap font-bold tracking-[-0.02em] text-white ${
                  isTv ? "text-[22px]" : "text-[16px]"
                }`}
              >
                Cine<span className="text-[#E50914]">Q</span>
              </span>
              {(isTv || tvEdition) && (
                <span className="ht-tv-badge" aria-label="TV Cinema Edition">
                  TV
                </span>
              )}
            </button>
          </div>

          {/* Center Zone: 4 clean Apple TV single-line destinations */}
          <nav
            aria-label="Sections"
            className={`flex items-center ${isTv ? "gap-2.5" : "gap-1 lg:gap-2"}`}
          >
            {DESTINATIONS.map((dest) => {
              const active = activeDestination === dest.key;
              return (
                <button
                  key={dest.key}
                  type="button"
                  data-rail-item="true"
                  data-nav-dest={dest.key}
                  aria-current={active ? "page" : undefined}
                  onClick={() => onSelectDestination(dest.key)}
                  className={`relative flex items-center gap-1.5 whitespace-nowrap rounded-xl font-semibold tracking-[-0.01em] transition-colors duration-150 active:scale-[0.97] ${
                    isTv
                      ? "min-h-[50px] px-5 text-[18px]"
                      : "min-h-[44px] px-2.5 text-sm lg:px-4 lg:text-[15px]"
                  } ${
                    active
                      ? "bg-white/[0.15] text-white"
                      : "text-[#C8C8CE] hover:bg-white/[0.08] hover:text-white"
                  }`}
                >
                  <span>{dest.label}</span>
                  {dest.key === "list" && watchlistCount > 0 && (
                    <span className="ht-tabular text-xs font-semibold text-[#B3B3B3]">
                      {watchlistCount}
                    </span>
                  )}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-4 bottom-0.5 h-[2.5px] rounded-full bg-[#E50914]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right Zone: Sync Health + PWA Install + Voice Mic + Account Avatar */}
          <div className="flex shrink-0 items-center gap-2.5">
            {syncStatus &&
              (syncStatus.mode === "neon_central" ||
                syncStatus.needsReconnect ||
                Boolean(syncStatus.error) ||
                syncStatus.pendingCount > 0) && (
                <div className="hidden lg:block">
                  <SyncStatusPill {...syncStatus} />
                </div>
              )}

            {!isTv && <PWAInstallButton compact className="hidden xl:inline-flex" />}

            <button
              type="button"
              id="ht-top-voice-btn"
              data-rail-item="true"
              aria-label={voiceLabel}
              title={voiceLabel}
              onClick={onOpenVoice}
              {...voiceMag}
              className={`ht-magnetic relative flex items-center justify-center rounded-full border transition-colors active:scale-[0.95] ${
                isTv ? "h-12 w-12" : "h-11 w-11"
              } ${
                voiceListening
                  ? "ht-voice-pulse border-[#F5C518]/60 bg-[#232323] text-[#F5C518]"
                  : "border-white/[0.12] bg-white/[0.06] text-white hover:bg-white/[0.14]"
              }`}
            >
              <svg viewBox="0 0 20 20" fill="none" className="h-[18px] w-[18px]" aria-hidden="true">
                <rect x="7.5" y="3" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.7" />
                <path
                  d="M4.8 9.8a5.2 5.2 0 0 0 10.4 0M10 15v2.4M7.5 17.4h5"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                />
              </svg>
            </button>

            <button
              type="button"
              id="ht-top-account-btn"
              data-rail-item="true"
              aria-label={`Account & Settings (${profileName})`}
              onClick={onOpenAccount}
              {...accountMag}
              className={`ht-magnetic flex items-center gap-2.5 rounded-full border border-white/[0.12] bg-white/[0.06] py-1 pl-1.5 pr-3.5 text-left transition-colors hover:bg-white/[0.14] active:scale-[0.97] ${
                isTv ? "min-h-[48px]" : "min-h-[44px]"
              }`}
            >
              {profileAvatarUrl && !avatarFailed ? (
                <img
                  src={profileAvatarUrl}
                  alt=""
                  width={28}
                  height={28}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarFailed(true)}
                  className="h-7 w-7 rounded-full object-cover"
                />
              ) : (
                <span
                  className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold text-white ${
                    isGuest ? "bg-[#2D2D2D]" : "bg-[#E50914]"
                  }`}
                >
                  {initial}
                </span>
              )}
              <span
                className={`max-w-[92px] truncate whitespace-nowrap font-semibold text-white lg:max-w-[140px] ${
                  isTv ? "text-base" : "text-sm"
                }`}
              >
                {profileName}
              </span>
              {isGuest && (
                <span className="text-xs font-medium text-[#9CA3AF]">Guest</span>
              )}
            </button>

            <button
              type="button"
              id="ht-lock-switch-btn"
              data-rail-item="true"
              aria-label="Switch Account"
              title="Switch Account"
              onClick={onLockSwitch}
              className={`hidden items-center rounded-xl px-3 font-medium text-[#B3B3B3] transition-colors hover:bg-white/[0.08] hover:text-white md:inline-flex ${
                isTv ? "min-h-[48px] text-sm" : "min-h-[44px] text-xs"
              }`}
            >
              Switch
            </button>
          </div>
        </div>
        {isTv && (
          <div
            id="ht-tv-remote-hints"
            aria-label="TV remote controls"
            className="mx-auto flex max-w-[var(--stage-max-width)] items-center justify-between border-t border-[#F5C518]/20 py-2 text-[15px] font-medium text-[#D4D4D8]"
          >
            <span>
              <span className="font-bold text-[#F5C518]">D-Pad</span> Move ·{" "}
              <span className="font-bold text-[#F5C518]">OK</span> Open ·{" "}
              <span className="font-bold text-[#F5C518]">Back</span> Return
            </span>
            <span className="text-[#B3B3B3]">Keys 1–9 Quick Moods · QR Mic &amp; Google Sync Ready</span>
          </div>
        )}
      </header>

      {/* Mobile & Portrait Tablet Compact Top Header (<= 52px height) */}
      <header
        aria-label="Mobile Header"
        className="ht-mobile-header ht-glass sticky top-0 z-40 flex items-center justify-between border-b px-4 py-2 md:hidden"
        style={{ paddingTop: "max(0.5rem, env(safe-area-inset-top))" }}
      >
        <button
          type="button"
          onClick={() => onSelectDestination("home")}
          className="flex min-h-[44px] items-center gap-2 text-left"
        >
          <img
            src={withBasePath("/logo.svg")}
            alt=""
            aria-hidden="true"
            width={24}
            height={24}
            decoding="async"
            className="h-6 w-6 rounded-md"
          />
          <span className="whitespace-nowrap text-[15px] font-bold tracking-[-0.02em] text-white">
            Cine<span className="text-[#E50914]">Q</span>
          </span>
        </button>

        <div className="flex items-center gap-2">
          {syncStatus && (syncStatus.needsReconnect || Boolean(syncStatus.error)) && (
            <SyncStatusPill {...syncStatus} />
          )}
          <PWAInstallButton compact />
          <button
            type="button"
            aria-label={voiceLabel}
            onClick={onOpenVoice}
            className={`relative flex h-11 w-11 items-center justify-center rounded-full border transition-transform active:scale-[0.94] ${
              voiceListening
                ? "ht-voice-pulse border-[#F5C518]/60 bg-[#232323] text-[#F5C518]"
                : "border-white/[0.12] bg-white/[0.06] text-white"
            }`}
          >
            <svg viewBox="0 0 20 20" fill="none" className="h-[18px] w-[18px]" aria-hidden="true">
              <rect x="7.5" y="3" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.7" />
              <path
                d="M4.8 9.8a5.2 5.2 0 0 0 10.4 0M10 15v2.4M7.5 17.4h5"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              />
            </svg>
          </button>

          <button
            type="button"
            aria-label={`Account & Settings (${profileName})`}
            onClick={onOpenAccount}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-white/[0.14] bg-white/[0.08] active:scale-[0.94]"
          >
            {profileAvatarUrl && !avatarFailed ? (
              <img
                src={profileAvatarUrl}
                alt={profileName}
                width={32}
                height={32}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="h-8 w-8 rounded-full object-cover"
              />
            ) : (
              <span
                className={`flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold text-white ${
                  isGuest ? "bg-[#2D2D2D]" : "bg-[#E50914]"
                }`}
              >
                {initial}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* Optional GPU-only Collapsible Side Drawer (Apple .sidebarAdaptable pattern, zero layout reflow) */}
      <div
        aria-hidden={!drawerOpen}
        className={`fixed inset-0 z-50 transition-opacity duration-200 ${
          drawerOpen ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        <div
          className="absolute inset-0 bg-black/70"
          onClick={() => setDrawerOpen(false)}
        />
        <aside
          role="dialog"
          aria-modal={drawerOpen}
          aria-label="Navigation Drawer"
          className={`ht-glass-elevated absolute inset-y-0 left-0 flex w-[288px] max-w-[85vw] flex-col border-r p-5 transition-transform duration-250 ${
            drawerOpen ? "translate-x-0" : "-translate-x-full"
          }`}
          style={{ transitionTimingFunction: "var(--ease-apple-smooth)" }}
        >
          <div className="mb-6 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <img
                src={withBasePath("/logo.svg")}
                alt=""
                width={28}
                height={28}
                loading="lazy"
                decoding="async"
                className="h-7 w-7 rounded-lg"
              />
              <span className="text-base font-bold text-white">Cine<span className="text-[#E50914]">Q</span></span>
            </div>
            <button
              type="button"
              aria-label="Close drawer"
              onClick={() => setDrawerOpen(false)}
              className="flex h-11 w-11 items-center justify-center rounded-xl text-[#B3B3B3] hover:bg-white/[0.08] hover:text-white"
            >
              ×
            </button>
          </div>

          <div className="space-y-1">
            {DESTINATIONS.map((dest) => {
              const active = activeDestination === dest.key;
              return (
                <button
                  key={dest.key}
                  type="button"
                  onClick={() => {
                    onSelectDestination(dest.key);
                    setDrawerOpen(false);
                  }}
                  className={`flex min-h-[46px] w-full items-center justify-between rounded-xl px-3.5 text-left text-[15px] font-semibold transition-colors ${
                    active
                      ? "bg-[#E50914] text-white"
                      : "text-[#B3B3B3] hover:bg-white/[0.07] hover:text-white"
                  }`}
                >
                  <span>{dest.label}</span>
                  {dest.key === "list" && watchlistCount > 0 && (
                    <span className="ht-tabular text-xs opacity-80">{watchlistCount}</span>
                  )}
                </button>
              );
            })}
          </div>

          {pinnedOtts.length > 0 && (
            <div className="mt-6 border-t border-white/[0.08] pt-5">
              <p className="mb-2.5 px-2 text-xs font-semibold uppercase tracking-wider text-[#8C8C8C]">
                Pinned OTT Apps
              </p>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onSelectPlatform("ALL");
                    onSelectDestination("home");
                    setDrawerOpen(false);
                  }}
                  className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    activePlatform === "ALL"
                      ? "bg-white text-black"
                      : "bg-white/[0.06] text-[#B3B3B3] hover:text-white"
                  }`}
                >
                  All Apps
                </button>
                {pinnedOtts.map((ott) => (
                  <button
                    key={ott}
                    type="button"
                    onClick={() => {
                      onSelectPlatform(ott);
                      onSelectDestination("home");
                      setDrawerOpen(false);
                    }}
                    className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                      activePlatform === ott
                        ? "bg-white text-black"
                        : "bg-white/[0.06] text-[#B3B3B3] hover:text-white"
                    }`}
                  >
                    {ott}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-auto border-t border-white/[0.08] pt-4">
            <button
              type="button"
              onClick={() => {
                setDrawerOpen(false);
                onOpenAccount();
              }}
              className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-white/[0.06]"
            >
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white ${
                  isGuest ? "bg-[#2D2D2D]" : "bg-[#E50914]"
                }`}
              >
                {initial}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-white">{profileName}</p>
                <p className="truncate text-xs text-[#8C8C8C]">
                  {isGuest ? "Guest · Browser only" : profileEmail || "Account & Settings"}
                </p>
              </div>
            </button>
          </div>
        </aside>
      </div>
    </>
  );
}
