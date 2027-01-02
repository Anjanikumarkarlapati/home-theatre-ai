"use client";

import React, { useEffect, useRef, useState } from "react";
import { hashPassword, verifyPassword } from "@/lib/passwordHash";
import { validateNewPasswordPair } from "@/lib/passwordValidation";
import { ApiError, setProfilePasswordRemote } from "@/lib/apiClient";
import { isApiBaseConfigured } from "@/lib/authClient";
import { isNeonAuthConfigured } from "@/lib/neonAuth";
import {
  addCustomItem,
  isGoogleProfile,
  isGuestProfile,
  updateProfileDisplayName,
} from "@/lib/profileStore";
import { isTvBackKeyEvent, moveSpatialFocus, trapFocusInContainer } from "@/lib/spatialNav";
import { normalizeTvKey } from "@/lib/tvBridge";
import { FastTransferWorkspace } from "@/components/FastTransferWorkspace";
import { PWAInstallButton } from "@/components/PWAInstallButton";
import { OTTImportHubModal } from "@/components/OTTImportHubModal";
import type { TvOverrideMode } from "@/lib/deviceProfile";
import type { SyncState } from "@/lib/syncStateMachine";
import type { Movie, Profile } from "@/lib/types";
import {
  DEFAULT_PINNED_OTTS,
  DEFAULT_UI_PREFERENCES,
  type ContinueWatchingArtStyle,
  type NavLayoutMode,
  type TextScaleMode,
  type UiPreferences,
} from "@/lib/uiPreferences";

const ALL_PINNABLE_OTTS = [
  "Netflix",
  "Prime Video",
  "JioHotstar",
  "Aha",
  "Zee5",
  "SonyLIV",
  "Sun NXT",
  "ETV Win",
  "Apple TV+",
  "MUBI",
];

interface PlusProfileModalProps {
  open: boolean;
  initialTab?: "display" | "library" | "security";
  profile: Profile;
  allMovies: Movie[];
  syncState?: SyncState;
  uiPrefs?: UiPreferences;
  onUpdateUiPrefs?: (next: UiPreferences) => void;
  tvOverride?: TvOverrideMode;
  onChangeTvOverride?: (next: TvOverrideMode) => void;
  isTv?: boolean;
  guestMergeCandidate?: Profile | null;
  onMergeGuestHistory?: (guestId: string) => void;
  onResetGuestData?: () => void;
  onSignInGoogle?: () => void;
  onToggleSyncOptIn?: (enabled: boolean) => void;
  onClose: () => void;
  onUpdateProfile: (next: Profile) => void;
  onLockSwitch: () => void;
}

export function PlusProfileModal({
  open,
  initialTab = "display",
  profile,
  allMovies,
  syncState,
  uiPrefs = DEFAULT_UI_PREFERENCES,
  onUpdateUiPrefs,
  tvOverride = "auto",
  onChangeTvOverride,
  isTv = false,
  guestMergeCandidate = null,
  onMergeGuestHistory,
  onResetGuestData,
  onSignInGoogle,
  onToggleSyncOptIn,
  onClose,
  onUpdateProfile,
  onLockSwitch,
}: PlusProfileModalProps) {
  const isGuest = isGuestProfile(profile);
  const isGoogle = isGoogleProfile(profile);

  const [tab, setTab] = useState<"display" | "library" | "security">(
    isGuest && initialTab === "security" ? "display" : initialTab
  );
  const [ottImportOpen, setOttImportOpen] = useState(false);
  const [confirmGuestReset, setConfirmGuestReset] = useState(false);
  const [editUsername, setEditUsername] = useState(profile.name);

  const [customTitle, setCustomTitle] = useState("");
  const [customYear, setCustomYear] = useState("2025");
  const [customLang, setCustomLang] = useState("te");
  const [customStars, setCustomStars] = useState(5);
  const [currentPass, setCurrentPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [showCurrentPass, setShowCurrentPass] = useState(false);
  const [showNewPass, setShowNewPass] = useState(false);
  const [showConfirmPass, setShowConfirmPass] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setEditUsername(profile.name);
  }, [profile.name, open]);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) {
      setConfirmGuestReset(false);
      setStatus(null);
      return;
    }
    setTab(isGuest && initialTab === "security" ? "display" : initialTab);
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const cleanup = trapFocusInContainer(panelRef.current);
    const first = panelRef.current?.querySelector<HTMLElement>("button, input");
    first?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || isTvBackKeyEvent(event)) {
        event.preventDefault();
        closeRef.current();
        return;
      }
      const target = event.target as HTMLElement | null;
      const inTextInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;
      if (inTextInput) return;
      const action = normalizeTvKey(event.key, event.keyCode);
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
        if (moved) event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cleanup();
      window.removeEventListener("keydown", onKeyDown);
      restoreFocusRef.current?.focus();
    };
  }, [open, isGuest, isTv, initialTab]);

  if (!open) return null;

  const updatePref = <K extends keyof UiPreferences>(key: K, value: UiPreferences[K]) => {
    onUpdateUiPrefs?.({ ...uiPrefs, [key]: value });
  };

  const togglePinnedOtt = (ott: string) => {
    const exists = uiPrefs.pinnedOtts.includes(ott);
    const next = exists
      ? uiPrefs.pinnedOtts.filter((o) => o !== ott)
      : [...uiPrefs.pinnedOtts, ott];
    updatePref("pinnedOtts", next.length > 0 ? next : [...DEFAULT_PINNED_OTTS]);
  };

  const toggleConnectedOtt = (ott: string) => {
    const current = uiPrefs.connectedOtts ?? [];
    const exists = current.includes(ott);
    const next = exists ? current.filter((o) => o !== ott) : [...current, ott];
    updatePref("connectedOtts", next);
  };

  const handleAddCustom = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customTitle.trim()) return;
    const next = addCustomItem(profile, {
      title: customTitle.trim(),
      year: customYear.trim() || "2025",
      genres: [],
      lang_code: customLang,
      stars: customStars,
    });
    onUpdateProfile(next);
    setCustomTitle("");
    setStatus({ kind: "ok", text: "Saved custom title to your library." });
  };

  const pwCheck = validateNewPasswordPair(newPass, confirmPass, { optional: false });

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pwCheck.valid) {
      setStatus({
        kind: "error",
        text: pwCheck.confirmError || pwCheck.error || "Check your password entries.",
      });
      return;
    }
    if (profile.passwordHash && !currentPass) {
      setStatus({ kind: "error", text: "Enter your current password first." });
      return;
    }
    if (profile.passwordHash && profile.passwordHash.startsWith("pbkdf2_sha256$")) {
      const ok = await verifyPassword(currentPass, profile.passwordHash);
      if (!ok) {
        setStatus({ kind: "error", text: "Current password did not match." });
        return;
      }
    }
    let syncedRemote = false;
    if (isApiBaseConfigured() && syncState?.optInEnabled) {
      try {
        await setProfilePasswordRemote(
          profile.id,
          newPass,
          currentPass || undefined,
          confirmPass
        );
        syncedRemote = true;
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.status === 429) {
            setStatus({ kind: "error", text: "Too many attempts. Please wait and try again." });
            return;
          }
          if (
            err.status === 400 ||
            err.status === 401 ||
            err.status === 403 ||
            err.status === 422
          ) {
            setStatus({
              kind: "error",
              text:
                err.status === 403
                  ? "Re-authenticate with your password before changing security settings."
                  : "Current password was rejected or passwords did not match.",
            });
            return;
          }
        }
      }
    }
    const hash = await hashPassword(newPass);
    onUpdateProfile({ ...profile, accountType: "household", passwordHash: hash });
    setCurrentPass("");
    setNewPass("");
    setConfirmPass("");
    setShowCurrentPass(false);
    setShowNewPass(false);
    setShowConfirmPass(false);
    setStatus({
      kind: "ok",
      text: syncedRemote ? "Password updated and synced to cloud." : "Password updated locally.",
    });
  };

  const syncOptIn = Boolean(syncState?.optInEnabled);
  const ratedCount = Object.keys(profile.data.ratings || {}).length;
  const watchedCount = profile.data.watched?.length || 0;
  const watchlistCount = profile.data.watchlist?.length || 0;
  const countUniqueSavedItems = (data: Profile["data"]): number => {
    const ids = new Set<string>();
    for (const k of Object.keys(data.ratings || {})) {
      if (k) ids.add(k);
    }
    for (const id of data.watchlist || []) ids.add(String(id));
    for (const id of data.watched || []) ids.add(String(id));
    for (const id of data.likes || []) ids.add(String(id));
    for (const id of data.dislikes || []) ids.add(String(id));
    for (const item of data.customItems || []) ids.add(String(item.id));
    for (const entry of data.inProgress || []) ids.add(String(entry.movie_id));
    return ids.size + (data.pendingShares?.length || 0);
  };
  const guestSavedCount = countUniqueSavedItems(profile.data);
  const guestCandidateCount = guestMergeCandidate
    ? countUniqueSavedItems(guestMergeCandidate.data)
    : 0;

  const renderDisplayAndNavSettings = () => (
    <div className="space-y-4">
      {/* Navigation Layout */}
      <div className="rounded-xl border border-white/[0.08] bg-[#141414] p-3.5">
        <div className="text-xs font-semibold text-white">Navigation Bar Style</div>
        <p className="mt-0.5 text-xs text-[#8C8C8C]">
          Choose the Apple TV top bar or add a collapsible slide-over drawer.
        </p>
        <div className="mt-2.5 grid grid-cols-3 gap-1.5">
          {(
            [
              { key: "auto", label: "Auto" },
              { key: "top", label: "Top Bar" },
              { key: "drawer", label: "Top + Drawer" },
            ] as Array<{ key: NavLayoutMode; label: string }>
          ).map((opt) => (
            <button
              key={opt.key}
              type="button"
              aria-pressed={uiPrefs.navLayout === opt.key}
              onClick={() => updatePref("navLayout", opt.key)}
              className={`min-h-[44px] rounded-lg px-2 text-xs font-semibold transition-colors ${
                uiPrefs.navLayout === opt.key
                  ? "bg-white text-black"
                  : "bg-white/[0.06] text-[#B3B3B3] hover:text-white"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Continue Watching Artwork Segregation */}
      <div className="rounded-xl border border-white/[0.08] bg-[#141414] p-3.5">
        <div className="text-xs font-semibold text-white">Continue Watching Artwork</div>
        <p className="mt-0.5 text-xs text-[#8C8C8C]">
          Apple TV uses 16:9 Still Frames by default, or switch to 2:3 Poster Art.
        </p>
        <div className="mt-2.5 grid grid-cols-2 gap-1.5">
          {(
            [
              { key: "still", label: "16:9 Still Frame" },
              { key: "poster", label: "2:3 Poster Art" },
            ] as Array<{ key: ContinueWatchingArtStyle; label: string }>
          ).map((opt) => (
            <button
              key={opt.key}
              type="button"
              aria-pressed={uiPrefs.continueWatchingArt === opt.key}
              onClick={() => updatePref("continueWatchingArt", opt.key)}
              className={`min-h-[44px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                uiPrefs.continueWatchingArt === opt.key
                  ? "bg-white text-black"
                  : "bg-white/[0.06] text-[#B3B3B3] hover:text-white"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Typography & Readability */}
      <div className="rounded-xl border border-white/[0.08] bg-[#141414] p-3.5">
        <div className="text-xs font-semibold text-white">Text Size &amp; Readability</div>
        <div className="mt-2.5 grid grid-cols-3 gap-1.5">
          {(
            [
              { key: "standard", label: "Standard" },
              { key: "large", label: "Large" },
              { key: "easy", label: "Easy Mode" },
            ] as Array<{ key: TextScaleMode; label: string }>
          ).map((opt) => (
            <button
              key={opt.key}
              type="button"
              aria-pressed={uiPrefs.textScale === opt.key}
              onClick={() => updatePref("textScale", opt.key)}
              className={`min-h-[44px] rounded-lg px-2 text-xs font-semibold transition-colors ${
                uiPrefs.textScale === opt.key
                  ? "bg-white text-black"
                  : "bg-white/[0.06] text-[#B3B3B3] hover:text-white"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Motion, Glass & Hero Switches */}
      <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-[#141414]">
        {[
          {
            key: "autoMinimizeBar" as const,
            title: "Auto-Minimize Top Bar on Scroll",
            desc: "Subtly tucks the top bar when scrolling deep into movie rails",
            value: uiPrefs.autoMinimizeBar,
          },
          {
            key: "autoPlayHero" as const,
            title: "Auto-Rotate Hero Spotlight",
            desc: "Cycles featured titles gently every 8 seconds",
            value: uiPrefs.autoPlayHero,
          },
          {
            key: "reduceTransparency" as const,
            title: "Reduce Transparency (High Contrast)",
            desc: "Uses solid matte dark surfaces instead of translucent Liquid Glass",
            value: uiPrefs.reduceTransparency,
          },
          {
            key: "reduceMotion" as const,
            title: "Reduce Motion",
            desc: "Disables 3D tilt, specular glare, and spring transitions",
            value: uiPrefs.reduceMotion,
          },
        ].map((item) => (
          <div key={item.key} className="flex items-center justify-between gap-3 p-3.5">
            <div>
              <div className="text-xs font-semibold text-white">{item.title}</div>
              <div className="mt-0.5 text-xs text-[#8C8C8C]">{item.desc}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={item.value}
              aria-label={item.title}
              onClick={() => updatePref(item.key, !item.value)}
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                item.value ? "bg-[#46D369]" : "bg-[#2C2C2E]"
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                  item.value ? "translate-x-6" : "translate-x-1"
                }`}
              />
            </button>
          </div>
        ))}
      </div>

      {/* Pinned Indian OTT Apps */}
      <div className="rounded-xl border border-white/[0.08] bg-[#141414] p-3.5">
        <div className="text-xs font-semibold text-white">Pinned Streaming Apps</div>
        <p className="mt-0.5 text-xs text-[#8C8C8C]">
          Apps shown in your quick-filter bar and navigation drawer.
        </p>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {ALL_PINNABLE_OTTS.map((ott) => {
            const active = uiPrefs.pinnedOtts.includes(ott);
            return (
              <button
                key={ott}
                type="button"
                aria-pressed={active}
                onClick={() => togglePinnedOtt(ott)}
                className={`min-h-[44px] rounded-lg px-3 text-xs font-medium transition-colors ${
                  active
                    ? "bg-[#E6B84C] text-[#09090B]"
                    : "bg-white/[0.06] text-[#B3B3B3] hover:text-white"
                }`}
              >
                {ott}
              </button>
            );
          })}
        </div>
      </div>

      {/* Connected OTT Subscriptions (prioritizes your active services without sharing credentials) */}
      <div className="rounded-xl border border-white/[0.08] bg-[#141414] p-3.5">
        <div className="text-xs font-semibold text-white">My Connected OTT Subscriptions</div>
        <p className="mt-0.5 text-xs text-[#8C8C8C]">
          Select apps you subscribe to so Choose Movie and recommendations prioritize instant watches. No account passwords needed.
        </p>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {ALL_PINNABLE_OTTS.map((ott) => {
            const active = (uiPrefs.connectedOtts ?? []).includes(ott);
            return (
              <button
                key={ott}
                type="button"
                aria-pressed={active}
                onClick={() => toggleConnectedOtt(ott)}
                className={`min-h-[44px] rounded-lg px-3 text-xs font-medium transition-colors ${
                  active
                    ? "bg-[#46D369] text-black font-semibold"
                    : "bg-white/[0.06] text-[#B3B3B3] hover:text-white"
                }`}
              >
                {active ? `✓ ${ott}` : ott}
              </button>
            );
          })}
        </div>
      </div>

      {/* Smart TV Mode Override */}
      {onChangeTvOverride && (
        <div className="rounded-xl border border-white/[0.08] bg-[#141414] p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-white">10-Foot Smart TV Mode</span>
            <span className="text-xs text-[#8C8C8C]">{isTv ? "Active" : "Standard"}</span>
          </div>
          <div className="mt-2.5 grid grid-cols-3 gap-1.5">
            {(
              [
                { key: "auto", label: "Auto Detect" },
                { key: "force-on", label: "Force TV" },
                { key: "force-off", label: "Off" },
              ] as Array<{ key: TvOverrideMode; label: string }>
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                aria-pressed={tvOverride === opt.key}
                onClick={() => onChangeTvOverride(opt.key)}
                className={`min-h-[44px] rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                  tvOverride === opt.key
                    ? "bg-white text-black"
                    : "bg-white/[0.06] text-[#B3B3B3] hover:text-white"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div
      id="ht-account-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`Account & Settings for ${profile.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/82 p-0 sm:items-center sm:p-4"
    >
      <div
        ref={panelRef}
        className={`max-h-[90dvh] w-full overflow-y-auto rounded-t-2xl border border-white/15 bg-[#181818] p-5 pb-[calc(20px+env(safe-area-inset-bottom))] text-white shadow-2xl transition-[max-width] sm:rounded-2xl sm:pb-5 ${
          tab === "library" ? "max-w-2xl" : "max-w-lg"
        }`}
      >
        <div className="mb-2 flex justify-center sm:hidden">
          <span className="h-1 w-10 rounded-full bg-white/25" aria-hidden="true" />
        </div>

        {/* Header */}
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold tracking-[-0.015em]">
            {isGuest ? "Guest Settings" : "Account & Settings"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-white/18 bg-[#141414] text-lg text-white hover:bg-white/10"
          >
            ×
          </button>
        </div>

        {/* Account Identity Summary Card */}
        <div className="mb-4 flex items-center gap-3.5 rounded-2xl border border-white/[0.08] bg-[#141414] p-3.5">
          {profile.avatarUrl ? (
            <img
              src={profile.avatarUrl}
              alt=""
              width={48}
              height={48}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="h-12 w-12 shrink-0 rounded-full object-cover"
            />
          ) : (
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-lg font-bold ${
                isGuest ? "bg-[#2C2C2E] text-white" : "bg-[#E6B84C] text-[#09090B]"
              }`}
            >
              {profile.name.charAt(0).toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-[15px] font-semibold text-white">{profile.name}</span>
              <span
                className={`text-xs font-semibold ${
                  isGoogle ? "text-[#46D369]" : isGuest ? "text-[#F5C518]" : "text-[#B3B3B3]"
                }`}
              >
                {isGoogle ? "Google Account" : isGuest ? "Guest Session" : "Household Account"}
              </span>
            </div>
            {profile.email && (
              <p className="truncate text-xs text-[#8C8C8C]">{profile.email}</p>
            )}
            <p className="ht-tabular mt-1 text-xs text-[#B3B3B3]">
              {ratedCount} rated · {watchedCount} watched · {watchlistCount} in My List
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const updated = updateProfileDisplayName(profile, editUsername);
                if (updated.name !== profile.name) {
                  onUpdateProfile(updated);
                  setStatus({ kind: "ok", text: `Username updated to "${updated.name}".` });
                }
              }}
              className="mt-2.5 flex items-center gap-2"
            >
              <input
                id="ht-edit-username-input"
                type="text"
                maxLength={40}
                value={editUsername}
                onChange={(e) => setEditUsername(e.target.value)}
                aria-label="Change username"
                placeholder="Change username"
                className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-white/15 bg-[#0D0D0D] px-3 text-xs text-white placeholder:text-[#8C8C8C] focus:border-white/40 focus:outline-none"
              />
              <button
                type="submit"
                id="ht-save-username-btn"
                className="min-h-[44px] shrink-0 rounded-lg bg-white/12 px-3.5 text-xs font-semibold text-white hover:bg-white/20"
              >
                Save
              </button>
            </form>
          </div>
        </div>

        {/* GUEST-SCOPED VIEW */}
        {isGuest ? (
          <div id="ht-guest-settings-panel" className="space-y-4">
            <div className="rounded-xl border border-[#F5C518]/30 bg-[#F5C518]/[0.06] p-3.5">
              <div className="text-xs font-semibold text-[#F5C518]">
                Browsing as Guest ({profile.name})
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[#B3B3B3]">
                Your ratings, My List, and display settings are stored only in this browser. Cloud
                sync, password management, and cross-profile tools are hidden in Guest mode.
              </p>
              {isNeonAuthConfigured() && !isTv && onSignInGoogle && (
                <button
                  type="button"
                  id="ht-guest-upgrade-google-btn"
                  onClick={onSignInGoogle}
                  className="mt-3 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-white px-4 text-xs font-semibold text-[#141414] hover:bg-[#E5E5E5]"
                >
                  {guestSavedCount > 0
                    ? `Sign in with Google & import ${guestSavedCount} ${guestSavedCount === 1 ? "item" : "items"}`
                    : "Sign in with Google"}
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { key: "display", label: "Display & Nav" },
                  { key: "library", label: "Export & Import" },
                ] as const
              ).map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => {
                    setTab(t.key);
                    setStatus(null);
                  }}
                  className={`min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                    tab === t.key
                      ? "bg-[#E6B84C] text-[#09090B]"
                      : "border border-white/12 bg-[#141414] text-[#B3B3B3] hover:text-white"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {tab === "library" ? (
              <FastTransferWorkspace
                profile={profile}
                allMovies={allMovies}
                onUpdateProfile={onUpdateProfile}
                onOpenAdvancedHub={() => setOttImportOpen(true)}
              />
            ) : (
              renderDisplayAndNavSettings()
            )}

            <div className="space-y-2.5 border-t border-white/10 pt-4">
              {onResetGuestData && (
                <>
                  {!confirmGuestReset ? (
                    <button
                      type="button"
                      id="ht-guest-reset-btn"
                      onClick={() => setConfirmGuestReset(true)}
                      className="min-h-[44px] w-full rounded-xl border border-white/12 bg-[#141414] text-xs font-semibold text-[#B3B3B3] hover:border-[#F40612]/50 hover:text-white"
                    >
                      Reset Guest Watch History &amp; Ratings
                    </button>
                  ) : (
                    <div className="flex items-center gap-2 rounded-xl border border-[#F40612]/40 bg-[#F40612]/10 p-2.5">
                      <span className="flex-1 text-xs text-white">Clear all local guest data?</span>
                      <button
                        type="button"
                        onClick={() => {
                          onResetGuestData();
                          setConfirmGuestReset(false);
                          setStatus({ kind: "ok", text: "Guest ratings and lists cleared." });
                        }}
                        className="min-h-[44px] rounded-lg bg-[#E6B84C] px-3.5 text-xs font-semibold text-[#09090B]"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmGuestReset(false)}
                        className="min-h-[44px] rounded-lg bg-white/10 px-3.5 text-xs font-medium text-white"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </>
              )}

              <button
                type="button"
                id="ht-guest-exit-btn"
                onClick={onLockSwitch}
                className="min-h-[48px] w-full rounded-xl border border-white/18 bg-[#232323] text-sm font-semibold text-white hover:bg-[#2d2d2d]"
              >
                Exit Guest &amp; Switch Account
              </button>
            </div>
          </div>
        ) : (
          /* SIGNED-IN GOOGLE OR PASSWORD-PROTECTED HOUSEHOLD ACCOUNT VIEW */
          <>
            <div className="mb-4 grid grid-cols-3 gap-2">
              {(
                [
                  { key: "display", label: "Display & Nav" },
                  { key: "library", label: "Library & Backup" },
                  { key: "security", label: "Security & Sync" },
                ] as const
              ).map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => {
                    setTab(t.key);
                    setStatus(null);
                  }}
                  className={`min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                    tab === t.key
                      ? "bg-[#E6B84C] text-[#09090B]"
                      : "border border-white/12 bg-[#141414] text-[#B3B3B3] hover:text-white"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {tab === "display" && (
              <div className="space-y-4">
                {!isTv && <PWAInstallButton className="w-full" />}
                {renderDisplayAndNavSettings()}
              </div>
            )}

            {tab === "library" && (
              <div className="space-y-4">
                {/* Optional post-login Guest Merge card (replaces annoying pre-login popup) */}
                {isGoogle && guestMergeCandidate && guestCandidateCount > 0 && onMergeGuestHistory && (
                  <div className="rounded-xl border border-[#46D369]/30 bg-[#46D369]/[0.06] p-3.5">
                    <div className="text-xs font-semibold text-[#46D369]">
                      Local guest history available
                    </div>
                    <p className="mt-1 text-xs text-[#B3B3B3]">
                      Merge {guestCandidateCount} saved items from &ldquo;{guestMergeCandidate.name}
                      &rdquo; into your Google account ({profile.name}). Your Google name and email
                      stay unchanged.
                    </p>
                    <button
                      type="button"
                      id="ht-merge-guest-btn"
                      onClick={() => {
                        onMergeGuestHistory(guestMergeCandidate.id);
                        setStatus({
                          kind: "ok",
                          text: `Merged local history from ${guestMergeCandidate.name}.`,
                        });
                      }}
                      className="mt-2.5 min-h-[44px] rounded-lg bg-[#46D369] px-3.5 text-xs font-semibold text-black hover:opacity-90"
                    >
                      Merge Local Guest History
                    </button>
                  </div>
                )}

                <FastTransferWorkspace
                  profile={profile}
                  allMovies={allMovies}
                  onUpdateProfile={onUpdateProfile}
                  onOpenAdvancedHub={() => setOttImportOpen(true)}
                />

                <details className="rounded-xl border border-white/[0.08] bg-[#131317] p-3.5">
                  <summary className="cursor-pointer select-none text-xs font-semibold text-white">
                    Add Custom Movie Manually
                  </summary>
                  <form onSubmit={handleAddCustom} className="mt-3 space-y-3">
                    <input
                      type="text"
                      value={customTitle}
                      onChange={(e) => setCustomTitle(e.target.value)}
                      placeholder="Movie title"
                      className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#181818] px-3 text-sm text-white"
                    />
                    <div className="grid grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={customYear}
                        onChange={(e) => setCustomYear(e.target.value)}
                        placeholder="Year"
                        className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#181818] px-3 text-sm text-white"
                      />
                      <select
                        value={customLang}
                        onChange={(e) => setCustomLang(e.target.value)}
                        className="min-h-[44px] rounded-xl border border-white/15 bg-[#181818] px-2 text-sm text-white"
                      >
                        <option value="te">Telugu</option>
                        <option value="hi">Hindi</option>
                        <option value="en">English</option>
                        <option value="ml">Malayalam</option>
                        <option value="ta">Tamil</option>
                      </select>
                      <select
                        value={customStars}
                        onChange={(e) => setCustomStars(Number(e.target.value))}
                        className="min-h-[44px] rounded-xl border border-white/15 bg-[#181818] px-2 text-sm text-white"
                      >
                        {[5, 4, 3, 2, 1].map((s) => (
                          <option key={s} value={s}>
                            {s} ★
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="submit"
                      className="min-h-[44px] w-full rounded-xl bg-[#E6B84C] text-sm font-semibold text-[#09090B]"
                    >
                      Save to Library
                    </button>
                  </form>
                </details>
              </div>
            )}

            {tab === "security" && (
              <div className="space-y-4">
                {isGoogle ? (
                  <div className="space-y-3">
                    <div className="rounded-xl border border-[#46D369]/35 bg-[#141414] p-3.5 text-xs text-[#B3B3B3]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#46D369]">
                          Google Cloud Sync · Locked Always On
                        </span>
                        <span className="rounded-full border border-[#46D369]/40 bg-[#46D369]/10 px-2.5 py-0.5 text-xs font-medium text-[#46D369]">
                          Immutable Primary Key
                        </span>
                      </div>
                      <p className="mt-2 font-mono text-xs text-white/90 break-all">
                        {profile.email || profile.id}
                      </p>
                      <p className="mt-2 text-[#9CA3AF]">
                        {!isNeonAuthConfigured() && !isApiBaseConfigured()
                          ? "Cloud sync endpoint is not configured on this build."
                          : syncState?.mode === "ONLINE_SYNCED"
                            ? "Synced across all websites and devices via Neon Postgres."
                            : syncState?.lastError
                              ? "Session needs reconnect on this site to continue syncing."
                              : "Active — syncing automatically to Neon Postgres."}
                      </p>
                      {syncState?.lastError && onSignInGoogle && (
                        <button
                          type="button"
                          onClick={onSignInGoogle}
                          className="mt-3 min-h-[44px] rounded-lg bg-[#E6B84C] px-4 text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63]"
                        >
                          Reconnect Google
                        </button>
                      )}
                      <p className="mt-2.5 text-xs text-[#9CA3AF]">
                        Google email identity and cross-device cloud sync are permanently locked and cannot be disabled or changed.
                      </p>
                    </div>
                  </div>
                ) : (
                  onToggleSyncOptIn && (
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-white/12 bg-[#141414] p-3.5">
                      <div>
                        <div className="text-xs font-semibold text-white">Sync to Cloud Server</div>
                        <div className="mt-0.5 text-xs text-[#8C8C8C]">
                          {!isApiBaseConfigured()
                            ? "Local-catalog mode — backend API not configured"
                            : syncState?.mode === "ONLINE_SYNCED"
                              ? "Connected and syncing ratings across devices"
                              : syncOptIn
                                ? "Offline — changes saved locally until connected"
                                : "Off — stays local on this device"}
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={syncOptIn}
                        aria-label="Sync to Cloud Server"
                        onClick={() => onToggleSyncOptIn(!syncOptIn)}
                        className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full transition-colors ${
                          syncOptIn ? "bg-[#46D369]" : "bg-[#232323]"
                        }`}
                      >
                        <span
                          className={`inline-block h-6 w-6 transform rounded-full bg-white transition-transform ${
                            syncOptIn ? "translate-x-7" : "translate-x-1"
                          }`}
                        />
                      </button>
                    </div>
                  )
                )}

                {!isGoogle && (
                  <form onSubmit={handleChangePassword} className="space-y-2.5">
                    <label className="block text-xs font-medium text-[#B3B3B3]">
                      {profile.passwordHash ? "Change profile password" : "Set profile password"}
                    </label>
                    {profile.passwordHash && (
                      <div className="relative">
                        <input
                          id="ht-modal-current-pw"
                          type={showCurrentPass ? "text" : "password"}
                          value={currentPass}
                          onChange={(e) => {
                            setCurrentPass(e.target.value);
                            setStatus(null);
                          }}
                          autoComplete="current-password"
                          maxLength={128}
                          placeholder="Current password"
                          className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#141414] px-3 pr-16 text-sm focus:border-white/40 focus:outline-none"
                        />
                        <button
                          type="button"
                          aria-label={showCurrentPass ? "Hide current password" : "Show current password"}
                          onClick={() => setShowCurrentPass((v) => !v)}
                          className="absolute right-1 top-1/2 flex min-h-[44px] min-w-[44px] -translate-y-1/2 items-center justify-center rounded-md px-2 text-xs font-medium text-[#B3B3B3] hover:text-white"
                        >
                          {showCurrentPass ? "Hide" : "Show"}
                        </button>
                      </div>
                    )}
                    <div className="relative">
                      <input
                        id="ht-modal-new-pw"
                        type={showNewPass ? "text" : "password"}
                        value={newPass}
                        onChange={(e) => {
                          setNewPass(e.target.value);
                          setStatus(null);
                        }}
                        autoComplete="new-password"
                        maxLength={128}
                        placeholder="New password (8–128 chars)"
                        className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#141414] px-3 pr-16 text-sm focus:border-white/40 focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={showNewPass ? "Hide new password" : "Show new password"}
                        onClick={() => setShowNewPass((v) => !v)}
                        className="absolute right-1 top-1/2 flex min-h-[44px] min-w-[44px] -translate-y-1/2 items-center justify-center rounded-md px-2 text-xs font-medium text-[#B3B3B3] hover:text-white"
                      >
                        {showNewPass ? "Hide" : "Show"}
                      </button>
                    </div>
                    {pwCheck.strength && (
                      <div className="flex items-center justify-between text-xs">
                        <span
                          className={
                            pwCheck.strength.level === "strong"
                              ? "font-medium text-[#46D369]"
                              : pwCheck.strength.level === "fair"
                                ? "font-medium text-[#F5C518]"
                                : "font-medium text-[#FF6B6B]"
                          }
                        >
                          Strength: {pwCheck.strength.label}
                        </span>
                        <span className="text-[#8C8C8C]">{pwCheck.strength.hint}</span>
                      </div>
                    )}
                    <div className="relative">
                      <input
                        id="ht-modal-confirm-pw"
                        type={showConfirmPass ? "text" : "password"}
                        value={confirmPass}
                        onChange={(e) => {
                          setConfirmPass(e.target.value);
                          setStatus(null);
                        }}
                        autoComplete="new-password"
                        maxLength={128}
                        placeholder="Confirm new password"
                        aria-invalid={Boolean(confirmPass.length > 0 && !pwCheck.matches)}
                        aria-describedby="ht-modal-pw-match"
                        className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#141414] px-3 pr-16 text-sm focus:border-white/40 focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={showConfirmPass ? "Hide confirm password" : "Show confirm password"}
                        onClick={() => setShowConfirmPass((v) => !v)}
                        className="absolute right-1 top-1/2 flex min-h-[44px] min-w-[44px] -translate-y-1/2 items-center justify-center rounded-md px-2 text-xs font-medium text-[#B3B3B3] hover:text-white"
                      >
                        {showConfirmPass ? "Hide" : "Show"}
                      </button>
                    </div>
                    {(newPass.length > 0 || confirmPass.length > 0) && (
                      <p
                        id="ht-modal-pw-match"
                        className={`text-xs ${
                          pwCheck.matches
                            ? "text-[#46D369]"
                            : confirmPass.length > 0
                              ? "text-[#FF6B6B]"
                              : "text-[#9CA3AF]"
                        }`}
                      >
                        {pwCheck.matches
                          ? "Passwords match."
                          : confirmPass.length > 0
                            ? "Passwords do not match."
                            : "Re-enter the new password to confirm."}
                      </p>
                    )}
                    <button
                      type="submit"
                      disabled={!pwCheck.valid || (Boolean(profile.passwordHash) && !currentPass)}
                      className="min-h-[48px] w-full rounded-xl bg-[#E6B84C] text-sm font-semibold text-[#09090B] disabled:opacity-50"
                    >
                      Update Password
                    </button>
                  </form>
                )}

                <div className="border-t border-white/10 pt-3">
                  <button
                    type="button"
                    onClick={onLockSwitch}
                    className="min-h-[48px] w-full rounded-xl border border-white/20 bg-[#232323] text-sm font-semibold text-white hover:bg-[#2d2d2d]"
                  >
                    {isGoogle ? "Sign Out & Switch Account" : "Lock & Switch Account"}
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {status && (
          <p
            role={status.kind === "error" ? "alert" : "status"}
            className={`mt-3 rounded-lg bg-[#0D0D0D] px-3 py-2 text-xs ${
              status.kind === "error" ? "text-[#FF6B6B]" : "text-[#46D369]"
            }`}
          >
            {status.text}
          </p>
        )}
      </div>

      <OTTImportHubModal
        open={ottImportOpen}
        profile={profile}
        allMovies={allMovies}
        onClose={() => setOttImportOpen(false)}
        onApplyProfile={(next, receipt) => {
          onUpdateProfile(next);
          setStatus({
            kind: "ok",
            text: `Imported ${receipt.matchedCount} matched titles (${receipt.addedLikes} liked, ${receipt.addedDislikes} disliked, ${receipt.addedWatchlist} watch-later, ${receipt.addedAbandoned} dropped). Recommendations refreshed!`,
          });
          setOttImportOpen(false);
        }}
      />
    </div>
  );
}
