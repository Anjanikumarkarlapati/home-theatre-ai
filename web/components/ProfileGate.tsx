"use client";

import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { hashPassword, verifyPassword } from "@/lib/passwordHash";
import { validateNewPasswordPair } from "@/lib/passwordValidation";
import { AuthError, isApiBaseConfigured, loginProfile } from "@/lib/authClient";
import {
  buildGoogleProfileId,
  getNeonAuthSession,
  getNeonAuthToken,
  isNeonAuthConfigured,
  normalizeGoogleEmail,
  PENDING_GUEST_TRANSFER_KEY,
  signInWithGoogle,
} from "@/lib/neonAuth";
import {
  createGuestProfile,
  createProfile,
  isGoogleProfile,
  isGuestProfile,
  toggleProfileListId,
  updateProfileRating,
} from "@/lib/profileStore";
import { ApiError, setProfilePasswordRemote, withBasePath } from "@/lib/apiClient";
import { moveSpatialFocus, type NavDirection } from "@/lib/spatialNav";
import { useCardParallax } from "@/lib/useApplePhysics";
import type { Movie, Profile } from "@/lib/types";

interface ProfileGateProps {
  profiles: Profile[];
  catalogMovies?: Movie[];
  isTv?: boolean;
  onUnlock: (profile: Profile) => void;
  onAddProfile: (profile: Profile) => void;
  onUpdateProfile?: (profile: Profile) => void;
  onSelectPrimaryLang?: (lang: "all" | "te" | "hi" | "en") => void;
  onOpenTvCode?: () => void;
  onOpenGoogleQr?: () => void;
  suspended?: boolean;
}

const ONBOARD_LANGS: Array<{ key: "te" | "hi" | "en"; label: string }> = [
  { key: "te", label: "Telugu" },
  { key: "hi", label: "Hindi" },
  { key: "en", label: "English" },
];

const AVATAR_SURFACES = [
  "from-[#E50914] to-[#8A050C]",
  "from-[#2C2C2E] to-[#181818]",
  "from-[#1D4ED8] to-[#0F265C]",
  "from-[#0F766E] to-[#0A3A36]",
  "from-[#6D28D9] to-[#2E1065]",
];

export function ProfileGate({
  profiles,
  catalogMovies = [],
  isTv = false,
  onUnlock,
  onAddProfile,
  onUpdateProfile,
  onSelectPrimaryLang,
  onOpenTvCode,
  onOpenGoogleQr,
  suspended = false,
}: ProfileGateProps) {
  const [selected, setSelected] = useState<Profile | null>(null);
  const avatarParallax = useCardParallax<HTMLButtonElement>(4.5);
  const [password, setPassword] = useState("");
  const [showUnlockPw, setShowUnlockPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);
  const neonGoogleEnabled = isNeonAuthConfigured();

  // Set password for an open existing profile (promotes it to Household Account)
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
  const deferredFavQuery = useDeferredValue(favQuery);
  const [favMovieIds, setFavMovieIds] = useState<number[]>([]);

  const gateRef = useRef<HTMLDivElement>(null);
  const pwInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (selected && pwInputRef.current) {
      pwInputRef.current.focus();
    }
  }, [selected]);

  // TV-exclusive auto-focus onto primary gate control when entering or returning to the picker
  useEffect(() => {
    if (!isTv || suspended || selected || showAdd || settingPwFor) return;
    const gate = gateRef.current;
    if (!gate) return;
    document.documentElement.dataset.inputMode = "dpad";
    const active = document.activeElement;
    if (!active || active === document.body || !gate.contains(active)) {
      const primary =
        gate.querySelector<HTMLElement>("#ht-gate-tv-qr-btn") ||
        gate.querySelector<HTMLElement>("#ht-gate-tv-code-btn") ||
        gate.querySelector<HTMLElement>("[data-profile-id]") ||
        gate.querySelector<HTMLElement>("#ht-gate-add-btn");
      primary?.focus();
    }
  }, [isTv, suspended, selected, showAdd, settingPwFor]);

  // TV-exclusive 4-way D-pad spatial navigation scoped strictly to #ht-profile-gate
  useEffect(() => {
    if (!isTv || suspended || selected || showAdd || settingPwFor) return;
    const dirMap: Record<string, NavDirection> = {
      ArrowUp: "up",
      ArrowDown: "down",
      ArrowLeft: "left",
      ArrowRight: "right",
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const dir = dirMap[event.key];
      if (!dir) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT" ||
          active.isContentEditable)
      ) {
        return;
      }
      const moved = moveSpatialFocus(dir, {
        container: gateRef.current || undefined,
        strictAxis: true,
      });
      if (moved) {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isTv, suspended, selected, showAdd, settingPwFor]);

  // Separate Signed-In Accounts (Google & password-locked Household) from Guest profiles
  const { accountProfiles, guestProfiles } = useMemo(() => {
    const accounts: Profile[] = [];
    const guests: Profile[] = [];
    for (const p of profiles) {
      if (isGuestProfile(p)) {
        guests.push(p);
      } else {
        accounts.push(p);
      }
    }
    return { accountProfiles: accounts, guestProfiles: guests };
  }, [profiles]);

  const onboardCandidates = useMemo(() => {
    const langSet = new Set(selectedLangs.length > 0 ? selectedLangs : ["te", "hi", "en"]);
    const q = deferredFavQuery.trim().toLowerCase();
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
  }, [catalogMovies, selectedLangs, deferredFavQuery]);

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
    if (isGoogleProfile(p) && !isApiBaseConfigured() && isNeonAuthConfigured()) {
      setBusy(true);
      setGoogleError(null);
      void (async () => {
        try {
          const session = await getNeonAuthSession();
          if (session?.user) {
            const sessionEmail = normalizeGoogleEmail(session.user.email);
            const profileEmail = normalizeGoogleEmail(p.email);
            const matchesProfile =
              (Boolean(sessionEmail) && Boolean(profileEmail) && sessionEmail === profileEmail) ||
              buildGoogleProfileId(session.user.id, session.user.email) === p.id;
            if (!matchesProfile) {
              setGoogleError(
                `Signed in as ${session.user.email}. Click Continue with Google to switch to ${p.email || p.name}.`
              );
              return;
            }
            // Verify token availability/bridge exchange after confirming matching account identity.
            await getNeonAuthToken();
            onUnlock(p);
            return;
          }
          try {
            window.sessionStorage.removeItem(PENDING_GUEST_TRANSFER_KEY);
          } catch {
            // Session storage optional
          }
          setGoogleError("Verifying your Google account on this site to keep ratings synced...");
          await signInWithGoogle();
        } catch {
          setGoogleError("Could not verify Google session. Click Continue with Google to sync.");
        } finally {
          setBusy(false);
        }
      })();
      return;
    }
    if (!p.passwordHash) {
      onUnlock(p);
      return;
    }
    setSelected(p);
  };

  const handleContinueAsGuest = () => {
    if (guestProfiles.length > 0) {
      handleSelectProfile(guestProfiles[0]);
      return;
    }
    const guest = createGuestProfile("Guest");
    onAddProfile(guest);
    onUnlock(guest);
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
      if (isApiBaseConfigured()) {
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

  // Direct Google OAuth launch — handles 3p-cookie loop blocks cleanly without infinite redirects
  const startGoogleSignIn = async () => {
    setGoogleError(null);
    setGoogleBusy(true);
    try {
      try {
        window.sessionStorage.removeItem(PENDING_GUEST_TRANSFER_KEY);
      } catch {
        // Session storage optional
      }
      await signInWithGoogle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not start Google sign-in.";
      const cookieBlocked = /cookie|loop|blocked|redirect|third-party/i.test(msg);
      setGoogleError(
        cookieBlocked
          ? `${msg} Use TV QR Code or Continue as Guest below if your browser blocks third-party cookies.`
          : msg
      );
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
      if (isApiBaseConfigured()) {
        try {
          await setProfilePasswordRemote(settingPwFor.id, existingNewPw, undefined, existingConfirmPw);
        } catch (err) {
          if (err instanceof ApiError) {
            if (err.status === 429) {
              setSetPwError("Too many attempts. Please wait and try again.");
              return;
            }
            if (err.status === 400 || err.status === 401 || err.status === 403 || err.status === 422) {
              setSetPwError(
                err.status === 401 || err.status === 403
                  ? "Sign in to this profile on the server before setting a password."
                  : "Server rejected the password. Check your entries and try again."
              );
              return;
            }
          }
        }
      }
      const hash = await hashPassword(existingNewPw);
      const updated: Profile = {
        ...settingPwFor,
        accountType: "household",
        passwordHash: hash,
      };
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

  const renderProfileAvatar = (p: Profile, idx: number, compact = false) => {
    const grad = AVATAR_SURFACES[idx % AVATAR_SURFACES.length];
    const isGoogle = isGoogleProfile(p);
    const sizeClass = compact
      ? "h-9 w-9 text-sm"
      : isTv
        ? "h-24 w-24 text-4xl"
        : "h-16 w-16 sm:h-20 sm:w-20 lg:h-[84px] lg:w-[84px] text-2xl sm:text-3xl";
    const badgeSizeClass = isTv ? "h-7 w-7" : "h-6 w-6";
    const badgeIconClass = isTv ? "h-4 w-4" : "h-3.5 w-3.5";

    return (
      <span className={`relative flex items-center justify-center rounded-full ${sizeClass}`}>
        <span className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-full">
          {p.avatarUrl ? (
            <img
              src={p.avatarUrl}
              alt=""
              width={84}
              height={84}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
          ) : (
            <span
              className={`flex h-full w-full items-center justify-center rounded-full bg-gradient-to-br font-semibold text-white ${grad}`}
            >
              {p.name.charAt(0).toUpperCase()}
            </span>
          )}
          {!compact && <span aria-hidden="true" className="ht-card-sheen" />}
        </span>
        {p.passwordHash && !compact && (
          <span
            title="Password locked"
            aria-label="Password locked"
            className={`absolute bottom-0 right-0 flex items-center justify-center rounded-full bg-[#181818] text-white ring-2 ring-[#000000] ${badgeSizeClass}`}
          >
            <svg viewBox="0 0 20 20" fill="none" className={badgeIconClass} aria-hidden="true">
              <rect x="4.5" y="9" width="11" height="8" rx="2" stroke="currentColor" strokeWidth="1.8" />
              <path d="M7 9V6.5a3 3 0 0 1 6 0V9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </span>
        )}
        {isGoogle && !compact && (
          <span
            title="Google Account"
            aria-label="Google Account"
            className={`absolute bottom-0 right-0 flex items-center justify-center rounded-full bg-white text-[#141414] ring-2 ring-[#000000] ${badgeSizeClass}`}
          >
            <svg viewBox="0 0 24 24" className={badgeIconClass} aria-hidden="true">
              <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.4H12v4.5h6.5a5.5 5.5 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7Z" />
              <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.2 0-5.8-2.1-6.8-5H1.2v3.1A12 12 0 0 0 12 24Z" />
              <path fill="#FBBC05" d="M5.2 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.2a12 12 0 0 0 0 10.8l4-3.1Z" />
              <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A11.9 11.9 0 0 0 12 0 12 12 0 0 0 1.2 6.6l4 3.1c1-2.9 3.6-5 6.8-5Z" />
            </svg>
          </span>
        )}
      </span>
    );
  };

  return (
    <div
      ref={gateRef}
      id="ht-profile-gate"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ht-gate-title"
      className={`ht-gate-canvas fixed inset-0 z-50 flex h-dvh w-full flex-col items-center overflow-x-hidden overflow-y-auto px-4 text-white sm:px-6 ${
        isTv
          ? "py-6"
          : "pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:py-6"
      }`}
    >
      <div className="my-auto mx-auto flex w-full max-w-3xl flex-col items-center text-center">
        {/* Minimal Apple TV brand lockup */}
        <div className={`flex items-center gap-2.5 ${isTv ? "mb-3.5" : "mb-2.5 sm:mb-3.5"}`}>
          <img
            src={withBasePath("/logo.svg")}
            alt="CineQ"
            width={isTv ? 36 : 32}
            height={isTv ? 36 : 32}
            decoding="async"
            className={isTv ? "h-9 w-9 rounded-[10px]" : "h-7 w-7 rounded-lg sm:h-8 sm:w-8"}
          />
          <span className={`ht-brand-wordmark text-white ${isTv ? "text-[26px]" : "text-[22px] sm:text-[24px]"}`}>
            Cine<span className="text-[#E6B84C]">Q</span>
          </span>
          {isTv && (
            <span className="ht-tv-badge" aria-label="TV Cinema Edition">
              TV
            </span>
          )}
        </div>

        <h1
          id="ht-gate-title"
          className="font-bold tracking-[-0.03em] text-white"
          style={{
            fontSize: isTv ? "clamp(2rem, 3.2vw, 2.75rem)" : "clamp(1.45rem, 2.4vw, 2.125rem)",
            lineHeight: 1.12,
            textWrap: "balance",
          }}
        >
          {showAdd && addStep === 2 ? "Pick your taste" : "Who’s watching?"}
        </h1>
        <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#B3B3B3] sm:text-sm">
          {showAdd && addStep === 2
            ? "Choose languages and favorites so your first recommendations are ready right away."
            : "Sign in with Google for synced personal profiles, choose a household account, or browse as Guest."}
        </p>

        {/* Main View: Primary Sign-In + Accounts + Separated Guest Footer */}
        {!selected && !showAdd && !settingPwFor && (
          <>
            {/* Primary Sign-In Bar (Google direct OAuth on browser, Phone Code on TV) */}
            {(neonGoogleEnabled || onOpenTvCode) && (
              <div className={`flex w-full max-w-xs flex-col items-center gap-2 ${isTv ? "mt-4" : "mt-4 sm:mt-5"}`}>
                {neonGoogleEnabled && !isTv && (
                  <button
                    type="button"
                    id="ht-gate-google-btn"
                    disabled={googleBusy}
                    onClick={() => void startGoogleSignIn()}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-xl bg-white px-4 text-sm font-semibold text-[#141414] shadow-lg transition-colors hover:bg-[#E5E5E5] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" aria-hidden="true">
                      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.4H12v4.5h6.5a5.5 5.5 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7Z" />
                      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.2 0-5.8-2.1-6.8-5H1.2v3.1A12 12 0 0 0 12 24Z" />
                      <path fill="#FBBC05" d="M5.2 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.2a12 12 0 0 0 0 10.8l4-3.1Z" />
                      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A11.9 11.9 0 0 0 12 0 12 12 0 0 0 1.2 6.6l4 3.1c1-2.9 3.6-5 6.8-5Z" />
                    </svg>
                    <span>{googleBusy ? "Connecting to Google..." : "Continue with Google"}</span>
                  </button>
                )}

                {neonGoogleEnabled && isTv && onOpenGoogleQr && (
                  <button
                    type="button"
                    id="ht-gate-tv-qr-btn"
                    onClick={onOpenGoogleQr}
                    className="flex min-h-[54px] w-full items-center justify-center gap-2.5 rounded-xl bg-white px-5 text-[15px] font-bold text-[#141414] ring-2 ring-[#F5C518]/80 shadow-lg transition-colors hover:bg-[#E5E5E5] active:scale-[0.98]"
                  >
                    <svg viewBox="0 0 24 24" className="h-4.5 w-4.5 shrink-0" aria-hidden="true">
                      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.4H12v4.5h6.5a5.5 5.5 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7Z" />
                      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.2 0-5.8-2.1-6.8-5H1.2v3.1A12 12 0 0 0 12 24Z" />
                      <path fill="#FBBC05" d="M5.2 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.2a12 12 0 0 0 0 10.8l4-3.1Z" />
                      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A11.9 11.9 0 0 0 12 0 12 12 0 0 0 1.2 6.6l4 3.1c1-2.9 3.6-5 6.8-5Z" />
                    </svg>
                    <span>Sign in with Google via QR Code</span>
                  </button>
                )}

                {neonGoogleEnabled && isTv && (
                  <p className="max-w-sm rounded-xl border border-[#F5C518]/25 bg-[#101018] px-4 py-2.5 text-sm leading-snug text-[#D4D4DC]">
                    {onOpenGoogleQr
                      ? "1. Tap above · 2. Scan QR with phone · 3. Sync Watchlist, Ratings & Mic."
                      : "For security, sign in with Google on your phone browser or pair using a TV code."}
                  </p>
                )}

                {onOpenTvCode && (
                  <button
                    type="button"
                    id="ht-gate-tv-code-btn"
                    onClick={onOpenTvCode}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-white/[0.08] px-4 text-sm font-semibold text-white ring-1 ring-white/15 transition-colors hover:bg-white/[0.14]"
                  >
                    Use Phone / TV Code
                  </button>
                )}

                {googleError && (
                  <p role="alert" className="text-xs font-medium text-[#FF6B6B]">
                    {googleError}
                  </p>
                )}
              </div>
            )}

            {/* Signed-In Accounts & Household Profiles Picker */}
            <div className={`flex w-full flex-wrap items-start justify-center gap-4 sm:gap-6 ${isTv ? "mt-5" : "mt-5 sm:mt-6"}`}>
              {accountProfiles.map((p, idx) => (
                <div key={p.id} className="flex flex-col items-center">
                  <button
                    type="button"
                    data-profile-id={p.id}
                    aria-label={p.name}
                    disabled={busy || googleBusy}
                    onClick={() => handleSelectProfile(p)}
                    onPointerEnter={avatarParallax.onPointerEnter}
                    onPointerMove={avatarParallax.onPointerMove}
                    onPointerLeave={avatarParallax.onPointerLeave}
                    className="ht-avatar-card group relative flex flex-col items-center justify-center rounded-full shadow-[0_14px_30px_rgba(0,0,0,0.62)] ring-1 ring-white/15 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {renderProfileAvatar(p, idx)}
                    <span className="sr-only">{p.name}</span>
                  </button>
                  <div className="mt-2 flex flex-col items-center">
                    <span className="max-w-[128px] truncate text-sm font-semibold text-white sm:text-[15px]">{p.name}</span>
                    <span className="mt-0.5 max-w-[140px] truncate text-xs text-[#B3B3B3]">
                      {isGoogleProfile(p)
                        ? p.email || "Google Account"
                        : "Household Account"}
                    </span>
                  </div>
                </div>
              ))}

              <div className="flex flex-col items-center">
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
                  aria-label="Add profile"
                  className={`ht-avatar-card flex items-center justify-center rounded-full border border-dashed border-white/28 bg-[#181818] font-light text-[#B3B3B3] transition-colors hover:border-white/60 hover:text-white ${
                    isTv
                      ? "h-24 w-24 text-4xl"
                      : "h-16 w-16 text-2xl sm:h-20 sm:w-20 sm:text-3xl lg:h-[84px] lg:w-[84px]"
                  }`}
                >
                  +
                </button>
                <span className={`text-sm font-medium text-[#B3B3B3] sm:text-[15px] ${isTv ? "mt-2.5" : "mt-2"}`}>
                  Add profile
                </span>
              </div>
            </div>

            {/* Distinct, Subtly Separated Guest Access Section */}
            <div
              id="ht-gate-guest-section"
              className={`w-full max-w-lg border-t border-white/[0.08] ${isTv ? "mt-5 pt-4" : "mt-5 pt-4 sm:mt-6 sm:pt-5"}`}
            >
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[#9CA3AF]">
                Guest Access · Saved only in this browser
              </p>

              <div className={`flex flex-wrap items-center justify-center gap-2.5 ${isTv ? "mt-2.5" : "mt-3"}`}>
                {guestProfiles.map((p, idx) => (
                  <div
                    key={p.id}
                    className="flex items-center gap-2 rounded-2xl border border-white/[0.1] bg-[#181818]/90 p-1.5 pr-2.5"
                  >
                    <button
                      type="button"
                      data-profile-id={p.id}
                      disabled={busy || googleBusy}
                      onClick={() => handleSelectProfile(p)}
                      className="flex min-h-[44px] items-center gap-2.5 rounded-xl px-1.5 text-left transition-colors hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {renderProfileAvatar(p, idx + 1, true)}
                      <div>
                        <div className="text-sm font-semibold text-white">{p.name}</div>
                        <div className="text-xs text-[#9CA3AF]">Guest · Local only</div>
                      </div>
                    </button>
                    {!p.passwordHash && onUpdateProfile && (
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
                        className="min-h-[44px] rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 text-xs font-medium text-[#B3B3B3] transition-colors hover:border-white/25 hover:text-white"
                      >
                        Set password
                      </button>
                    )}
                  </div>
                ))}

                {guestProfiles.length === 0 && (
                  <button
                    type="button"
                    id="ht-gate-guest-btn"
                    onClick={handleContinueAsGuest}
                    className="min-h-[44px] rounded-xl border border-white/[0.14] bg-white/[0.05] px-4 text-sm font-medium text-[#B3B3B3] transition-colors hover:bg-white/[0.1] hover:text-white"
                  >
                    Continue as Guest
                  </button>
                )}
              </div>
            </div>
          </>
        )}

        {/* Set password form (promotes an open guest profile to a protected household account) */}
        {settingPwFor && (
          <form
            id="ht-gate-set-pw-form"
            onSubmit={handleSetExistingPassword}
            className="mt-5 w-full max-w-sm rounded-2xl border border-white/12 bg-[#181818] p-5 text-left shadow-2xl"
          >
            <h2 className="text-lg font-semibold text-white">
              Set password for {settingPwFor.name}
            </h2>
            <p className="mt-1 text-xs text-[#8C8C8C]">
              Argon2id on server · PBKDF2-SHA256 locally
            </p>
            <label htmlFor="ht-existing-pw-input" className="mt-4 block text-xs font-medium text-[#B3B3B3]">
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
                className="min-h-[48px] w-full rounded-xl border border-white/18 bg-[#141414] px-4 pr-16 text-base text-white placeholder:text-[#8C8C8C]"
              />
              <button
                type="button"
                aria-label={showExistingPw ? "Hide new password" : "Show new password"}
                onClick={() => setShowExistingPw((v) => !v)}
                className="absolute right-1 top-1/2 flex min-h-[44px] min-w-[44px] -translate-y-1/2 items-center justify-center rounded-lg px-2 text-xs font-medium text-[#B3B3B3] hover:text-white"
              >
                {showExistingPw ? "Hide" : "Show"}
              </button>
            </div>
            {existingPwCheck.strength && (
              <div className="mt-2 flex items-center justify-between text-xs">
                <span
                  className={
                    existingPwCheck.strength.level === "strong"
                      ? "font-medium text-[#46D369]"
                      : existingPwCheck.strength.level === "fair"
                        ? "font-medium text-[#F5C518]"
                        : "font-medium text-[#FF6B6B]"
                  }
                >
                  Strength: {existingPwCheck.strength.label}
                </span>
                <span className="text-[#8C8C8C]">{existingPwCheck.strength.hint}</span>
              </div>
            )}
            <label htmlFor="ht-existing-pw-confirm-input" className="mt-4 block text-xs font-medium text-[#B3B3B3]">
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
                className="min-h-[48px] w-full rounded-xl border border-white/18 bg-[#141414] px-4 pr-16 text-base text-white placeholder:text-[#8C8C8C]"
              />
              <button
                type="button"
                aria-label={showExistingConfirmPw ? "Hide confirm password" : "Show confirm password"}
                onClick={() => setShowExistingConfirmPw((v) => !v)}
                className="absolute right-1 top-1/2 flex min-h-[44px] min-w-[44px] -translate-y-1/2 items-center justify-center rounded-lg px-2 text-xs font-medium text-[#B3B3B3] hover:text-white"
              >
                {showExistingConfirmPw ? "Hide" : "Show"}
              </button>
            </div>
            {(existingConfirmPw.length > 0 || existingNewPw.length > 0) && (
              <p
                id="ht-existing-pw-match"
                className={`mt-1.5 text-xs ${
                  existingPwCheck.matches
                    ? "text-[#46D369]"
                    : existingConfirmPw.length > 0
                      ? "text-[#FF6B6B]"
                      : "text-[#9CA3AF]"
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
              <p role="alert" className="mt-2 text-sm font-medium text-[#FF6B6B]">
                {setPwError}
              </p>
            )}
            <div className="mt-6 flex items-center gap-3">
              <button
                type="submit"
                disabled={busy || !existingPwCheck.valid}
                className="min-h-[48px] flex-1 rounded-xl bg-[#E6B84C] px-4 text-sm font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63] disabled:opacity-50"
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
                className="min-h-[48px] rounded-xl bg-[#232323] px-4 text-sm font-medium text-white hover:bg-[#2d2d2d]"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {/* Unlock password form */}
        {selected && (
          <form
            id="ht-gate-password-form"
            onSubmit={handleVerifySubmit}
            className="mt-5 w-full max-w-sm rounded-2xl border border-white/12 bg-[#181818] p-5 text-left shadow-2xl"
          >
            <div className="mb-5 flex items-center gap-3.5">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-[#E50914] to-[#8A050C] text-lg font-semibold text-white">
                {selected.name.charAt(0).toUpperCase()}
              </div>
              <div>
                <div className="text-base font-semibold text-white">{selected.name}</div>
                <div className="text-xs text-[#8C8C8C]">
                  {isApiBaseConfigured() || selected.passwordHash?.startsWith("$argon2")
                    ? "Argon2id on server · PBKDF2 locally"
                    : "Locked locally with PBKDF2-SHA256"}
                </div>
              </div>
            </div>

            <label htmlFor="ht-gate-pw-input" className="block text-xs font-medium text-[#B3B3B3]">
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
                className="min-h-[48px] w-full rounded-xl border border-white/18 bg-[#141414] px-4 pr-16 text-base text-white placeholder:text-[#8C8C8C]"
              />
              <button
                type="button"
                aria-label={showUnlockPw ? "Hide password" : "Show password"}
                onClick={() => setShowUnlockPw((v) => !v)}
                className="absolute right-1 top-1/2 flex min-h-[44px] min-w-[44px] -translate-y-1/2 items-center justify-center rounded-lg px-2 text-xs font-medium text-[#B3B3B3] hover:text-white"
              >
                {showUnlockPw ? "Hide" : "Show"}
              </button>
            </div>

            {error && (
              <p id="ht-gate-error" role="alert" className="mt-2.5 text-sm font-medium text-[#FF6B6B]">
                {error}
              </p>
            )}

            <div className="mt-6 flex items-center gap-3">
              <button
                type="submit"
                disabled={busy}
                className="min-h-[48px] flex-1 rounded-xl bg-[#E6B84C] px-4 text-sm font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63] disabled:opacity-60"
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
                className="min-h-[48px] rounded-xl bg-[#232323] px-4 text-sm font-medium text-white hover:bg-[#2d2d2d]"
              >
                Back
              </button>
            </div>
          </form>
        )}

        {/* Create profile Step 1 */}
        {showAdd && addStep === 1 && (
          <form
            id="ht-gate-add-form"
            onSubmit={handleStep1Next}
            className="mt-5 w-full max-w-sm rounded-2xl border border-white/12 bg-[#181818] p-5 text-left shadow-2xl"
          >
            <div className="mb-1 text-xs font-medium text-[#E6B84C] tabular-nums">Step 1 of 2</div>
            <h2 className="text-lg font-semibold text-white">Create profile</h2>
            <label htmlFor="ht-new-profile-name" className="mt-4 block text-xs font-medium text-[#B3B3B3]">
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
              className="mt-1.5 min-h-[48px] w-full rounded-xl border border-white/18 bg-[#141414] px-4 text-base text-white placeholder:text-[#8C8C8C]"
            />

            <label htmlFor="ht-new-profile-pw" className="mt-4 block text-xs font-medium text-[#B3B3B3]">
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
                className="min-h-[48px] w-full rounded-xl border border-white/18 bg-[#141414] px-4 pr-16 text-base text-white placeholder:text-[#8C8C8C]"
              />
              {newPass.length > 0 && (
                <button
                  type="button"
                  aria-label={showNewPw ? "Hide new password" : "Show new password"}
                  onClick={() => setShowNewPw((v) => !v)}
                  className="absolute right-1 top-1/2 flex min-h-[44px] min-w-[44px] -translate-y-1/2 items-center justify-center rounded-lg px-2 text-xs font-medium text-[#B3B3B3] hover:text-white"
                >
                  {showNewPw ? "Hide" : "Show"}
                </button>
              )}
            </div>
            <p className="mt-2 text-xs leading-5 text-[#8C8C8C]">
              {newPass
                ? "Creates a password-protected Household Account on this device."
                : "Optional. Leave blank to create a browser-local Guest profile."}
            </p>

            {newPwCheck.strength && (
              <div className="mt-2 flex items-center justify-between text-xs">
                <span
                  className={
                    newPwCheck.strength.level === "strong"
                      ? "font-medium text-[#46D369]"
                      : newPwCheck.strength.level === "fair"
                        ? "font-medium text-[#F5C518]"
                        : "font-medium text-[#FF6B6B]"
                  }
                >
                  Strength: {newPwCheck.strength.label}
                </span>
                <span className="text-[#8C8C8C]">{newPwCheck.strength.hint}</span>
              </div>
            )}

            <label htmlFor="ht-new-profile-pw-confirm" className="mt-4 block text-xs font-medium text-[#B3B3B3]">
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
                className="min-h-[48px] w-full rounded-xl border border-white/18 bg-[#141414] px-4 pr-16 text-base text-white placeholder:text-[#8C8C8C]"
              />
              <button
                type="button"
                aria-label={showNewConfirmPw ? "Hide confirm password" : "Show confirm password"}
                onClick={() => setShowNewConfirmPw((v) => !v)}
                className="absolute right-1 top-1/2 flex min-h-[44px] min-w-[44px] -translate-y-1/2 items-center justify-center rounded-lg px-2 text-xs font-medium text-[#B3B3B3] hover:text-white"
              >
                {showNewConfirmPw ? "Hide" : "Show"}
              </button>
            </div>
            <p
              id="ht-new-pw-match"
              className={`mt-1.5 text-xs ${
                newPwCheck.matches
                  ? "text-[#46D369]"
                  : newConfirmPass.length > 0
                    ? "text-[#FF6B6B]"
                    : "text-[#9CA3AF]"
              }`}
            >
              {newPwCheck.matches
                ? "Passwords match."
                : newConfirmPass.length > 0
                  ? "Passwords do not match."
                  : "Re-enter the same password to confirm."}
            </p>

            {addError && (
              <p role="alert" className="mt-2.5 text-sm font-medium text-[#FF6B6B]">
                {addError}
              </p>
            )}

            <div className="mt-6 flex items-center gap-3">
              <button
                type="submit"
                disabled={busy || !newPwCheck.valid}
                className="min-h-[48px] flex-1 rounded-xl bg-[#E6B84C] px-4 text-sm font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63] disabled:opacity-50"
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
                className="min-h-[48px] rounded-xl bg-[#232323] px-4 text-sm font-medium text-white hover:bg-[#2d2d2d]"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {/* Create profile Step 2: Taste onboarding */}
        {showAdd && addStep === 2 && (
          <div
            id="ht-gate-onboard-form"
            className="mt-5 w-full max-w-xl rounded-2xl border border-white/12 bg-[#181818] p-4 text-left shadow-2xl sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-medium text-[#E6B84C] tabular-nums">
                  Step 2 of 2 · {favMovieIds.length} selected
                </div>
                <h2 className="mt-0.5 text-lg font-semibold text-white">
                  Languages and favorites for {newName.trim()}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setAddStep(1)}
                className="min-h-[44px] rounded-xl bg-[#232323] px-3.5 text-xs font-medium text-[#B3B3B3] hover:text-white"
              >
                Back
              </button>
            </div>

            <div className="mt-4">
              <div className="mb-2 text-xs font-medium text-[#B3B3B3]">Languages you watch</div>
              <div className="grid grid-cols-3 gap-2">
                {ONBOARD_LANGS.map((lang) => {
                  const active = selectedLangs.includes(lang.key);
                  return (
                    <button
                      key={lang.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleLang(lang.key)}
                      className={`min-h-[44px] rounded-xl px-3 text-sm font-semibold transition-colors ${
                        active
                          ? "bg-[#E6B84C] text-[#09090B]"
                          : "bg-[#141414] text-[#B3B3B3] hover:bg-[#232323] hover:text-white"
                      }`}
                    >
                      {lang.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-5">
              <div className="mb-2 text-xs font-medium text-[#B3B3B3]">
                Pick 3 or more movies you love (saves as 5-star likes)
              </div>
              <input
                type="search"
                value={favQuery}
                onChange={(e) => setFavQuery(e.target.value)}
                placeholder="Search favorite movies"
                aria-label="Search favorite movies"
                className="mb-3 min-h-[44px] w-full rounded-xl border border-white/15 bg-[#141414] px-3.5 text-sm text-white placeholder:text-[#8C8C8C]"
              />
              <div className="grid max-h-[190px] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:max-h-[230px] sm:grid-cols-3">
                {onboardCandidates.map((mv) => {
                  const picked = favMovieIds.includes(mv.id);
                  return (
                    <button
                      key={mv.id}
                      type="button"
                      aria-pressed={picked}
                      onClick={() => toggleFavMovie(mv.id)}
                      className={`flex min-h-[58px] flex-col justify-center rounded-xl border p-3 text-left transition-colors ${
                        picked
                          ? "border-[#E6B84C] bg-[#E6B84C]/15 text-white"
                          : "border-white/10 bg-[#141414] text-white hover:border-white/30"
                      }`}
                    >
                      <span className="line-clamp-1 text-xs font-semibold">{mv.title}</span>
                      <span className="mt-0.5 text-xs tabular-nums text-[#8C8C8C]">
                        {mv.year} · {mv.lang_code.toUpperCase()}
                        {picked ? " · Selected" : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {addError && (
              <p role="alert" className="mt-3 text-sm font-medium text-[#FF6B6B]">
                {addError}
              </p>
            )}

            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => void finalizeNewProfile(favMovieIds)}
                className="min-h-[48px] flex-1 rounded-xl bg-[#E6B84C] px-5 text-sm font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63] disabled:opacity-60"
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
                className="min-h-[48px] rounded-xl bg-[#232323] px-4 text-sm font-medium text-[#B3B3B3] hover:text-white"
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
