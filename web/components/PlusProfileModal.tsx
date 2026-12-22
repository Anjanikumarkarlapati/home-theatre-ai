"use client";

import React, { useEffect, useRef, useState } from "react";
import { hashPassword, verifyPassword } from "@/lib/passwordHash";
import { validateNewPasswordPair } from "@/lib/passwordValidation";
import { ApiError, setProfilePasswordRemote } from "@/lib/apiClient";
import {
  addCustomItem,
  exportProfileJson,
  importProfileJson,
  parseRatingsCsv,
  updateProfileRating,
} from "@/lib/profileStore";
import { trapFocusInContainer } from "@/lib/spatialNav";
import type { SyncState } from "@/lib/syncStateMachine";
import type { Movie, Profile } from "@/lib/types";

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

interface PlusProfileModalProps {
  open: boolean;
  profile: Profile;
  allMovies: Movie[];
  syncState?: SyncState;
  onToggleSyncOptIn?: (enabled: boolean) => void;
  onClose: () => void;
  onUpdateProfile: (next: Profile) => void;
  onLockSwitch: () => void;
}

export function PlusProfileModal({
  open,
  profile,
  allMovies,
  syncState,
  onToggleSyncOptIn,
  onClose,
  onUpdateProfile,
  onLockSwitch,
}: PlusProfileModalProps) {
  const [tab, setTab] = useState<"add" | "io" | "security">("add");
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
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const cleanup = trapFocusInContainer(panelRef.current);
    const first = panelRef.current?.querySelector<HTMLElement>("button, input");
    first?.focus();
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
    setStatus({ kind: "ok", text: "Saved custom title to profile." });
  };

  const handleExport = () => {
    const json = exportProfileJson(profile);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `home-theatre-${profile.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatus({ kind: "ok", text: "Exported profile JSON backup (password hash omitted)." });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > MAX_IMPORT_BYTES) {
        setStatus({ kind: "error", text: "Import file is too large (5 MB max)." });
        return;
      }
      const text = await file.text();
      if (file.name.toLowerCase().endsWith(".csv")) {
        const rows = parseRatingsCsv(text);
        const byTitle = new Map(allMovies.map((m) => [m.title.toLowerCase(), m]));
        let updated = profile;
        let matched = 0;
        const nowMs = Date.now();
        for (const r of rows) {
          const hit = byTitle.get(r.title.toLowerCase());
          if (hit && r.stars >= 1) {
            updated = updateProfileRating(updated, hit.id, r.stars, nowMs);
            matched++;
          }
        }
        onUpdateProfile(updated);
        setStatus({ kind: "ok", text: `Imported ${matched} matched ratings from CSV.` });
        return;
      }

      const imported = importProfileJson(text);
      if (!imported) {
        setStatus({ kind: "error", text: "Could not parse JSON backup." });
        return;
      }
      onUpdateProfile({
        ...profile,
        data: { ...profile.data, ...imported },
      });
      setStatus({ kind: "ok", text: "Imported profile backup JSON." });
    } catch {
      setStatus({ kind: "error", text: "Could not read import file." });
    } finally {
      e.target.value = "";
    }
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
    const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim();
    if (apiBase && syncState?.optInEnabled) {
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
    onUpdateProfile({ ...profile, passwordHash: hash });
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

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Profile and Data for ${profile.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#0e0d0b]/92 p-0 sm:items-center sm:p-4"
    >
      <div
        ref={panelRef}
        className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-[#f0ebe1]/15 bg-[#1b1916] p-5 pb-[calc(20px+env(safe-area-inset-bottom))] text-[#f0ebe1] sm:rounded-2xl sm:pb-5"
      >
        <div className="mb-2 flex justify-center sm:hidden">
          <span className="h-1 w-10 rounded-full bg-[#f0ebe1]/25" aria-hidden="true" />
        </div>

        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">Profile &amp; Data · {profile.name}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-[#f0ebe1]/20 bg-[#0e0d0b] text-lg"
          >
            ×
          </button>
        </div>

        <div className="mb-4 grid grid-cols-3 gap-2">
          {(["add", "io", "security"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => {
                setTab(t);
                setStatus(null);
              }}
              className={`min-h-[44px] rounded-xl text-xs font-semibold ${
                tab === t
                  ? "bg-[#e66c49] text-[#0e0d0b]"
                  : "border border-[#f0ebe1]/12 bg-[#141210] text-[#b5ada0]"
              }`}
            >
              {t === "add" ? "Add Title" : t === "io" ? "Import / Export" : "Security & Sync"}
            </button>
          ))}
        </div>

        {tab === "add" && (
          <form onSubmit={handleAddCustom} className="space-y-3">
            <input
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="Movie title"
              className="min-h-[44px] w-full rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] px-3 text-sm"
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                value={customYear}
                onChange={(e) => setCustomYear(e.target.value)}
                placeholder="Year"
                className="min-h-[44px] w-full rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] px-3 text-sm"
              />
              <select
                value={customLang}
                onChange={(e) => setCustomLang(e.target.value)}
                className="min-h-[44px] rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] px-2 text-sm"
              >
                <option value="te">Telugu</option>
                <option value="hi">Hindi</option>
                <option value="en">English</option>
              </select>
              <select
                value={customStars}
                onChange={(e) => setCustomStars(Number(e.target.value))}
                className="min-h-[44px] rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] px-2 text-sm"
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
              className="min-h-[48px] w-full rounded-xl bg-[#e66c49] text-sm font-semibold text-[#0e0d0b]"
            >
              Save to Profile
            </button>
          </form>
        )}

        {tab === "io" && (
          <div className="space-y-3">
            <button
              type="button"
              onClick={handleExport}
              className="min-h-[48px] w-full rounded-xl bg-[#e66c49] text-sm font-semibold text-[#0e0d0b]"
            >
              Export JSON Backup
            </button>
            <label className="flex min-h-[48px] w-full cursor-pointer items-center justify-center rounded-xl border border-dashed border-[#f0ebe1]/25 bg-[#141210] text-sm font-medium text-[#f0ebe1]">
              Import JSON / IMDb / Letterboxd CSV
              <input
                type="file"
                accept=".json,.csv"
                onChange={handleImportFile}
                className="hidden"
              />
            </label>
          </div>
        )}

        {tab === "security" && (
          <div className="space-y-4">
            {onToggleSyncOptIn && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[#f0ebe1]/12 bg-[#141210] p-3">
                <div>
                  <div className="text-xs font-semibold text-[#f0ebe1]">Sync to Cloud Server</div>
                  <div className="mt-0.5 text-xs text-[#8f877b]">
                    {syncState?.mode === "ONLINE_SYNCED"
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
                    syncOptIn ? "bg-[#63b58b]" : "bg-[#25221d]"
                  }`}
                >
                  <span
                    className={`inline-block h-6 w-6 transform rounded-full bg-[#f0ebe1] transition-transform ${
                      syncOptIn ? "translate-x-7" : "translate-x-1"
                    }`}
                  />
                </button>
              </div>
            )}

            <form onSubmit={handleChangePassword} className="space-y-2.5">
              <label className="block text-xs font-medium text-[#b5ada0]">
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
                    className="min-h-[44px] w-full rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] px-3 pr-16 text-sm focus:border-[#e66c49] focus:outline-none focus:ring-2 focus:ring-[#e66c49]/40"
                  />
                  <button
                    type="button"
                    aria-label={showCurrentPass ? "Hide current password" : "Show current password"}
                    onClick={() => setShowCurrentPass((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs font-medium text-[#b5ada0] hover:text-[#f0ebe1]"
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
                  placeholder="New password (1–128 chars)"
                  className="min-h-[44px] w-full rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] px-3 pr-16 text-sm focus:border-[#e66c49] focus:outline-none focus:ring-2 focus:ring-[#e66c49]/40"
                />
                <button
                  type="button"
                  aria-label={showNewPass ? "Hide new password" : "Show new password"}
                  onClick={() => setShowNewPass((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs font-medium text-[#b5ada0] hover:text-[#f0ebe1]"
                >
                  {showNewPass ? "Hide" : "Show"}
                </button>
              </div>
              {pwCheck.strength && (
                <div className="flex items-center justify-between text-xs">
                  <span
                    className={
                      pwCheck.strength.level === "strong"
                        ? "font-medium text-[#63b58b]"
                        : pwCheck.strength.level === "fair"
                          ? "font-medium text-[#c9a461]"
                          : "font-medium text-[#f07e5d]"
                    }
                  >
                    Strength: {pwCheck.strength.label}
                  </span>
                  <span className="text-[#8f877b]">{pwCheck.strength.hint}</span>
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
                  className="min-h-[44px] w-full rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] px-3 pr-16 text-sm focus:border-[#e66c49] focus:outline-none focus:ring-2 focus:ring-[#e66c49]/40"
                />
                <button
                  type="button"
                  aria-label={showConfirmPass ? "Hide confirm password" : "Show confirm password"}
                  onClick={() => setShowConfirmPass((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs font-medium text-[#b5ada0] hover:text-[#f0ebe1]"
                >
                  {showConfirmPass ? "Hide" : "Show"}
                </button>
              </div>
              {(newPass.length > 0 || confirmPass.length > 0) && (
                <p
                  id="ht-modal-pw-match"
                  className={`text-xs ${
                    pwCheck.matches
                      ? "text-[#63b58b]"
                      : confirmPass.length > 0
                        ? "text-[#f07e5d]"
                        : "text-[#8f877b]"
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
                className="min-h-[48px] w-full rounded-xl bg-[#e66c49] text-sm font-semibold text-[#0e0d0b] disabled:opacity-50"
              >
                Update Password
              </button>
            </form>

            <div className="border-t border-[#f0ebe1]/10 pt-3">
              <button
                type="button"
                onClick={onLockSwitch}
                className="min-h-[48px] w-full rounded-xl border border-[#f0ebe1]/20 bg-[#25221d] text-sm font-semibold text-[#f0ebe1]"
              >
                Lock &amp; Switch Profile
              </button>
            </div>
          </div>
        )}

        {status && (
          <p
            role={status.kind === "error" ? "alert" : "status"}
            className={`mt-3 rounded-lg bg-[#141210] px-3 py-2 text-xs ${
              status.kind === "error" ? "text-[#f07e5d]" : "text-[#63b58b]"
            }`}
          >
            {status.text}
          </p>
        )}
      </div>
    </div>
  );
}
