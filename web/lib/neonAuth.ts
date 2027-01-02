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
let memoryBridgeToken: string | null = null;

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1"
  );
}

function resolveBridgeApiBase(): string {
  if (typeof window === "undefined") return "";
  const configured = normalizeSafeServiceUrl(process.env.NEXT_PUBLIC_VERCEL_API_URL || "");
  const hostname = (window.location?.hostname || "").toLowerCase();
  if (hostname === "github.io" || hostname.endsWith(".github.io")) {
    return configured || "https://home-theatre-ai.vercel.app";
  }
  if (configured && !isLoopbackHost(hostname)) {
    try {
      if (new URL(configured).origin !== window.location.origin) {
        return configured;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return "";
}

function isCrossOriginBridge(): boolean {
  return resolveBridgeApiBase().length > 0;
}

function isStaticExportBuild(): boolean {
  // Next.js only inlines NEXT_PUBLIC_* into client bundles; check basePath too so Pages/Playwright skip /api/auth/google-session/.
  return (
    process.env.HT_STATIC_EXPORT === "1" ||
    Boolean((process.env.NEXT_PUBLIC_BASE_PATH || "").trim())
  );
}

function decodeBase64Url(input: string): string {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  if (typeof globalThis.atob === "function") {
    return globalThis.atob(padded);
  }
  return Buffer.from(padded, "base64").toString("utf-8");
}

function isUnexpiredJwt(candidate: unknown, skewSec = 15): candidate is string {
  if (typeof candidate !== "string") return false;
  const trimmed = candidate.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3 || !parts[1]) return false;
  try {
    const payload = JSON.parse(decodeBase64Url(parts[1])) as { exp?: unknown };
    return typeof payload.exp === "number" && payload.exp > Math.floor(Date.now() / 1000) + skewSec;
  } catch {
    return false;
  }
}

let bridgeEpoch = 0;
let sameOriginBridgeSyncedJwt: string | null = null;

function shouldSyncBridgeForJwt(jwt: string): boolean {
  const clean = jwt.trim();
  if (!isUnexpiredJwt(clean)) return false;
  if (isUnexpiredJwt(memoryBridgeToken)) return false;
  if (!isCrossOriginBridge() && sameOriginBridgeSyncedJwt === clean) return false;
  return !isStaticExportBuild() || isCrossOriginBridge();
}

export function clearMemoryGoogleBridgeToken(): void {
  bridgeEpoch += 1;
  memoryBridgeToken = null;
  sameOriginBridgeSyncedJwt = null;
}

export function setMemoryGoogleBridgeToken(token: string | null): boolean {
  if (!token || !token.trim()) {
    memoryBridgeToken = null;
    sameOriginBridgeSyncedJwt = null;
    return true;
  }
  if (isUnexpiredJwt(token, 0)) {
    memoryBridgeToken = token.trim();
    sameOriginBridgeSyncedJwt = null;
    return true;
  }
  return false;
}

export async function requestPersistentBrowserStorage(): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function localAccountAuthRequest(payload: {
  action: "register" | "login" | "logout";
  username?: string;
  password?: string;
  displayName?: string;
}): Promise<{
  ok: boolean;
  profile_id?: string;
  username?: string;
  display_name?: string;
  local_token?: string;
  error?: string;
}> {
  const base = resolveBridgeApiBase();
  const crossOrigin = base.length > 0;
  const res = await fetch(`${base}/api/auth/local-account/`, {
    method: "POST",
    mode: crossOrigin ? "cors" : undefined,
    credentials: crossOrigin ? "omit" : "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "HomeTheatreAI",
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    profile_id?: string;
    username?: string;
    display_name?: string;
    local_token?: string;
    error?: string;
  };
  if (!res.ok) {
    return { ok: false, error: data.error || `Local account request failed (${res.status}).` };
  }
  return {
    ok: true,
    profile_id: data.profile_id,
    username: data.username,
    display_name: data.display_name,
    local_token: data.local_token,
  };
}

export async function getLocalAccountSession(): Promise<{
  profileId: string;
  username: string;
  displayName: string;
} | null> {
  if (typeof window === "undefined" || typeof fetch !== "function") return null;
  if (isStaticExportBuild() && !isCrossOriginBridge()) return null;
  const base = resolveBridgeApiBase();
  const crossOrigin = base.length > 0;
  try {
    const res = await fetch(`${base}/api/auth/local-account/`, {
      method: "GET",
      mode: crossOrigin ? "cors" : undefined,
      credentials: crossOrigin ? "omit" : "same-origin",
      headers: { "X-Requested-With": "HomeTheatreAI" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      authenticated?: boolean;
      profile_id?: string;
      username?: string;
      display_name?: string;
    };
    if (!data.authenticated || !data.profile_id || !data.username) return null;
    return {
      profileId: data.profile_id,
      username: data.username,
      displayName: data.display_name || data.username,
    };
  } catch {
    return null;
  }
}

export function buildTvGoogleLoginUrl(code: string, origin?: string): string {
  const cleanCode = String(code || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
  const resolvedOrigin = (
    origin || (typeof window !== "undefined" ? window.location.origin : "")
  ).replace(/\/+$/, "");
  const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");
  return `${resolvedOrigin}${basePath}/remote/?mode=tv-login&code=${encodeURIComponent(cleanCode)}`;
}

export interface TvPairStartResult {
  code: string;
  pollSecret: string;
  expiresInSec: number;
}

export type TvPairPollResult =
  | { status: "pending" }
  | { status: "expired" }
  | {
      status: "approved";
      profileId: string;
      user: NeonAuthUser;
      bridgeToken: string;
      authProvider?: "google" | "local";
      username?: string;
    };

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown; message?: unknown };
    if (typeof data.error === "string" && data.error.trim()) return data.error.trim();
    if (typeof data.message === "string" && data.message.trim()) return data.message.trim();
  } catch {
    // Non-JSON error body
  }
  return fallback;
}

export async function startTvGooglePair(): Promise<TvPairStartResult> {
  const base = resolveBridgeApiBase();
  const crossOrigin = base.length > 0;
  const res = await fetch(`${base}/api/auth/tv-pair/`, {
    method: "POST",
    mode: crossOrigin ? "cors" : undefined,
    credentials: crossOrigin ? "omit" : "same-origin",
    headers: {
      "Content-Type": "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, `Could not start TV QR sign-in (HTTP ${res.status}).`));
  }
  const data = (await res.json()) as {
    code?: unknown;
    pollSecret?: unknown;
    expiresInSec?: unknown;
  };
  if (
    typeof data.code !== "string" ||
    !data.code.trim() ||
    typeof data.pollSecret !== "string" ||
    !data.pollSecret.trim()
  ) {
    throw new Error("Invalid TV QR sign-in response.");
  }
  const expiresInSec =
    typeof data.expiresInSec === "number" && Number.isFinite(data.expiresInSec) && data.expiresInSec > 0
      ? Math.floor(data.expiresInSec)
      : 300;
  return {
    code: data.code.trim().toUpperCase(),
    pollSecret: data.pollSecret.trim(),
    expiresInSec,
  };
}

export async function pollTvGooglePair(
  code: string,
  pollSecret: string
): Promise<TvPairPollResult> {
  const cleanCode = code.trim().toUpperCase();
  const base = resolveBridgeApiBase();
  const crossOrigin = base.length > 0;
  const res = await fetch(`${base}/api/auth/tv-pair/?code=${encodeURIComponent(cleanCode)}`, {
    method: "GET",
    mode: crossOrigin ? "cors" : undefined,
    credentials: crossOrigin ? "omit" : "same-origin",
    headers: {
      "X-TV-Poll-Secret": pollSecret,
    },
  });
  if (res.status === 404) {
    return { status: "expired" };
  }
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, `TV sign-in status check failed (HTTP ${res.status}).`));
  }
  const data = (await res.json()) as {
    status?: unknown;
    profile_id?: unknown;
    user?: Partial<NeonAuthUser> | null;
    bridge_token?: unknown;
    auth_provider?: unknown;
    username?: unknown;
  };
  if (data.status === "pending") {
    return { status: "pending" };
  }
  if (
    data.status === "approved" &&
    typeof data.profile_id === "string" &&
    data.profile_id.trim() &&
    data.user &&
    typeof data.user.id === "string" &&
    typeof data.user.email === "string" &&
    typeof data.bridge_token === "string" &&
    data.bridge_token.trim()
  ) {
    return {
      status: "approved",
      profileId: data.profile_id.trim(),
      user: {
        id: data.user.id,
        email: data.user.email,
        name: typeof data.user.name === "string" ? data.user.name : null,
        image: typeof data.user.image === "string" ? data.user.image : null,
      },
      bridgeToken: data.bridge_token.trim(),
      ...(data.auth_provider === "local"
        ? {
            authProvider: "local" as const,
            ...(typeof data.username === "string" && data.username.trim()
              ? { username: data.username.trim() }
              : {}),
          }
        : {}),
    };
  }
  throw new Error("Invalid TV sign-in poll response.");
}

export function watchTvPairStream(
  code: string,
  pollSecret: string,
  onWake: () => void
): () => void {
  if (typeof window === "undefined" || typeof fetch !== "function") {
    return () => {};
  }
  const cleanCode = code.trim().toUpperCase();
  const base = resolveBridgeApiBase();
  const crossOrigin = base.length > 0;
  const controller = new AbortController();

  void (async () => {
    try {
      const res = await fetch(
        `${base}/api/auth/tv-pair/stream/?code=${encodeURIComponent(cleanCode)}`,
        {
          method: "GET",
          mode: crossOrigin ? "cors" : undefined,
          credentials: crossOrigin ? "omit" : "same-origin",
          headers: {
            Accept: "text/event-stream",
            "X-TV-Poll-Secret": pollSecret,
          },
          signal: controller.signal,
        }
      );
      if (!res.ok || !res.body) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        if (buf.includes("event: pair_update")) {
          onWake();
          break;
        }
      }
    } catch {
      // Fallback polling handles everything reliably
    }
  })();

  return () => {
    controller.abort();
  };
}

export async function approveTvGooglePair(
  code: string,
  bearerToken?: string | null
): Promise<{ ok: boolean; code: string; user?: { name?: string; email?: string } }> {
  const cleanCode = code.trim().toUpperCase();
  const base = resolveBridgeApiBase();
  const crossOrigin = base.length > 0;
  const trimmedToken = typeof bearerToken === "string" ? bearerToken.trim() : "";
  const res = await fetch(`${base}/api/auth/tv-pair/approve/`, {
    method: "POST",
    mode: crossOrigin ? "cors" : undefined,
    credentials: crossOrigin ? "omit" : "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "HomeTheatreAI",
      ...(trimmedToken ? { Authorization: `Bearer ${trimmedToken}` } : {}),
    },
    body: JSON.stringify({ code: cleanCode }),
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, `Could not approve TV sign-in (HTTP ${res.status}).`));
  }
  const data = (await res.json()) as {
    ok?: unknown;
    code?: unknown;
    user?: { name?: string; email?: string };
  };
  return {
    ok: Boolean(data.ok),
    code: typeof data.code === "string" ? data.code : cleanCode,
    ...(data.user && typeof data.user === "object" ? { user: data.user } : {}),
  };
}

const inFlightBridgeExchanges = new Map<
  string,
  Promise<{ user: NeonAuthUser; bridgeToken: string | null } | null>
>();

async function exchangeOrRestoreGoogleBridge(
  neonJwt?: string | null
): Promise<{ user: NeonAuthUser; bridgeToken: string | null } | null> {
  if (typeof window === "undefined" || typeof fetch !== "function") return null;
  const base = resolveBridgeApiBase();
  const crossOrigin = base.length > 0;
  const cleanJwt = typeof neonJwt === "string" ? neonJwt.trim() : "";
  if (!cleanJwt && crossOrigin) return null;

  const startEpoch = bridgeEpoch;
  const inflightKey = `${startEpoch}:${cleanJwt || "__cookie__"}`;
  const existing = inFlightBridgeExchanges.get(inflightKey);
  if (existing) return existing;

  const url = `${base}/api/auth/google-session/`;
  const request = (async () => {
    try {
      const res = await fetch(url, {
        method: cleanJwt ? "POST" : "GET",
        mode: crossOrigin ? "cors" : undefined,
        credentials: crossOrigin ? "omit" : "same-origin",
        headers: {
          "X-Requested-With": "HomeTheatreAI",
          ...(cleanJwt ? { Authorization: `Bearer ${cleanJwt}` } : {}),
        },
      });
      if (!res.ok || startEpoch !== bridgeEpoch) return null;
      const data = (await res.json()) as {
        authenticated?: boolean;
        user?: Partial<NeonAuthUser> | null;
        bridge_token?: unknown;
      };
      if (startEpoch !== bridgeEpoch) return null;
      if (!data.authenticated || !data.user || typeof data.user.id !== "string" || typeof data.user.email !== "string") {
        return null;
      }
      const bt = isUnexpiredJwt(data.bridge_token, 0) ? data.bridge_token.trim() : null;
      if (startEpoch === bridgeEpoch) {
        if (bt) {
          memoryBridgeToken = bt;
          sameOriginBridgeSyncedJwt = null;
        } else if (!crossOrigin && cleanJwt) {
          sameOriginBridgeSyncedJwt = cleanJwt;
        }
      }
      return {
        user: {
          id: data.user.id,
          email: data.user.email,
          name: typeof data.user.name === "string" ? data.user.name : null,
          image: typeof data.user.image === "string" ? data.user.image : null,
        },
        bridgeToken: bt,
      };
    } catch {
      return null;
    }
  })().finally(() => {
    inFlightBridgeExchanges.delete(inflightKey);
  });

  inFlightBridgeExchanges.set(inflightKey, request);
  return request;
}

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

export const OAUTH_REDIRECT_ATTEMPTS_KEY = "ht_oauth_redirect_attempts";
const OAUTH_LOOP_WINDOW_MS = 60_000;
const OAUTH_MAX_ATTEMPTS = 1;

export function resetGoogleRedirectLoopGuard(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(OAUTH_REDIRECT_ATTEMPTS_KEY);
  } catch {
    // sessionStorage optional
  }
}

function recordAndCheckOAuthRedirectLoop(): void {
  if (typeof window === "undefined") return;
  if (!isCrossOriginBridge() && !isStaticExportBuild()) return;
  try {
    const raw = window.sessionStorage.getItem(OAUTH_REDIRECT_ATTEMPTS_KEY);
    const now = Date.now();
    let count = 0;
    if (raw) {
      const parsed = JSON.parse(raw) as { count?: unknown; ts?: unknown };
      const ts = typeof parsed.ts === "number" ? parsed.ts : 0;
      const prevCount = typeof parsed.count === "number" ? parsed.count : 0;
      if (now - ts < OAUTH_LOOP_WINDOW_MS) {
        count = prevCount;
      }
    }
    if (count >= OAUTH_MAX_ATTEMPTS) {
      throw new Error(
        "Google sign-in cookie was blocked by browser privacy shields. Use TV QR sign-in or allow sign-in cookies for this site."
      );
    }
    window.sessionStorage.setItem(
      OAUTH_REDIRECT_ATTEMPTS_KEY,
      JSON.stringify({ count: count + 1, ts: now })
    );
  } catch (err) {
    if (err instanceof Error && err.message.includes("privacy shields")) {
      throw err;
    }
    // Ignore storage quota / disabled sessionStorage errors
  }
}

export async function signInWithGoogle(callbackURL?: string): Promise<void> {
  const client = getNeonAuthClient();
  if (!client) {
    throw new Error("Google sign-in is not configured for this build.");
  }
  recordAndCheckOAuthRedirectLoop();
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
  if (client) {
    try {
      const res = await client.getSession();
      const data = (res as {
        data?: {
          user?: Partial<NeonAuthUser>;
          session?: { token?: unknown };
        };
      } | null)?.data;
      const user = data?.user;
      if (user && typeof user.id === "string" && typeof user.email === "string") {
        resetGoogleRedirectLoopGuard();
        const sessionJwt = data?.session?.token;
        if (typeof sessionJwt === "string" && shouldSyncBridgeForJwt(sessionJwt)) {
          void exchangeOrRestoreGoogleBridge(sessionJwt);
        }
        return {
          user: {
            id: user.id,
            email: user.email,
            name: typeof user.name === "string" ? user.name : null,
            image: typeof user.image === "string" ? user.image : null,
          },
        };
      }
    } catch {
      // Fall through to first-party HttpOnly bridge cookie recovery
    }
  }

  if (!isCrossOriginBridge() && !isStaticExportBuild()) {
    const restored = await exchangeOrRestoreGoogleBridge(null);
    if (restored?.user) {
      resetGoogleRedirectLoopGuard();
      return { user: restored.user };
    }
  }
  return null;
}

export async function getNeonAuthToken(): Promise<string | null> {
  if (isUnexpiredJwt(memoryBridgeToken)) {
    return memoryBridgeToken;
  }

  const client = getNeonAuthClient();
  if (client) {
    try {
      const sessionRes = await client.getSession();
      const sessionJwt = (sessionRes as {
        data?: { session?: { token?: unknown } };
      } | null)?.data?.session?.token;
      if (isUnexpiredJwt(sessionJwt)) {
        if (shouldSyncBridgeForJwt(sessionJwt)) {
          try {
            await exchangeOrRestoreGoogleBridge(sessionJwt);
          } catch {
            // Swallow safely so callers still receive sessionJwt
          }
        }
        return sessionJwt.trim();
      }
    } catch {
      // Continue to token() and bridge recovery
    }

    try {
      const res = await client.token();
      const token = (res as { data?: { token?: unknown } } | null)?.data?.token;
      if (typeof token === "string" && token.trim().length > 0) {
        const trimmed = token.trim();
        if (shouldSyncBridgeForJwt(trimmed)) {
          try {
            await exchangeOrRestoreGoogleBridge(trimmed);
          } catch {
            // Swallow safely so callers still receive trimmed
          }
        }
        return trimmed;
      }
    } catch {
      // Continue to first-party bridge recovery
    }
  }

  if (!isCrossOriginBridge() && !isStaticExportBuild()) {
    const restored = await exchangeOrRestoreGoogleBridge(null);
    if (isUnexpiredJwt(restored?.bridgeToken)) {
      return restored.bridgeToken;
    }
  }
  return null;
}

export async function signOutNeonAuth(): Promise<void> {
  bridgeEpoch += 1;
  memoryBridgeToken = null;
  sameOriginBridgeSyncedJwt = null;
  if (
    !isCrossOriginBridge() &&
    !isStaticExportBuild() &&
    typeof window !== "undefined" &&
    typeof fetch === "function"
  ) {
    try {
      await fetch("/api/auth/google-session/", {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "X-Requested-With": "HomeTheatreAI" },
      });
    } catch {
      // Best-effort local bridge cookie clear
    }
  }
  const client = getNeonAuthClient();
  if (!client) return;
  try {
    await client.signOut();
  } catch {
    // Ignore network failures on best-effort remote sign-out.
  }
}

const GOOGLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeGoogleEmail(email?: string | null): string {
  const val = String(email || "").trim().toLowerCase();
  if (val.length < 3 || val.length > 254 || /^guest[-_]/i.test(val)) return "";
  return GOOGLE_EMAIL_RE.test(val) ? val : "";
}

export function buildGoogleProfileId(userId: string, email?: string | null): string {
  const canonicalEmail = normalizeGoogleEmail(email);
  if (canonicalEmail) return canonicalEmail;

  const userIdAsEmail = normalizeGoogleEmail(userId);
  if (userIdAsEmail) return userIdAsEmail;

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
  const canonicalEmail = normalizeGoogleEmail(user.email);
  const profileId = buildGoogleProfileId(user.id, canonicalEmail || user.email);
  const legacySubId = buildGoogleProfileId(user.id);
  const existing = profiles.find(
    (p) =>
      p.id === profileId ||
      (canonicalEmail && normalizeGoogleEmail(p.email) === canonicalEmail) ||
      p.id === legacySubId
  );
  if (existing) {
    const locked: Profile = {
      ...existing,
      id: profileId,
      isPrimary: false,
      accountType: "google",
      email: canonicalEmail || existing.email || user.email,
      avatarUrl:
        existing.avatarUrl ||
        (typeof user.image === "string" && user.image.startsWith("https://")
          ? user.image.trim()
          : null),
      passwordHash: null,
    };
    return { profile: locked, isNew: false };
  }
  const fallbackName = (canonicalEmail || user.email).split("@")[0] || "Viewer";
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
      email: canonicalEmail || user.email,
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
  const canonicalEmail = normalizeGoogleEmail(user.email);
  const legacySubId = buildGoogleProfileId(user.id);
  const isMatchingGoogle = (p: Profile) =>
    p.id === buildGoogleProfileId(user.id, canonicalEmail || user.email) ||
    (Boolean(canonicalEmail) && normalizeGoogleEmail(p.email) === canonicalEmail) ||
    p.id === legacySubId;

  const guest = guestProfileId
    ? profiles.find(
        (profile) =>
          profile.id === guestProfileId &&
          !profile.id.startsWith("google-") &&
          !profile.id.startsWith("g_") &&
          !normalizeGoogleEmail(profile.id)
      )
    : undefined;
  const google = findOrCreateGoogleProfile(profiles, user);

  if (!guest || guest.id === google.profile.id) {
    const matched = profiles.filter(isMatchingGoogle);
    if (matched.length > 0) {
      let mergedData = google.profile.data;
      for (const m of matched) {
        if (m.id !== google.profile.id) {
          mergedData = mergeProfileData(mergedData, m.data);
        }
      }
      const nextGoogle: Profile = { ...google.profile, data: mergedData };
      const firstIdx = profiles.findIndex(isMatchingGoogle);
      const rest = profiles.filter((p) => !isMatchingGoogle(p));
      rest.splice(Math.min(firstIdx, rest.length), 0, nextGoogle);
      const migratedLegacy = matched.some((m) => m.id !== google.profile.id);
      return {
        profiles: rest,
        profile: nextGoogle,
        isNew: google.isNew || migratedLegacy,
        copied: false,
      };
    }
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
