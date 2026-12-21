"use client";

import React, { useEffect, useRef, useState } from "react";
import { hashPassword, verifyPassword } from "@/lib/passwordHash";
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
  const [status, setStatus] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const cleanup = trapFocusInContainer(panelRef.current);
    const first = panelRef.current?.querySelector<HTMLElement>("button, input");
    first?.focus();
    return cleanup;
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
    setStatus("Saved custom title to profile.");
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
    setStatus("Exported profile JSON backup (password hash omitted).");
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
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
      setStatus(`Imported ${matched} matched ratings from CSV.`);
      return;
    }

    const imported = importProfileJson(text);
    if (!imported) {
      setStatus("Could not parse JSON backup.");
      return;
    }
    onUpdateProfile({
      ...profile,
      data: { ...profile.data, ...imported },
    });
    setStatus("Imported profile backup JSON.");
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPass || newPass.length > 128) {
      setStatus("Password must be 1–128 characters.");
      return;
    }
    if (profile.passwordHash && profile.passwordHash.startsWith("pbkdf2_sha256$")) {
      const ok = await verifyPassword(currentPass, profile.passwordHash);
      if (!ok) {
        setStatus("Current password did not match.");
        return;
      }
    }
    const hash = await hashPassword(newPass);
    onUpdateProfile({ ...profile, passwordHash: hash });
    setCurrentPass("");
    setNewPass("");
    setStatus("Password updated.");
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
                  <div className="mt-0.5 text-[11px] text-[#8f877b]">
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
                <input
                  type="password"
                  value={currentPass}
                  onChange={(e) => setCurrentPass(e.target.value)}
                  placeholder="Current password"
                  className="min-h-[44px] w-full rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] px-3 text-sm"
                />
              )}
              <input
                type="password"
                value={newPass}
                onChange={(e) => setNewPass(e.target.value)}
                placeholder="New password (1–128 chars)"
                className="min-h-[44px] w-full rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] px-3 text-sm"
              />
              <button
                type="submit"
                className="min-h-[48px] w-full rounded-xl bg-[#e66c49] text-sm font-semibold text-[#0e0d0b]"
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
          <p className="mt-3 rounded-lg bg-[#141210] px-3 py-2 text-xs text-[#63b58b]">
            {status}
          </p>
        )}
      </div>
    </div>
  );
}
