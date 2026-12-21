"use client";

import React, { useEffect, useRef, useState } from "react";
import { hashPassword, verifyPassword } from "@/lib/passwordHash";
import { createProfile } from "@/lib/profileStore";
import { withBasePath } from "@/lib/apiClient";
import type { Profile } from "@/lib/types";

interface ProfileGateProps {
  profiles: Profile[];
  onUnlock: (profile: Profile) => void;
  onAddProfile: (profile: Profile) => void;
}

export function ProfileGate({ profiles, onUnlock, onAddProfile }: ProfileGateProps) {
  const [selected, setSelected] = useState<Profile | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [showAdd, setShowAdd] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPass, setNewPass] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  const pwInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (selected && pwInputRef.current) {
      pwInputRef.current.focus();
    }
  }, [selected]);

  const handleSelectProfile = (p: Profile) => {
    setError(null);
    setPassword("");
    setShowAdd(false);
    if (!p.passwordHash) {
      onUnlock(p);
      return;
    }
    setSelected(p);
  };

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !selected.passwordHash) return;
    if (!password) {
      setError("Enter your password to unlock.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const ok = await verifyPassword(password, selected.passwordHash);
      if (!ok) {
        setError("Incorrect password. Please try again.");
        setPassword("");
        pwInputRef.current?.focus();
        return;
      }
      onUnlock(selected);
    } finally {
      setBusy(false);
    }
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newName.trim();
    if (!clean) {
      setAddError("Profile name is required.");
      return;
    }
    setBusy(true);
    setAddError(null);
    try {
      const pwHash = newPass.length > 0 ? await hashPassword(newPass) : null;
      const profile = createProfile(clean, pwHash);
      onAddProfile(profile);
      setNewName("");
      setNewPass("");
      setShowAdd(false);
      onUnlock(profile);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Could not create profile.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      id="ht-profile-gate"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ht-gate-title"
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#0e0d0b] px-4 py-8 text-[#f0ebe1]"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col items-center text-center">
        <div className="mb-6 flex items-center gap-3">
          <img
            src={withBasePath("/logo.svg")}
            alt="Home Theatre AI"
            className="h-10 w-10 rounded-lg border border-[#f0ebe1]/15 bg-[#1b1916] p-1"
          />
          <span className="text-lg font-semibold tracking-tight text-[#f0ebe1]">
            Home Theatre AI
          </span>
        </div>

        <h1
          id="ht-gate-title"
          className="text-3xl font-bold tracking-tight text-[#f0ebe1] sm:text-4xl"
        >
          Who&apos;s watching?
        </h1>
        <p className="mt-2 max-w-md text-sm text-[#b5ada0]">
          Household privacy gate — each profile keeps its own Taste Home, personal recommendations, and ratings.
        </p>

        {!selected && !showAdd && (
          <div className="mt-8 grid w-full grid-cols-2 gap-4 sm:flex sm:flex-wrap sm:justify-center">
            {profiles.map((p) => (
              <button
                key={p.id}
                type="button"
                data-profile-id={p.id}
                onClick={() => handleSelectProfile(p)}
                className="group flex min-h-[132px] min-w-[132px] flex-col items-center justify-center gap-3 rounded-2xl border border-[#f0ebe1]/12 bg-[#1b1916] px-5 py-5 transition-colors hover:border-[#e66c49] hover:bg-[#25221d]"
              >
                <div className="relative flex h-16 w-16 items-center justify-center rounded-full bg-[#25221d] text-2xl font-bold text-[#f0ebe1] ring-2 ring-[#f0ebe1]/15 group-hover:ring-[#e66c49]">
                  {p.name.charAt(0).toUpperCase()}
                  {p.passwordHash && (
                    <span
                      title="Password locked"
                      aria-label="Password locked"
                      className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border border-[#0e0d0b] bg-[#c9a461] text-[11px] font-bold text-[#0e0d0b]"
                    >
                      🔒
                    </span>
                  )}
                </div>
                <div className="flex flex-col items-center">
                  <span className="text-base font-semibold text-[#f0ebe1]">{p.name}</span>
                  {p.isPrimary && (
                    <span className="text-[11px] uppercase tracking-wider text-[#c9a461]">
                      Primary
                    </span>
                  )}
                </div>
              </button>
            ))}

            <button
              type="button"
              id="ht-gate-add-btn"
              onClick={() => {
                setShowAdd(true);
                setSelected(null);
              }}
              className="flex min-h-[132px] min-w-[132px] flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[#f0ebe1]/25 bg-[#141210] px-5 py-5 text-[#b5ada0] transition-colors hover:border-[#f0ebe1]/60 hover:text-[#f0ebe1]"
            >
              <span className="flex h-16 w-16 items-center justify-center rounded-full border border-[#f0ebe1]/20 text-3xl font-light">
                +
              </span>
              <span className="text-sm font-medium">Add Profile</span>
            </button>
          </div>
        )}

        {selected && (
          <form
            id="ht-gate-password-form"
            onSubmit={handleVerifySubmit}
            className="mt-8 w-full max-w-sm rounded-2xl border border-[#f0ebe1]/15 bg-[#1b1916] p-6 text-left"
          >
            <div className="mb-4 flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#25221d] text-lg font-bold text-[#c9a461]">
                {selected.name.charAt(0).toUpperCase()}
              </div>
              <div>
                <div className="text-base font-semibold text-[#f0ebe1]">{selected.name}</div>
                <div className="text-xs text-[#8f877b]">Locked with PBKDF2-SHA256</div>
              </div>
            </div>

            <label htmlFor="ht-gate-pw-input" className="block text-xs font-medium text-[#b5ada0]">
              Password
            </label>
            <input
              ref={pwInputRef}
              id="ht-gate-pw-input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter password"
              autoComplete="current-password"
              className="mt-1.5 min-h-[48px] w-full rounded-xl border border-[#f0ebe1]/20 bg-[#0e0d0b] px-4 text-base text-[#f0ebe1] placeholder:text-[#8f877b]"
            />

            {error && (
              <p
                id="ht-gate-error"
                role="alert"
                className="mt-2.5 text-sm font-medium text-[#f07e5d]"
              >
                {error}
              </p>
            )}

            <div className="mt-5 flex items-center gap-3">
              <button
                type="submit"
                disabled={busy}
                className="min-h-[48px] flex-1 rounded-xl bg-[#e66c49] px-4 text-sm font-semibold text-[#0e0d0b] transition-colors hover:bg-[#f07e5d] disabled:opacity-60"
              >
                {busy ? "Unlocking..." : "Unlock"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelected(null);
                  setPassword("");
                  setError(null);
                }}
                className="min-h-[48px] rounded-xl border border-[#f0ebe1]/20 bg-[#25221d] px-4 text-sm font-medium text-[#f0ebe1] hover:border-[#f0ebe1]/45"
              >
                Back
              </button>
            </div>
          </form>
        )}

        {showAdd && (
          <form
            id="ht-gate-add-form"
            onSubmit={handleAddSubmit}
            className="mt-8 w-full max-w-sm rounded-2xl border border-[#f0ebe1]/15 bg-[#1b1916] p-6 text-left"
          >
            <h2 className="text-lg font-semibold text-[#f0ebe1]">Create Household Profile</h2>
            <label htmlFor="ht-new-profile-name" className="mt-4 block text-xs font-medium text-[#b5ada0]">
              Profile name
            </label>
            <input
              id="ht-new-profile-name"
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Kids, Mom, Guest"
              maxLength={40}
              className="mt-1.5 min-h-[48px] w-full rounded-xl border border-[#f0ebe1]/20 bg-[#0e0d0b] px-4 text-base text-[#f0ebe1] placeholder:text-[#8f877b]"
            />

            <label htmlFor="ht-new-profile-pw" className="mt-4 block text-xs font-medium text-[#b5ada0]">
              Password (optional)
            </label>
            <input
              id="ht-new-profile-pw"
              type="password"
              value={newPass}
              onChange={(e) => setNewPass(e.target.value)}
              placeholder="Leave blank for open profile"
              maxLength={128}
              className="mt-1.5 min-h-[48px] w-full rounded-xl border border-[#f0ebe1]/20 bg-[#0e0d0b] px-4 text-base text-[#f0ebe1] placeholder:text-[#8f877b]"
            />

            {addError && (
              <p role="alert" className="mt-2.5 text-sm font-medium text-[#f07e5d]">
                {addError}
              </p>
            )}

            <div className="mt-5 flex items-center gap-3">
              <button
                type="submit"
                disabled={busy}
                className="min-h-[48px] flex-1 rounded-xl bg-[#e66c49] px-4 text-sm font-semibold text-[#0e0d0b] hover:bg-[#f07e5d] disabled:opacity-60"
              >
                {busy ? "Creating..." : "Create & Enter"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAdd(false);
                  setAddError(null);
                }}
                className="min-h-[48px] rounded-xl border border-[#f0ebe1]/20 bg-[#25221d] px-4 text-sm font-medium text-[#f0ebe1]"
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
