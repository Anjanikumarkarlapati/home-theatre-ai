"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { hashPassword, verifyPassword } from "@/lib/passwordHash";
import { validateNewPasswordPair } from "@/lib/passwordValidation";
import { AuthError, loginProfile } from "@/lib/authClient";
import {
  isNeonAuthConfigured,
  PENDING_GUEST_TRANSFER_KEY,
  signInWithGoogle,
} from "@/lib/neonAuth";
import {
  createProfile,
  toggleProfileListId,
  updateProfileRating,
} from "@/lib/profileStore";
import { ApiError, setProfilePasswordRemote, withBasePath } from "@/lib/apiClient";
import type { Movie, Profile } from "@/lib/types";

interface ProfileGateProps {
  profiles: Profile[];
  catalogMovies?: Movie[];
  onUnlock: (profile: Profile) => void;
  onAddProfile: (profile: Profile) => void;
  onUpdateProfile?: (profile: Profile) => void;
  onSelectPrimaryLang?: (lang: "all" | "te" | "hi" | "en") => void;
}

const ONBOARD_LANGS: Array<{ key: "te" | "hi" | "en"; label: string }> = [
  { key: "te", label: "Telugu" },
  { key: "hi", label: "Hindi" },
  { key: "en", label: "English" },
];

export function ProfileGate({
  profiles,
  catalogMovies = [],
  onUnlock,
  onAddProfile,
  onUpdateProfile,
  onSelectPrimaryLang,
}: ProfileGateProps) {
  const [selected, setSelected] = useState<Profile | null>(null);
  const [password, setPassword] = useState("");
  const [showUnlockPw, setShowUnlockPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);
  const [showGoogleTransfer, setShowGoogleTransfer] = useState(false);
  const [transferSourceId, setTransferSourceId] = useState(profiles[0]?.id || "");
  const neonGoogleEnabled = isNeonAuthConfigured();

  // Set password for an open existing profile (e.g., Anjani)
  const [settingPwFor, setSettingPwFor] = useState<Profile | null>(null);
  const [existingNewPw, setExistingNewPw] = useState("");
  const [existingConfirmPw, setExistingConfirmPw] = useState("");
  const [showExistingPw, setShowExistingPw] = useState(false);
  const [showExistingConfirmPw, setShowExistingConfirmPw] = useState(false);
  const [setPwError, setSetPwError] = useState<string | null>(null);

  // 2-step Add Profile + Taste Onboarding wizard
  const [showAdd, setShowAdd] = useState(false);
  const [addStep, setAddStep] = useState<1 | 2>(1);
  const [newName, setNewName] = useState("");
  const [newPass, setNewPass] = useState("");
  const [newConfirmPass, setNewConfirmPass] = useState("");
  const [showNewPw, setShowNewPw] = useState(false);
  const [showNewConfirmPw, setShowNewConfirmPw] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [selectedLangs, setSelectedLangs] = useState<Array<"te" | "hi" | "en">>(["te", "hi", "en"]);
  const [favQuery, setFavQuery] = useState("");
  const [favMovieIds, setFavMovieIds] = useState<number[]>([]);

  const pwInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (selected && pwInputRef.current) {
      pwInputRef.current.focus();
    }
  }, [selected]);

  const onboardCandidates = useMemo(() => {
    const langSet = new Set(selectedLangs.length > 0 ? selectedLangs : ["te", "hi", "en"]);
    const q = favQuery.trim().toLowerCase();
    return catalogMovies
      .filter((m) => {
        if (!langSet.has(m.lang_code as "te" | "hi" | "en")) return false;
        if (q) {
          const hay = `${m.title} ${m.director || ""} ${m.cast || ""} ${m.genres.join(" ")}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.bayesian_quality || 0) - (a.bayesian_quality || 0))
      .slice(0, 12);
  }, [catalogMovies, selectedLangs, favQuery]);

  const toggleLang = (lang: "te" | "hi" | "en") => {
    setSelectedLangs((prev) =>
      prev.includes(lang)
        ? prev.length > 1
          ? prev.filter((l) => l !== lang)
          : prev
        : [...prev, lang]
    );
  };

  const toggleFavMovie = (movieId: number) => {
    setFavMovieIds((prev) =>
      prev.includes(movieId) ? prev.filter((id) => id !== movieId) : [...prev, movieId]
    );
  };

  const handleSelectProfile = (p: Profile) => {
    setError(null);
    setPassword("");
    setShowUnlockPw(false);
    setShowAdd(false);
    setSettingPwFor(null);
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
      setError("Enter your password to unlock");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim();
      if (apiBase) {
        try {
          await loginProfile(selected.id, password);
          onUnlock(selected);
          return;
        } catch (err) {
          if (err instanceof AuthError) {
            if (err.status === 429) {
              setError("Too many attempts. Please wait and try again.");
              setPassword("");
              return;
            }
            if (err.status === 401 || err.status === 403) {
              setError("Incorrect password, try again");
              setPassword("");
              pwInputRef.current?.focus();
              return;
            }
          }
          // Network/offline/5xx: fall back cleanly to local PBKDF2 check
        }
      }
      const ok = await verifyPassword(password, selected.passwordHash);
      if (!ok) {
        setError("Incorrect password, try again");
        setPassword("");
        pwInputRef.current?.focus();
        return;
      }
      onUnlock(selected);
    } finally {
      setBusy(false);
    }
  };

  const existingPwCheck = validateNewPasswordPair(existingNewPw, existingConfirmPw, { optional: false });
  const newPwCheck = validateNewPasswordPair(newPass, newConfirmPass, { optional: true });

  const startGoogleSignIn = async (transferProfileId: string | null) => {
    setGoogleError(null);
    setGoogleBusy(true);
    try {
      if (transferProfileId) {
        window.sessionStorage.setItem(PENDING_GUEST_TRANSFER_KEY, transferProfileId);
      } else {
        window.sessionStorage.removeItem(PENDING_GUEST_TRANSFER_KEY);
      }
      await signInWithGoogle();
    } catch (err) {
      try {
        window.sessionStorage.removeItem(PENDING_GUEST_TRANSFER_KEY);
      } catch {
        // Session storage is optional when Google sign-in itself is unavailable.
      }
      setGoogleError(err instanceof Error ? err.message : "Could not start Google sign-in.");
      setGoogleBusy(false);
    }
  };

  const handleSetExistingPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settingPwFor || !onUpdateProfile) return;
    if (!existingPwCheck.valid) {
      setSetPwError(existingPwCheck.confirmError || existingPwCheck.error || "Check your password entries");
      return;
    }
    setBusy(true);
    setSetPwError(null);
    try {
      const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim();
      if (apiBase) {
        try {
          await setProfilePasswordRemote(settingPwFor.id, existingNewPw, undefined, existingConfirmPw);
        } catch (err) {
          if (err instanceof ApiError) {
            if (err.status === 429) {
              setSetPwError("Too many attempts. Please wait and try again.");
              return;
            }
            if (
              err.status === 400 ||
              err.status === 401 ||
              err.status === 403 ||
              err.status === 422
            ) {
              setSetPwError(
                err.status === 401 || err.status === 403
                  ? "Sign in to this profile on the server before setting a password."
                  : "Server rejected the password. Check your entries and try again."
              );
              return;
            }
          }
          // Network/offline/5xx: persist locally so offline household UX still completes
        }
      }
      const hash = await hashPassword(existingNewPw);
      const updated = { ...settingPwFor, passwordHash: hash };
      onUpdateProfile(updated);
      setExistingNewPw("");
      setExistingConfirmPw("");
      setShowExistingPw(false);
      setShowExistingConfirmPw(false);
      setSettingPwFor(null);
      onUnlock(updated);
    } catch (err) {
      setSetPwError(err instanceof Error ? err.message : "Could not save password");
    } finally {
      setBusy(false);
    }
  };

  const handleStep1Next = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newName.trim();
    if (!clean) {
      setAddError("Profile name is required");
      return;
    }
    if (!newPwCheck.valid) {
      setAddError(newPwCheck.confirmError || newPwCheck.error || "Check your password entries");
      return;
    }
    setAddError(null);
    if (catalogMovies.length > 0) {
      setAddStep(2);
    } else {
      void finalizeNewProfile([]);
    }
  };

  const finalizeNewProfile = async (pickedIds: number[]) => {
    const clean = newName.trim();
    if (!clean) {
      setAddError("Profile name is required");
      setAddStep(1);
      return;
    }
    setBusy(true);
    setAddError(null);
    try {
      const pwHash = newPass ? await hashPassword(newPass) : null;
      let profile = createProfile(clean, pwHash);
      const nowMs = Date.now();
      for (const id of pickedIds) {
        profile = updateProfileRating(profile, id, 5, nowMs);
        if (!profile.data.likes.includes(id)) {
          profile = toggleProfileListId(profile, "likes", id);
        }
      }
      onAddProfile(profile);
      if (selectedLangs.length === 1) {
        onSelectPrimaryLang?.(selectedLangs[0]);
      } else if (selectedLangs.length > 1) {
        onSelectPrimaryLang?.("all");
      }
      setNewName("");
      setNewPass("");
      setNewConfirmPass("");
      setShowNewPw(false);
      setShowNewConfirmPw(false);
      setFavQuery("");
      setFavMovieIds([]);
      setAddStep(1);
      setShowAdd(false);
      onUnlock(profile);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Could not create profile");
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
      className="fixed inset-0 z-50 flex flex-col items-center justify-center overflow-y-auto bg-[#0e0d0b] px-4 py-8 text-[#f0ebe1]"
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
          className="text-3xl font-semibold tracking-tight text-[#f0ebe1] sm:text-4xl"
        >
          {showAdd && addStep === 2 ? "Pick your taste" : "Who's watching?"}
        </h1>
        <p className="mt-2 max-w-md text-sm text-[#b5ada0]">
          {showAdd && addStep === 2
            ? "Choose languages and favorite movies so your first recommendations are ready right away"
            : "Each profile keeps its own Taste Home, personal recommendations, and ratings"}
        </p>

        {!selected && !showAdd && !settingPwFor && (
          <div className="mt-8 grid w-full grid-cols-2 gap-4 sm:flex sm:flex-wrap sm:justify-center">
            {profiles.map((p) => (
              <div key={p.id} className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  data-profile-id={p.id}
                  onClick={() => handleSelectProfile(p)}
                  className="group flex min-h-[132px] min-w-[132px] flex-col items-center justify-center gap-3 rounded-2xl border border-[#f0ebe1]/12 bg-[#1b1916] px-5 py-5 transition-colors hover:border-[#e66c49] hover:bg-[#25221d]"
                >
                  <div className="relative flex h-16 w-16 items-center justify-center rounded-full bg-[#25221d] text-2xl font-semibold text-[#f0ebe1] ring-2 ring-[#f0ebe1]/15 group-hover:ring-[#e66c49]">
                    {p.name.charAt(0).toUpperCase()}
                    {p.passwordHash && (
                      <span
                        title="Password locked"
                        aria-label="Password locked"
                        className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border border-[#0e0d0b] bg-[#c9a461] text-[#0e0d0b]"
                      >
                        <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
                          <rect x="4.5" y="9" width="11" height="8" rx="2" stroke="currentColor" strokeWidth="1.8" />
                          <path d="M7 9V6.5a3 3 0 0 1 6 0V9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                        </svg>
                      </span>
                    )}
                  </div>
                  <div className="flex flex-col items-center">
                    <span className="text-base font-semibold text-[#f0ebe1]">{p.name}</span>
                    {p.isPrimary && (
                      <span className="text-xs font-medium text-[#c9a461]">
                        Primary
                      </span>
                    )}
                    {p.id.startsWith("google-") && (
                      <span className="text-xs font-medium text-[#63b58b]">
                        Google account
                      </span>
                    )}
                  </div>
                </button>
                {!p.passwordHash && !p.id.startsWith("google-") && onUpdateProfile && (
                  <button
                    type="button"
                    data-set-pw-profile={p.id}
                    onClick={() => {
                      setSettingPwFor(p);
                      setExistingNewPw("");
                      setExistingConfirmPw("");
                      setShowExistingPw(false);
                      setShowExistingConfirmPw(false);
                      setSetPwError(null);
                    }}
                    className="min-h-[32px] rounded-lg px-2.5 text-xs font-medium text-[#8f877b] transition-colors hover:text-[#c9a461]"
                  >
                    Set password
                  </button>
                )}
              </div>
            ))}

            <button
              type="button"
              id="ht-gate-add-btn"
              onClick={() => {
                setShowAdd(true);
                setAddStep(1);
                setSelected(null);
                setSettingPwFor(null);
                setAddError(null);
              }}
              className="flex min-h-[132px] min-w-[132px] flex-col items-center justify-center gap-3 self-start rounded-2xl border border-dashed border-[#f0ebe1]/25 bg-[#141210] px-5 py-5 text-[#b5ada0] transition-colors hover:border-[#f0ebe1]/60 hover:text-[#f0ebe1]"
            >
              <span className="flex h-16 w-16 items-center justify-center rounded-full border border-[#f0ebe1]/20 text-3xl font-light">
                +
              </span>
              <span className="text-sm font-medium">Add profile</span>
            </button>
          </div>
        )}

        {!selected && !showAdd && !settingPwFor && neonGoogleEnabled && (
          <div className="mt-6 flex w-full max-w-xs flex-col items-center gap-2">
            <div className="flex w-full items-center gap-3 text-xs text-[#8f877b]">
              <span className="h-px flex-1 bg-[#f0ebe1]/12" />
              <span>or</span>
              <span className="h-px flex-1 bg-[#f0ebe1]/12" />
            </div>
            <button
              type="button"
              id="ht-gate-google-btn"
              disabled={googleBusy}
              onClick={async () => {
                if (profiles.length > 0) {
                  setTransferSourceId(profiles.find((profile) => !profile.id.startsWith("google-"))?.id || "");
                  setShowGoogleTransfer(true);
                  return;
                }
                await startGoogleSignIn(null);
              }}
              className="flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-xl border border-[#f0ebe1]/20 bg-[#1b1916] px-4 text-sm font-medium text-[#f0ebe1] transition-colors hover:border-[#e66c49] hover:bg-[#25221d] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.5 12.3c0-.8-.1-1.6-.2-2.4H12v4.5h6.5a5.5 5.5 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.2 0-5.8-2.1-6.8-5H1.2v3.1A12 12 0 0 0 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.2 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.2a12 12 0 0 0 0 10.8l4-3.1Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A11.9 11.9 0 0 0 12 0 12 12 0 0 0 1.2 6.6l4 3.1c1-2.9 3.6-5 6.8-5Z"
                />
              </svg>
              <span>{googleBusy ? "Connecting to Google..." : "Continue with Google"}</span>
            </button>
            {googleError && (
              <p role="alert" className="text-xs text-[#e66c49]">
                {googleError}
              </p>
            )}
          </div>
        )}

        {showGoogleTransfer && (
          <div
            id="ht-google-transfer-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ht-google-transfer-title"
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 px-4 py-8"
          >
            <section className="w-full max-w-md rounded-2xl border border-[#f0ebe1]/20 bg-[#181613] p-6 text-left">
              <h2 id="ht-google-transfer-title" className="text-xl font-semibold text-[#f0ebe1]">
                Keep your guest data?
              </h2>
              <p className="mt-2 text-sm leading-6 text-[#b5ada0]">
                You can copy one local profile’s ratings, lists, and history into the profile linked to your Google sign-in. Your guest profile stays here as a recovery copy. This copy stays in this browser and is not uploaded or synced by this action.
              </p>
              {profiles.some((profile) => !profile.id.startsWith("google-")) && (
                <label htmlFor="ht-google-transfer-source" className="mt-5 block text-sm font-medium text-[#f0ebe1]">
                  Profile to copy
                  <select
                    id="ht-google-transfer-source"
                    value={transferSourceId}
                    onChange={(event) => setTransferSourceId(event.target.value)}
                    className="mt-2 min-h-[48px] w-full rounded-lg border border-[#f0ebe1]/20 bg-[#0e0d0b] px-3 text-base text-[#f0ebe1]"
                  >
                    {profiles.filter((profile) => !profile.id.startsWith("google-")).map((profile) => (
                      <option key={profile.id} value={profile.id}>{profile.name}</option>
                    ))}
                  </select>
                </label>
              )}
              <div className="mt-6 grid gap-2">
                <button
                  type="button"
                  disabled={googleBusy || !transferSourceId}
                  onClick={() => void startGoogleSignIn(transferSourceId || null)}
                  className="min-h-[48px] rounded-lg bg-[#e66c49] px-4 text-sm font-semibold text-[#0e0d0b] disabled:opacity-60"
                >
                  {googleBusy ? "Connecting to Google..." : "Continue with Google and copy data"}
                </button>
                <button
                  type="button"
                  disabled={googleBusy}
                  onClick={() => void startGoogleSignIn(null)}
                  className="min-h-[48px] rounded-lg border border-[#f0ebe1]/20 bg-[#25221d] px-4 text-sm font-medium text-[#f0ebe1] disabled:opacity-60"
                >
                  Continue without copying
                </button>
                <button
                  type="button"
                  disabled={googleBusy}
                  onClick={() => setShowGoogleTransfer(false)}
                  className="min-h-[44px] rounded-lg px-4 text-sm text-[#b5ada0] hover:text-[#f0ebe1]"
                >
                  Cancel
                </button>
              </div>
              {googleError && <p role="alert" className="mt-3 text-sm text-[#e66c49]">{googleError}</p>}
            </section>
          </div>
        )}

        {settingPwFor && (
          <form
            id="ht-gate-set-pw-form"
            onSubmit={handleSetExistingPassword}
            className="mt-8 w-full max-w-sm rounded-2xl border border-[#f0ebe1]/15 bg-[#1b1916] p-6 text-left"
          >
            <h2 className="text-lg font-semibold text-[#f0ebe1]">
              Set password for {settingPwFor.name}
            </h2>
            <p className="mt-1 text-xs text-[#8f877b]">
              Protected with Argon2id on server · PBKDF2-SHA256 locally
            </p>
            <label htmlFor="ht-existing-pw-input" className="mt-4 block text-xs font-medium text-[#b5ada0]">
              New password
            </label>
            <div className="relative mt-1.5">
              <input
                id="ht-existing-pw-input"
                type={showExistingPw ? "text" : "password"}
                value={existingNewPw}
                onChange={(e) => {
                  setExistingNewPw(e.target.value);
                  setSetPwError(null);
                }}
                placeholder="Choose a password"
                autoComplete="new-password"
                maxLength={128}
                autoFocus
                aria-invalid={Boolean(existingNewPw.length > 0 && existingPwCheck.error)}
                className="min-h-[48px] w-full rounded-lg border border-[#f0ebe1]/20 bg-[#0e0d0b] px-4 pr-16 text-base text-[#f0ebe1] placeholder:text-[#8f877b] focus:border-[#e66c49] focus:outline-none focus:ring-2 focus:ring-[#e66c49]/40"
              />
              <button
                type="button"
                aria-label={showExistingPw ? "Hide new password" : "Show new password"}
                onClick={() => setShowExistingPw((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs font-medium text-[#b5ada0] hover:text-[#f0ebe1] focus:outline-none focus:ring-2 focus:ring-[#e66c49]"
              >
                {showExistingPw ? "Hide" : "Show"}
              </button>
            </div>
            {existingPwCheck.strength && (
              <div className="mt-2 flex items-center justify-between text-xs">
                <span
                  className={
                    existingPwCheck.strength.level === "strong"
                      ? "font-medium text-[#63b58b]"
                      : existingPwCheck.strength.level === "fair"
                        ? "font-medium text-[#c9a461]"
                        : "font-medium text-[#f07e5d]"
                  }
                >
                  Strength: {existingPwCheck.strength.label}
                </span>
                <span className="text-[#8f877b]">{existingPwCheck.strength.hint}</span>
              </div>
            )}
            <label htmlFor="ht-existing-pw-confirm-input" className="mt-4 block text-xs font-medium text-[#b5ada0]">
              Confirm password
            </label>
            <div className="relative mt-1.5">
              <input
                id="ht-existing-pw-confirm-input"
                type={showExistingConfirmPw ? "text" : "password"}
                value={existingConfirmPw}
                onChange={(e) => {
                  setExistingConfirmPw(e.target.value);
                  setSetPwError(null);
                }}
                placeholder="Re-enter your password"
                autoComplete="new-password"
                maxLength={128}
                aria-invalid={Boolean(existingConfirmPw.length > 0 && !existingPwCheck.matches)}
                aria-describedby="ht-existing-pw-match"
                className="min-h-[48px] w-full rounded-lg border border-[#f0ebe1]/20 bg-[#0e0d0b] px-4 pr-16 text-base text-[#f0ebe1] placeholder:text-[#8f877b] focus:border-[#e66c49] focus:outline-none focus:ring-2 focus:ring-[#e66c49]/40"
              />
              <button
                type="button"
                aria-label={showExistingConfirmPw ? "Hide confirm password" : "Show confirm password"}
                onClick={() => setShowExistingConfirmPw((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs font-medium text-[#b5ada0] hover:text-[#f0ebe1] focus:outline-none focus:ring-2 focus:ring-[#e66c49]"
              >
                {showExistingConfirmPw ? "Hide" : "Show"}
              </button>
            </div>
            {(existingConfirmPw.length > 0 || existingNewPw.length > 0) && (
              <p
                id="ht-existing-pw-match"
                className={`mt-1.5 text-xs ${
                  existingPwCheck.matches
                    ? "text-[#63b58b]"
                    : existingConfirmPw.length > 0
                      ? "text-[#f07e5d]"
                      : "text-[#8f877b]"
                }`}
              >
                {existingPwCheck.matches
                  ? "Passwords match."
                  : existingConfirmPw.length > 0
                    ? "Passwords do not match."
                    : "Re-enter the same password to confirm."}
              </p>
            )}
            {setPwError && (
              <p role="alert" className="mt-2 text-sm font-medium text-[#f07e5d]">
                {setPwError}
              </p>
            )}
            <div className="mt-5 flex items-center gap-3">
              <button
                type="submit"
                disabled={busy || !existingPwCheck.valid}
                className="min-h-[48px] flex-1 rounded-lg bg-[#e66c49] px-4 text-sm font-semibold text-[#0e0d0b] transition-colors hover:bg-[#f07e5d] disabled:opacity-50"
              >
                {busy ? "Saving" : "Save and enter"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSettingPwFor(null);
                  setExistingNewPw("");
                  setExistingConfirmPw("");
                  setShowExistingPw(false);
                  setShowExistingConfirmPw(false);
                  setSetPwError(null);
                }}
                className="min-h-[48px] rounded-lg border border-[#f0ebe1]/20 bg-[#25221d] px-4 text-sm font-medium text-[#f0ebe1]"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {selected && (
          <form
            id="ht-gate-password-form"
            onSubmit={handleVerifySubmit}
            className="mt-8 w-full max-w-sm rounded-2xl border border-[#f0ebe1]/15 bg-[#1b1916] p-6 text-left"
          >
            <div className="mb-4 flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#25221d] text-lg font-semibold text-[#c9a461]">
                {selected.name.charAt(0).toUpperCase()}
              </div>
              <div>
                <div className="text-base font-semibold text-[#f0ebe1]">{selected.name}</div>
                <div className="text-xs text-[#8f877b]">
                  {(process.env.NEXT_PUBLIC_API_BASE_URL || "").trim() ||
                  selected.passwordHash?.startsWith("$argon2")
                    ? "Protected with Argon2id on server · PBKDF2-SHA256 locally"
                    : "Locked locally with PBKDF2-SHA256"}
                </div>
              </div>
            </div>

            <label htmlFor="ht-gate-pw-input" className="block text-xs font-medium text-[#b5ada0]">
              Password
            </label>
            <div className="relative mt-1.5">
              <input
                ref={pwInputRef}
                id="ht-gate-pw-input"
                type={showUnlockPw ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                autoComplete="current-password"
                maxLength={128}
                className="min-h-[48px] w-full rounded-lg border border-[#f0ebe1]/20 bg-[#0e0d0b] px-4 pr-16 text-base text-[#f0ebe1] placeholder:text-[#8f877b] focus:border-[#e66c49] focus:outline-none focus:ring-2 focus:ring-[#e66c49]/40"
              />
              <button
                type="button"
                aria-label={showUnlockPw ? "Hide password" : "Show password"}
                onClick={() => setShowUnlockPw((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs font-medium text-[#b5ada0] hover:text-[#f0ebe1] focus:outline-none focus:ring-2 focus:ring-[#e66c49]"
              >
                {showUnlockPw ? "Hide" : "Show"}
              </button>
            </div>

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
                className="min-h-[48px] flex-1 rounded-lg bg-[#e66c49] px-4 text-sm font-semibold text-[#0e0d0b] transition-colors hover:bg-[#f07e5d] disabled:opacity-60"
              >
                {busy ? "Unlocking" : "Unlock"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelected(null);
                  setPassword("");
                  setShowUnlockPw(false);
                  setError(null);
                }}
                className="min-h-[48px] rounded-lg border border-[#f0ebe1]/20 bg-[#25221d] px-4 text-sm font-medium text-[#f0ebe1] hover:border-[#f0ebe1]/45"
              >
                Back
              </button>
            </div>
          </form>
        )}

        {showAdd && addStep === 1 && (
          <form
            id="ht-gate-add-form"
            onSubmit={handleStep1Next}
            className="mt-8 w-full max-w-sm rounded-2xl border border-[#f0ebe1]/15 bg-[#1b1916] p-6 text-left"
          >
            <div className="mb-1 text-xs font-medium text-[#c9a461] tabular-nums">
              Step 1 of 2
            </div>
            <h2 className="text-lg font-semibold text-[#f0ebe1]">Create profile</h2>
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
              autoFocus
              className="mt-1.5 min-h-[48px] w-full rounded-lg border border-[#f0ebe1]/20 bg-[#0e0d0b] px-4 text-base text-[#f0ebe1] placeholder:text-[#8f877b]"
            />

            <label htmlFor="ht-new-profile-pw" className="mt-4 block text-xs font-medium text-[#b5ada0]">
              Password
            </label>
            <div className="relative mt-1.5">
              <input
                id="ht-new-profile-pw"
                type={showNewPw ? "text" : "password"}
                value={newPass}
                onChange={(e) => {
                  setNewPass(e.target.value);
                  setAddError(null);
                  if (e.target.value.length === 0) setNewConfirmPass("");
                }}
                placeholder="Optional · 8–128 characters if set"
                minLength={newPass.length > 0 ? 8 : undefined}
                autoComplete="new-password"
                required={newPass.length > 0}
                maxLength={128}
                className="min-h-[48px] w-full rounded-lg border border-[#f0ebe1]/20 bg-[#0e0d0b] px-4 pr-16 text-base text-[#f0ebe1] placeholder:text-[#8f877b] focus:border-[#e66c49] focus:outline-none focus:ring-2 focus:ring-[#e66c49]/40"
              />
              {newPass.length > 0 && (
                <button
                  type="button"
                  aria-label={showNewPw ? "Hide new password" : "Show new password"}
                  onClick={() => setShowNewPw((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs font-medium text-[#b5ada0] hover:text-[#f0ebe1] focus:outline-none focus:ring-2 focus:ring-[#e66c49]"
                >
                  {showNewPw ? "Hide" : "Show"}
                </button>
              )}
            </div>
            <p className="mt-2 text-xs leading-5 text-[#8f877b]">
              {newPass
                ? "Use 8–128 characters. This password locks this browser’s guest profile; it is not your Google password."
                : "Optional. Leave blank to keep this guest profile unlocked on this device."}
            </p>

            <>
                {newPwCheck.strength && (
                  <div className="mt-2 flex items-center justify-between text-xs">
                    <span
                      className={
                        newPwCheck.strength.level === "strong"
                          ? "font-medium text-[#63b58b]"
                          : newPwCheck.strength.level === "fair"
                            ? "font-medium text-[#c9a461]"
                            : "font-medium text-[#f07e5d]"
                      }
                    >
                      Strength: {newPwCheck.strength.label}
                    </span>
                    <span className="text-[#8f877b]">{newPwCheck.strength.hint}</span>
                  </div>
                )}

                <label htmlFor="ht-new-profile-pw-confirm" className="mt-4 block text-xs font-medium text-[#b5ada0]">
                  Confirm password
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="ht-new-profile-pw-confirm"
                    type={showNewConfirmPw ? "text" : "password"}
                    value={newConfirmPass}
                    onChange={(e) => {
                      setNewConfirmPass(e.target.value);
                      setAddError(null);
                    }}
                    placeholder="Re-enter password"
                    autoComplete="new-password"
                    required={newPass.length > 0}
                    maxLength={128}
                    aria-invalid={Boolean(newConfirmPass.length > 0 && !newPwCheck.matches)}
                    aria-describedby="ht-new-pw-match"
                    className="min-h-[48px] w-full rounded-lg border border-[#f0ebe1]/20 bg-[#0e0d0b] px-4 pr-16 text-base text-[#f0ebe1] placeholder:text-[#8f877b] focus:border-[#e66c49] focus:outline-none focus:ring-2 focus:ring-[#e66c49]/40"
                  />
                  <button
                    type="button"
                    aria-label={showNewConfirmPw ? "Hide confirm password" : "Show confirm password"}
                    onClick={() => setShowNewConfirmPw((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs font-medium text-[#b5ada0] hover:text-[#f0ebe1] focus:outline-none focus:ring-2 focus:ring-[#e66c49]"
                  >
                    {showNewConfirmPw ? "Hide" : "Show"}
                  </button>
                </div>
                <p
                  id="ht-new-pw-match"
                  className={`mt-1.5 text-xs ${
                    newPwCheck.matches
                      ? "text-[#63b58b]"
                      : newConfirmPass.length > 0
                        ? "text-[#f07e5d]"
                        : "text-[#8f877b]"
                  }`}
                >
                  {newPwCheck.matches
                    ? "Passwords match."
                    : newConfirmPass.length > 0
                      ? "Passwords do not match."
                      : "Re-enter the same password to confirm."}
                </p>
            </>

            {addError && (
              <p role="alert" className="mt-2.5 text-sm font-medium text-[#f07e5d]">
                {addError}
              </p>
            )}

            <div className="mt-5 flex items-center gap-3">
              <button
                type="submit"
                disabled={busy || !newPwCheck.valid}
                className="min-h-[48px] flex-1 rounded-lg bg-[#e66c49] px-4 text-sm font-semibold text-[#0e0d0b] transition-colors hover:bg-[#f07e5d] disabled:opacity-50"
              >
                {catalogMovies.length > 0 ? "Next: Taste setup" : busy ? "Creating" : "Create and enter"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAdd(false);
                  setAddStep(1);
                  setNewPass("");
                  setNewConfirmPass("");
                  setShowNewPw(false);
                  setShowNewConfirmPw(false);
                  setAddError(null);
                }}
                className="min-h-[48px] rounded-lg border border-[#f0ebe1]/20 bg-[#25221d] px-4 text-sm font-medium text-[#f0ebe1]"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {showAdd && addStep === 2 && (
          <div
            id="ht-gate-onboard-form"
            className="mt-8 w-full max-w-2xl rounded-2xl border border-[#f0ebe1]/15 bg-[#1b1916] p-5 text-left sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-medium text-[#c9a461] tabular-nums">
                  Step 2 of 2 · {favMovieIds.length} selected
                </div>
                <h2 className="text-lg font-semibold text-[#f0ebe1]">
                  Languages and favorite movies for {newName.trim()}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setAddStep(1)}
                className="min-h-[36px] rounded-lg border border-[#f0ebe1]/15 bg-[#141210] px-3 text-xs font-medium text-[#b5ada0] hover:text-[#f0ebe1]"
              >
                Back
              </button>
            </div>

            {/* 3 Language Picker */}
            <div className="mt-4">
              <div className="mb-2 text-xs font-medium text-[#b5ada0]">
                Languages you watch
              </div>
              <div className="grid grid-cols-3 gap-2">
                {ONBOARD_LANGS.map((lang) => {
                  const active = selectedLangs.includes(lang.key);
                  return (
                    <button
                      key={lang.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleLang(lang.key)}
                      className={`min-h-[44px] rounded-lg border px-3 text-sm font-medium transition-colors ${
                        active
                          ? "border-[#e66c49] bg-[#e66c49] text-[#0e0d0b]"
                          : "border-[#f0ebe1]/15 bg-[#141210] text-[#b5ada0] hover:text-[#f0ebe1]"
                      }`}
                    >
                      {lang.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Favorite Movie Picker */}
            <div className="mt-5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#b5ada0]">
                  Pick 3 or more movies you love (saves as 5-star likes)
                </span>
              </div>
              <input
                type="search"
                value={favQuery}
                onChange={(e) => setFavQuery(e.target.value)}
                placeholder="Search favorite movies"
                aria-label="Search favorite movies"
                className="mb-3 min-h-[44px] w-full rounded-lg border border-[#f0ebe1]/20 bg-[#0e0d0b] px-3 text-sm text-[#f0ebe1] placeholder:text-[#8f877b]"
              />
              <div className="grid max-h-[260px] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
                {onboardCandidates.map((mv) => {
                  const picked = favMovieIds.includes(mv.id);
                  return (
                    <button
                      key={mv.id}
                      type="button"
                      aria-pressed={picked}
                      onClick={() => toggleFavMovie(mv.id)}
                      className={`flex min-h-[56px] flex-col justify-center rounded-lg border p-2.5 text-left transition-colors ${
                        picked
                          ? "border-[#c9a461] bg-[#c9a461]/15 text-[#f0ebe1]"
                          : "border-[#f0ebe1]/10 bg-[#141210] text-[#f0ebe1] hover:border-[#f0ebe1]/35"
                      }`}
                    >
                      <span className="line-clamp-1 text-xs font-semibold">{mv.title}</span>
                      <span className="mt-0.5 text-xs tabular-nums text-[#8f877b]">
                        {mv.year} · {mv.lang_code.toUpperCase()}
                        {picked ? " · Selected" : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {addError && (
              <p role="alert" className="mt-3 text-sm font-medium text-[#f07e5d]">
                {addError}
              </p>
            )}

            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => void finalizeNewProfile(favMovieIds)}
                className="min-h-[48px] flex-1 rounded-lg bg-[#e66c49] px-5 text-sm font-semibold text-[#0e0d0b] transition-colors hover:bg-[#f07e5d] disabled:opacity-60"
              >
                {busy
                  ? "Creating profile"
                  : favMovieIds.length > 0
                    ? `Save and get recommendations (${favMovieIds.length})`
                    : "Save and enter"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void finalizeNewProfile([])}
                className="min-h-[48px] rounded-lg border border-[#f0ebe1]/20 bg-[#25221d] px-4 text-sm font-medium text-[#b5ada0] hover:text-[#f0ebe1]"
              >
                Skip for now
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
