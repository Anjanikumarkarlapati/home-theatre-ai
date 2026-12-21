"use client";

import React, { useState } from "react";
import { hashPassword } from "@/lib/passwordHash";
import {
  addCustomItem,
  exportProfileJson,
  importProfileJson,
  parseRatingsCsv,
  updateProfileRating,
} from "@/lib/profileStore";
import type { Movie, Profile } from "@/lib/types";

interface PlusProfileModalProps {
  open: boolean;
  profile: Profile;
  allMovies: Movie[];
  onClose: () => void;
  onUpdateProfile: (next: Profile) => void;
  onLockSwitch: () => void;
}

export function PlusProfileModal({
  open,
  profile,
  allMovies,
  onClose,
  onUpdateProfile,
  onLockSwitch,
}: PlusProfileModalProps) {
  const [tab, setTab] = useState<"add" | "io" | "security">("add");
  const [customTitle, setCustomTitle] = useState("");
  const [customYear, setCustomYear] = useState("2025");
  const [customLang, setCustomLang] = useState("te");
  const [customStars, setCustomStars] = useState(5);
  const [newPass, setNewPass] = useState("");
  const [status, setStatus] = useState<string | null>(null);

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
    const hash = await hashPassword(newPass);
    onUpdateProfile({ ...profile, passwordHash: hash });
    setNewPass("");
    setStatus("Password updated with salted PBKDF2-SHA256.");
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0e0d0b]/92 p-4"
    >
      <div className="w-full max-w-lg rounded-2xl border border-[#f0ebe1]/15 bg-[#1b1916] p-5 text-[#f0ebe1]">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">Profile &amp; Data · {profile.name}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-[#f0ebe1]/20 bg-[#0e0d0b] text-lg"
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
              className={`min-h-[40px] rounded-lg text-xs font-semibold ${
                tab === t
                  ? "bg-[#e66c49] text-[#0e0d0b]"
                  : "border border-[#f0ebe1]/12 bg-[#141210] text-[#b5ada0]"
              }`}
            >
              {t === "add" ? "Add Title" : t === "io" ? "Import / Export" : "Security"}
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
                className="min-h-[44px] rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] px-3 text-sm"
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
              className="min-h-[44px] w-full rounded-xl bg-[#e66c49] text-sm font-semibold text-[#0e0d0b]"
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
              className="min-h-[44px] w-full rounded-xl bg-[#e66c49] text-sm font-semibold text-[#0e0d0b]"
            >
              Export JSON Backup
            </button>
            <label className="flex min-h-[44px] w-full cursor-pointer items-center justify-center rounded-xl border border-dashed border-[#f0ebe1]/25 bg-[#141210] text-sm font-medium text-[#f0ebe1]">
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
            <form onSubmit={handleChangePassword} className="space-y-2.5">
              <label className="block text-xs font-medium text-[#b5ada0]">
                Change profile password (PBKDF2-SHA256)
              </label>
              <input
                type="password"
                value={newPass}
                onChange={(e) => setNewPass(e.target.value)}
                placeholder="New password (1–128 chars)"
                className="min-h-[44px] w-full rounded-xl border border-[#f0ebe1]/15 bg-[#0e0d0b] px-3 text-sm"
              />
              <button
                type="submit"
                className="min-h-[44px] w-full rounded-xl bg-[#e66c49] text-sm font-semibold text-[#0e0d0b]"
              >
                Update Password
              </button>
            </form>

            <div className="border-t border-[#f0ebe1]/10 pt-3">
              <button
                type="button"
                onClick={onLockSwitch}
                className="min-h-[44px] w-full rounded-xl border border-[#f0ebe1]/20 bg-[#25221d] text-sm font-semibold text-[#f0ebe1]"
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
