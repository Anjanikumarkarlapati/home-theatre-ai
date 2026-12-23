/**
 * Optional Neon Auth (Managed Better Auth) client for Google OAuth on static export.
 *
 * Security invariants:
 * - Static export (`output: "export"`) has no Next.js server middleware or API proxy routes,
 *   so we talk directly to the branch's Managed Better Auth HTTPS endpoint via `@neon/auth`.
 * - Strictly validates `NEXT_PUBLIC_NEON_AUTH_URL` (HTTPS only, or loopback HTTP for local dev;
 *   rejects embedded credentials).
 * - Never writes Neon Auth JWTs or session tokens to `localStorage`/`sessionStorage`.
 * - Returns `null` / disabled when unconfigured so existing household profile login and offline
 *   tests continue working without any network dependency.
 */

import { createAuthClient } from "@neon/auth";
import { BetterAuthReactAdapter } from "@neon/auth/react/adapters";
import { normalizeSafeServiceUrl } from "./authClient";
import { createEmptyProfileData, mergeProfileData } from "./profileStore";
import type { Profile } from "./types";

export interface NeonAuthUser {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
}

export interface NeonAuthSessionInfo {
  user: NeonAuthUser;
}

function buildNeonAuthClient(url: string) {
  return createAuthClient(url, {
    adapter: BetterAuthReactAdapter(),
  });
}

type NeonClient = ReturnType<typeof buildNeonAuthClient>;

let cachedUrl: string | null = null;
let cachedClient: NeonClient | null = null;

export function getNeonAuthUrl(): string {
  const raw = process.env.NEXT_PUBLIC_NEON_AUTH_URL || "";
  return normalizeSafeServiceUrl(raw);
}

export function isNeonAuthConfigured(): boolean {
  return getNeonAuthUrl().length > 0;
}

export function getNeonAuthClient(): NeonClient | null {
  const url = getNeonAuthUrl();
  if (!url) return null;
  if (cachedClient && cachedUrl === url) return cachedClient;
  cachedUrl = url;
  cachedClient = buildNeonAuthClient(url);
  return cachedClient;
}

export function resolveGoogleCallbackUrl(explicitUrl?: string): string {
  if (explicitUrl && explicitUrl.trim()) {
    return explicitUrl.trim();
  }
  if (typeof window !== "undefined") {
    const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");
    return `${window.location.origin}${basePath}/`;
  }
  return "/";
}

export async function signInWithGoogle(callbackURL?: string): Promise<void> {
  const client = getNeonAuthClient();
  if (!client) {
    throw new Error("Google sign-in is not configured for this build.");
  }
  const target = resolveGoogleCallbackUrl(callbackURL);
  const res = await client.signIn.social({
    provider: "google",
    callbackURL: target,
  });
  if (res && typeof res === "object" && "error" in res && res.error) {
    const message =
      typeof (res.error as { message?: unknown }).message === "string"
        ? String((res.error as { message: string }).message)
        : "Google sign-in failed. Please try again.";
    throw new Error(message);
  }
}

export async function getNeonAuthSession(): Promise<NeonAuthSessionInfo | null> {
  const client = getNeonAuthClient();
  if (!client) return null;
  try {
    const res = await client.getSession();
    const user = (res as { data?: { user?: Partial<NeonAuthUser> } } | null)?.data?.user;
    if (!user || typeof user.id !== "string" || typeof user.email !== "string") {
      return null;
    }
    return {
      user: {
        id: user.id,
        email: user.email,
        name: typeof user.name === "string" ? user.name : null,
        image: typeof user.image === "string" ? user.image : null,
      },
    };
  } catch {
    return null;
  }
}

export async function getNeonAuthToken(): Promise<string | null> {
  const client = getNeonAuthClient();
  if (!client) return null;
  try {
    const res = await client.token();
    const token = (res as { data?: { token?: unknown } } | null)?.data?.token;
    return typeof token === "string" && token.trim().length > 0 ? token.trim() : null;
  } catch {
    return null;
  }
}

export async function signOutNeonAuth(): Promise<void> {
  const client = getNeonAuthClient();
  if (!client) return;
  try {
    await client.signOut();
  } catch {
    // Ignore network failures on best-effort remote sign-out.
  }
}

export function buildGoogleProfileId(userId: string): string {
  const cleaned = userId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `google-${cleaned || "user"}`;
}

export function findOrCreateGoogleProfile(
  profiles: Profile[],
  user: NeonAuthUser
): { profile: Profile; isNew: boolean } {
  const profileId = buildGoogleProfileId(user.id);
  const existing = profiles.find((p) => p.id === profileId);
  if (existing) {
    return { profile: existing, isNew: false };
  }
  const fallbackName = user.email.split("@")[0] || "Viewer";
  const displayName = (user.name && user.name.trim() ? user.name.trim() : fallbackName).slice(0, 32);
  const safeAvatar =
    typeof user.image === "string" && user.image.startsWith("https://")
      ? user.image.trim()
      : null;
  return {
    profile: {
      id: profileId,
      name: displayName,
      isPrimary: false,
      accountType: "google",
      email: user.email,
      avatarUrl: safeAvatar,
      passwordHash: null,
      createdAt: Date.now(),
      data: createEmptyProfileData(),
    },
    isNew: true,
  };
}

export const PENDING_GUEST_TRANSFER_KEY = "ht_pending_guest_google_transfer";

export interface GoogleGuestLinkResult {
  profiles: Profile[];
  profile: Profile;
  isNew: boolean;
  copied: boolean;
}

/**
 * Copy one explicitly selected local profile into the signed-in Google profile.
 * Always preserves the real Google account identity (name, email, avatar) — never
 * overwrites the Google display name with a local guest name like "Anjani".
 */
export function linkGuestProfileToGoogle(
  profiles: Profile[],
  user: NeonAuthUser,
  guestProfileId: string | null
): GoogleGuestLinkResult {
  const guest = guestProfileId
    ? profiles.find((profile) => profile.id === guestProfileId && !profile.id.startsWith("google-"))
    : undefined;
  const google = findOrCreateGoogleProfile(profiles, user);

  if (!guest || guest.id === google.profile.id) {
    return {
      profiles: google.isNew ? [...profiles, google.profile] : profiles,
      profile: google.profile,
      isNew: google.isNew,
      copied: false,
    };
  }

  const safeAvatar =
    google.profile.avatarUrl ||
    (typeof user.image === "string" && user.image.startsWith("https://") ? user.image.trim() : null);

  const linked: Profile = {
    ...google.profile,
    accountType: "google",
    email: google.profile.email || user.email,
    avatarUrl: safeAvatar,
    name: google.profile.name,
    data: mergeProfileData(google.profile.data, guest.data),
    passwordHash: null,
  };
  const oldGoogleIndex = profiles.findIndex((profile) => profile.id === linked.id);
  const withoutDuplicate = profiles.filter((profile) => profile.id !== linked.id);
  const insertAt = oldGoogleIndex < 0 ? withoutDuplicate.length : Math.min(oldGoogleIndex, withoutDuplicate.length);
  const nextProfiles = [...withoutDuplicate];
  nextProfiles.splice(insertAt, 0, linked);

  return { profiles: nextProfiles, profile: linked, isNew: google.isNew, copied: true };
}
