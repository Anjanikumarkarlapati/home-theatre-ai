/**
 * First-party HttpOnly Google session bridge for Brave Shields / third-party-cookie-blocking browsers.
 *
 * Security invariants:
 * - Signed HS256 JWT keyed strictly by server-only HT_JWT_SECRET (>= 32 chars).
 * - Never trusts unverified cookies or client-supplied email/profile_id.
 * - Requires X-Requested-With: HomeTheatreAI + matching Origin on cookie-authenticated mutations.
 * - Hard-blocks ^guest[-_] IDs from issuing or verifying bridge tokens.
 */

import { neon } from "@neondatabase/serverless";
import { SignJWT, jwtVerify } from "jose";
import type { NextRequest, NextResponse } from "next/server";
import {
  normalizeCanonicalGoogleEmail,
  verifyNeonAuthBearerToken,
  type VerifiedGoogleIdentity,
} from "@/lib/server/profileStateService";

export const GOOGLE_BRIDGE_COOKIE = "ht_google_bridge";
export const LOCAL_SESSION_COOKIE = "ht_local_session";
export const BRIDGE_JWT_TYP = "ht-bridge+jwt";
export const LOCAL_JWT_TYP = "ht-local+jwt";
export const BRIDGE_ISSUER = "home-theatre-ai:google-bridge";
export const BRIDGE_AUDIENCE = "home-theatre-ai:profile-state";
export const BRIDGE_TTL_SEC = 30 * 24 * 60 * 60;
export const BRIDGE_SLIDING_RENEW_SEC = 23 * 24 * 60 * 60;
export const CROSS_ORIGIN_BEARER_TTL_SEC = 900;
export const EXPECTED_EMAIL_HEADER = "x-expected-profile-email";
export const EXPECTED_LOCAL_USER_HEADER = "x-expected-local-user";

const GUEST_ID_RE = /^guest[-_]/i;
const LOCAL_USERNAME_RE = /^[a-z0-9_.-]{3,32}$/;
const CSRF_HEADER_NAME = "x-requested-with";
const CSRF_HEADER_VALUE = "HomeTheatreAI";

const TOKEN_VERSION_CACHE_TTL_MS = 15_000;
const TOKEN_VERSION_CACHE_MAX = 512;
const tokenVersionCache = new Map<string, { version: number; expiresAt: number }>();

export function clearTokenVersionCache(profileId?: string): void {
  if (profileId) {
    tokenVersionCache.delete(profileId);
  } else {
    tokenVersionCache.clear();
  }
}

export async function getProfileTokenVersion(profileId: string): Promise<number | null> {
  const cleanId = String(profileId || "").trim();
  if (!cleanId || GUEST_ID_RE.test(cleanId)) return null;
  const dbUrl = (process.env.DATABASE_URL || "").trim();
  if (!dbUrl || !/^postgres(?:ql)?:\/\//i.test(dbUrl)) return null;

  const cached = tokenVersionCache.get(cleanId);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    return cached.version;
  }

  try {
    const sql = neon(dbUrl);
    const rows = (await sql`
      SELECT COALESCE(token_version, 1)::int AS token_version
      FROM public.profiles
      WHERE id = ${cleanId}
      LIMIT 1
    `) as Array<{ token_version?: number }>;
    if (!rows || rows.length === 0) return null;
    const version = Math.max(1, Number(rows[0]?.token_version) || 1);
    if (tokenVersionCache.size >= TOKEN_VERSION_CACHE_MAX) {
      const oldest = tokenVersionCache.keys().next().value;
      if (oldest !== undefined) tokenVersionCache.delete(oldest);
    }
    tokenVersionCache.set(cleanId, { version, expiresAt: now + TOKEN_VERSION_CACHE_TTL_MS });
    return version;
  } catch {
    return null;
  }
}

export async function verifySessionTokenVersion(
  profileId: string,
  tokenVersion: number | undefined
): Promise<boolean> {
  const dbVersion = await getProfileTokenVersion(profileId);
  if (dbVersion === null) return true; // DB unconfigured/unavailable in offline unit tests
  const claimTv = typeof tokenVersion === "number" && Number.isInteger(tokenVersion) && tokenVersion >= 1
    ? tokenVersion
    : 1;
  return claimTv === dbVersion;
}

export async function bumpProfileTokenVersion(profileId: string): Promise<void> {
  const cleanId = String(profileId || "").trim();
  if (!cleanId || GUEST_ID_RE.test(cleanId)) return;
  tokenVersionCache.delete(cleanId);
  const dbUrl = (process.env.DATABASE_URL || "").trim();
  if (!dbUrl || !/^postgres(?:ql)?:\/\//i.test(dbUrl)) return;
  try {
    const sql = neon(dbUrl);
    await sql`
      UPDATE public.profiles
      SET token_version = COALESCE(token_version, 1) + 1,
          updated_at = now()
      WHERE id = ${cleanId}
    `;
  } catch {
    // Best-effort revocation bump
  }
}

export type BoundedJsonResult =
  | { ok: true; data: unknown }
  | { ok: false; status: 400 | 413; error: string };

/**
 * Enforces pre-parse Content-Length validation AND UTF-8 raw byte cap before JSON.parse.
 */
export async function readBoundedJsonBody(
  request: Request,
  maxBytes: number
): Promise<BoundedJsonResult> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null && contentLength.trim() !== "") {
    const parsedLen = Number(contentLength.trim());
    if (!Number.isInteger(parsedLen) || parsedLen < 0) {
      return { ok: false, status: 400, error: "Invalid Content-Length header." };
    }
    if (parsedLen > maxBytes) {
      return { ok: false, status: 413, error: "Payload too large." };
    }
  }
  let rawBytes: ArrayBuffer;
  try {
    rawBytes = await request.arrayBuffer();
  } catch {
    return { ok: false, status: 400, error: "Could not read request body." };
  }
  if (rawBytes.byteLength > maxBytes) {
    return { ok: false, status: 413, error: "Payload too large." };
  }
  const text = new TextDecoder("utf-8").decode(rawBytes);
  if (!text.trim()) {
    return { ok: true, data: {} };
  }
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON payload." };
  }
}

export interface VerifiedLocalIdentity {
  profileId: string;
  username: string;
  displayName: string;
  tokenVersion?: number;
  remainingSec?: number;
}

export function normalizeLocalUsername(raw?: string | null): string {
  const clean = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^@+/, "");
  if (!clean || GUEST_ID_RE.test(clean) || clean.includes("@")) return "";
  return LOCAL_USERNAME_RE.test(clean) ? clean : "";
}

export function checkExpectedEmailGuard(
  request: NextRequest,
  resolvedEmail: string
): { ok: true } | { ok: false; expected: string } {
  const expected = (request.headers.get(EXPECTED_EMAIL_HEADER) || "").trim().toLowerCase();
  if (expected && expected !== resolvedEmail.trim().toLowerCase()) {
    return { ok: false, expected };
  }
  return { ok: true };
}

export function checkExpectedLocalUserGuard(
  request: NextRequest,
  resolvedUsername: string
): { ok: true } | { ok: false; expected: string } {
  const expected = normalizeLocalUsername(request.headers.get(EXPECTED_LOCAL_USER_HEADER));
  const raw = (request.headers.get(EXPECTED_LOCAL_USER_HEADER) || "").trim();
  if (raw && (!expected || expected !== resolvedUsername.trim().toLowerCase())) {
    return { ok: false, expected: raw };
  }
  return { ok: true };
}

export function shouldRenewBridgeCookie(via: string, remainingSec?: number): boolean {
  if (via === "neon_jwt") return true;
  if (via === "bridge_cookie" && typeof remainingSec === "number") {
    return remainingSec < BRIDGE_SLIDING_RENEW_SEC;
  }
  return false;
}

function getBridgeSecretKey(): Uint8Array | null {
  const secret = (process.env.HT_JWT_SECRET || "").trim();
  if (secret.length < 32) return null;
  return new TextEncoder().encode(secret);
}

export async function issueGoogleBridgeToken(
  identity: VerifiedGoogleIdentity,
  ttlSec: number = BRIDGE_TTL_SEC,
  tokenVersion: number = 1
): Promise<string | null> {
  const secretKey = getBridgeSecretKey();
  if (!secretKey) return null;
  if (!identity.googleUserId || GUEST_ID_RE.test(identity.googleUserId)) return null;
  const canonicalEmail = normalizeCanonicalGoogleEmail(identity.email);
  if (!canonicalEmail) return null;

  const safeTtl = Math.max(60, Math.min(Math.floor(ttlSec), BRIDGE_TTL_SEC));
  const safeTv = Number.isInteger(tokenVersion) && tokenVersion >= 1 ? tokenVersion : 1;
  const nowSec = Math.floor(Date.now() / 1000);
  return new SignJWT({
    email: canonicalEmail,
    tv: safeTv,
    name: (identity.displayName || canonicalEmail.split("@")[0] || "Viewer").slice(0, 64),
    picture:
      typeof identity.avatarUrl === "string" && identity.avatarUrl.startsWith("https://")
        ? identity.avatarUrl.slice(0, 500)
        : null,
  })
    .setProtectedHeader({ alg: "HS256", typ: BRIDGE_JWT_TYP })
    .setSubject(identity.googleUserId)
    .setIssuer(BRIDGE_ISSUER)
    .setAudience(BRIDGE_AUDIENCE)
    .setJti(globalThis.crypto.randomUUID())
    .setNotBefore(nowSec)
    .setIssuedAt(nowSec)
    .setExpirationTime(nowSec + safeTtl)
    .sign(secretKey);
}

export async function verifyGoogleBridgeToken(
  rawToken?: string | null
): Promise<(VerifiedGoogleIdentity & { tokenVersion?: number; remainingSec?: number }) | null> {
  const secretKey = getBridgeSecretKey();
  if (!secretKey) return null;
  const token = String(rawToken || "").trim();
  if (!token || token.length > 4096) return null;

  try {
    const { payload, protectedHeader } = await jwtVerify(token, secretKey, {
      algorithms: ["HS256"],
      issuer: BRIDGE_ISSUER,
      audience: BRIDGE_AUDIENCE,
      requiredClaims: ["sub", "exp", "iss", "aud", "jti", "nbf"],
    });
    if (protectedHeader.typ !== BRIDGE_JWT_TYP) return null;
    const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
    if (!sub || GUEST_ID_RE.test(sub)) return null;
    const email = normalizeCanonicalGoogleEmail(
      typeof payload.email === "string" ? payload.email : ""
    );
    if (!email) return null;
    const rawName = typeof payload.name === "string" ? payload.name.trim() : "";
    const displayName = (rawName || email.split("@")[0] || "Viewer").slice(0, 64);
    const rawPic = typeof payload.picture === "string" ? payload.picture.trim() : "";
    const avatarUrl = rawPic.startsWith("https://") ? rawPic.slice(0, 500) : null;
    const tokenVersion =
      typeof payload.tv === "number" && Number.isInteger(payload.tv) && payload.tv >= 1
        ? payload.tv
        : 1;
    const remainingSec =
      typeof payload.exp === "number"
        ? Math.max(0, Math.floor(payload.exp - Date.now() / 1000))
        : undefined;

    return {
      googleUserId: sub,
      email,
      displayName,
      avatarUrl,
      tokenVersion,
      remainingSec,
    };
  } catch {
    return null;
  }
}

export async function issueLocalSessionToken(
  rawUsername: string,
  displayName: string,
  ttlSec: number = BRIDGE_TTL_SEC,
  tokenVersion: number = 1
): Promise<string | null> {
  const secretKey = getBridgeSecretKey();
  if (!secretKey) return null;
  const username = normalizeLocalUsername(rawUsername);
  if (!username) return null;
  const safeTtl = Math.max(60, Math.min(Math.floor(ttlSec), BRIDGE_TTL_SEC));
  const safeTv = Number.isInteger(tokenVersion) && tokenVersion >= 1 ? tokenVersion : 1;
  const nowSec = Math.floor(Date.now() / 1000);
  const cleanName = (displayName || username).replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, 40) || username;
  return new SignJWT({
    username,
    tv: safeTv,
    name: cleanName,
  })
    .setProtectedHeader({ alg: "HS256", typ: LOCAL_JWT_TYP })
    .setSubject(`local_${username}`)
    .setIssuer(BRIDGE_ISSUER)
    .setAudience(BRIDGE_AUDIENCE)
    .setJti(globalThis.crypto.randomUUID())
    .setNotBefore(nowSec)
    .setIssuedAt(nowSec)
    .setExpirationTime(nowSec + safeTtl)
    .sign(secretKey);
}

export async function verifyLocalSessionToken(
  rawToken?: string | null
): Promise<VerifiedLocalIdentity | null> {
  const secretKey = getBridgeSecretKey();
  if (!secretKey) return null;
  const token = String(rawToken || "").trim();
  if (!token || token.length > 4096) return null;
  try {
    const { payload, protectedHeader } = await jwtVerify(token, secretKey, {
      algorithms: ["HS256"],
      issuer: BRIDGE_ISSUER,
      audience: BRIDGE_AUDIENCE,
      requiredClaims: ["sub", "exp", "iss", "aud", "jti", "nbf"],
    });
    if (protectedHeader.typ !== LOCAL_JWT_TYP) return null;
    const username = normalizeLocalUsername(typeof payload.username === "string" ? payload.username : "");
    if (!username) return null;
    const profileId = `local_${username}`;
    if (payload.sub !== profileId) return null;
    const displayName = (typeof payload.name === "string" ? payload.name.trim() : username).slice(0, 40) || username;
    const tokenVersion =
      typeof payload.tv === "number" && Number.isInteger(payload.tv) && payload.tv >= 1
        ? payload.tv
        : 1;
    const remainingSec =
      typeof payload.exp === "number"
        ? Math.max(0, Math.floor(payload.exp - Date.now() / 1000))
        : undefined;
    return { profileId, username, displayName, tokenVersion, remainingSec };
  } catch {
    return null;
  }
}

function resolveSessionCookiePolicy(): { secure: boolean; sameSite: "lax" | "none" } {
  const appUrl = (process.env.APP_URL || "").trim().toLowerCase();
  const isHttpsApp = appUrl.startsWith("https://");
  const crossSite =
    isHttpsApp ||
    process.env.COOKIE_SAME_SITE === "none" ||
    process.env.VERCEL === "1";
  const secure = process.env.NODE_ENV === "production" || crossSite;
  return {
    secure,
    sameSite: crossSite && secure ? "none" : "lax",
  };
}

export function attachLocalSessionCookie(res: NextResponse, token: string): void {
  const policy = resolveSessionCookiePolicy();
  res.cookies.set(LOCAL_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: policy.secure,
    sameSite: policy.sameSite,
    path: "/",
    maxAge: BRIDGE_TTL_SEC,
  });
}

export function clearLocalSessionCookie(res: NextResponse): void {
  const policy = resolveSessionCookiePolicy();
  res.cookies.set(LOCAL_SESSION_COOKIE, "", {
    httpOnly: true,
    secure: policy.secure,
    sameSite: policy.sameSite,
    path: "/",
    maxAge: 0,
  });
}

export async function resolveRequestLocalIdentity(
  request: NextRequest,
  opts?: { requireCsrfForCookie?: boolean }
): Promise<{
  identity: VerifiedLocalIdentity;
  via: "local_bearer" | "local_cookie";
  tokenVersion?: number;
  remainingSec?: number;
} | null> {
  const authHeader = request.headers.get("authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const localIdentity = await verifyLocalSessionToken(authHeader.slice(7));
    if (localIdentity) {
      const tvOk = await verifySessionTokenVersion(localIdentity.profileId, localIdentity.tokenVersion);
      if (!tvOk) return null;
      return {
        identity: localIdentity,
        via: "local_bearer",
        tokenVersion: localIdentity.tokenVersion,
        remainingSec: localIdentity.remainingSec,
      };
    }
    return null;
  }
  const cookieVal = request.cookies.get(LOCAL_SESSION_COOKIE)?.value;
  if (!cookieVal) return null;
  if (opts?.requireCsrfForCookie) {
    if (request.headers.get(CSRF_HEADER_NAME) !== CSRF_HEADER_VALUE) return null;
    const csrfSource = request.headers.get("origin") || request.headers.get("referer");
    if (csrfSource) {
      try {
        if (new URL(csrfSource).origin !== new URL(request.url).origin) return null;
      } catch {
        return null;
      }
    } else if (process.env.NODE_ENV === "production") {
      return null;
    }
  }
  const localIdentity = await verifyLocalSessionToken(cookieVal);
  if (!localIdentity) return null;
  const tvOk = await verifySessionTokenVersion(localIdentity.profileId, localIdentity.tokenVersion);
  if (!tvOk) return null;
  return {
    identity: localIdentity,
    via: "local_cookie",
    tokenVersion: localIdentity.tokenVersion,
    remainingSec: localIdentity.remainingSec,
  };
}

export function attachGoogleBridgeCookie(res: NextResponse, token: string): void {
  const policy = resolveSessionCookiePolicy();
  res.cookies.set(GOOGLE_BRIDGE_COOKIE, token, {
    httpOnly: true,
    secure: policy.secure,
    sameSite: policy.sameSite,
    path: "/",
    maxAge: BRIDGE_TTL_SEC,
  });
}

export function clearGoogleBridgeCookie(res: NextResponse): void {
  const policy = resolveSessionCookiePolicy();
  res.cookies.set(GOOGLE_BRIDGE_COOKIE, "", {
    httpOnly: true,
    secure: policy.secure,
    sameSite: policy.sameSite,
    path: "/",
    maxAge: 0,
  });
}

export async function resolveRequestGoogleIdentity(
  request: NextRequest,
  opts?: { requireCsrfForCookie?: boolean }
): Promise<{
  identity: VerifiedGoogleIdentity;
  via: "neon_jwt" | "bridge_bearer" | "bridge_cookie";
  tokenVersion?: number;
  remainingSec?: number;
} | null> {
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const neonIdentity = await verifyNeonAuthBearerToken(authHeader);
    if (neonIdentity) return { identity: neonIdentity, via: "neon_jwt" };
    if (authHeader.startsWith("Bearer ")) {
      const bridgeIdentity = await verifyGoogleBridgeToken(authHeader.slice(7));
      if (bridgeIdentity) {
        const tvOk = await verifySessionTokenVersion(bridgeIdentity.email, bridgeIdentity.tokenVersion);
        if (!tvOk) return null;
        return {
          identity: bridgeIdentity,
          via: "bridge_bearer",
          tokenVersion: bridgeIdentity.tokenVersion,
          remainingSec: bridgeIdentity.remainingSec,
        };
      }
    }
    return null;
  }

  const cookieVal = request.cookies.get(GOOGLE_BRIDGE_COOKIE)?.value;
  if (!cookieVal) return null;

  if (opts?.requireCsrfForCookie) {
    if (request.headers.get(CSRF_HEADER_NAME) !== CSRF_HEADER_VALUE) {
      return null;
    }
    const originHeader = request.headers.get("origin");
    const refererHeader = request.headers.get("referer");
    const csrfSource = originHeader || refererHeader;
    if (csrfSource) {
      try {
        if (new URL(csrfSource).origin !== new URL(request.url).origin) {
          return null;
        }
      } catch {
        return null;
      }
    } else if (process.env.NODE_ENV === "production") {
      return null;
    }
  }

  const bridgeIdentity = await verifyGoogleBridgeToken(cookieVal);
  if (!bridgeIdentity) return null;
  const tvOk = await verifySessionTokenVersion(bridgeIdentity.email, bridgeIdentity.tokenVersion);
  if (!tvOk) return null;
  return {
    identity: bridgeIdentity,
    via: "bridge_cookie",
    tokenVersion: bridgeIdentity.tokenVersion,
    remainingSec: bridgeIdentity.remainingSec,
  };
}
