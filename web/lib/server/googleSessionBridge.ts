/**
 * First-party HttpOnly Google session bridge for Brave Shields / third-party-cookie-blocking browsers.
 *
 * Security invariants:
 * - Signed HS256 JWT keyed strictly by server-only HT_JWT_SECRET (>= 32 chars).
 * - Never trusts unverified cookies or client-supplied email/profile_id.
 * - Requires X-Requested-With: HomeTheatreAI + matching Origin on cookie-authenticated mutations.
 * - Hard-blocks ^guest[-_] IDs from issuing or verifying bridge tokens.
 */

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
export const BRIDGE_TTL_SEC = 180 * 24 * 60 * 60;
export const BRIDGE_SLIDING_RENEW_SEC = 150 * 24 * 60 * 60;
export const EXPECTED_EMAIL_HEADER = "x-expected-profile-email";
export const EXPECTED_LOCAL_USER_HEADER = "x-expected-local-user";

const GUEST_ID_RE = /^guest[-_]/i;
const LOCAL_USERNAME_RE = /^[a-z0-9_.-]{3,32}$/;
const CSRF_HEADER_NAME = "x-requested-with";
const CSRF_HEADER_VALUE = "HomeTheatreAI";

export interface VerifiedLocalIdentity {
  profileId: string;
  username: string;
  displayName: string;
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
  ttlSec: number = BRIDGE_TTL_SEC
): Promise<string | null> {
  const secretKey = getBridgeSecretKey();
  if (!secretKey) return null;
  if (!identity.googleUserId || GUEST_ID_RE.test(identity.googleUserId)) return null;
  const canonicalEmail = normalizeCanonicalGoogleEmail(identity.email);
  if (!canonicalEmail) return null;

  const safeTtl = Math.max(60, Math.min(Math.floor(ttlSec), BRIDGE_TTL_SEC));
  const nowSec = Math.floor(Date.now() / 1000);
  return new SignJWT({
    email: canonicalEmail,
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
): Promise<(VerifiedGoogleIdentity & { remainingSec?: number }) | null> {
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
    const remainingSec =
      typeof payload.exp === "number"
        ? Math.max(0, Math.floor(payload.exp - Date.now() / 1000))
        : undefined;

    return {
      googleUserId: sub,
      email,
      displayName,
      avatarUrl,
      remainingSec,
    };
  } catch {
    return null;
  }
}

export async function issueLocalSessionToken(
  rawUsername: string,
  displayName: string,
  ttlSec: number = BRIDGE_TTL_SEC
): Promise<string | null> {
  const secretKey = getBridgeSecretKey();
  if (!secretKey) return null;
  const username = normalizeLocalUsername(rawUsername);
  if (!username) return null;
  const safeTtl = Math.max(60, Math.min(Math.floor(ttlSec), BRIDGE_TTL_SEC));
  const nowSec = Math.floor(Date.now() / 1000);
  const cleanName = (displayName || username).replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, 40) || username;
  return new SignJWT({
    username,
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
    const remainingSec =
      typeof payload.exp === "number"
        ? Math.max(0, Math.floor(payload.exp - Date.now() / 1000))
        : undefined;
    return { profileId, username, displayName, remainingSec };
  } catch {
    return null;
  }
}

export function attachLocalSessionCookie(res: NextResponse, token: string): void {
  res.cookies.set(LOCAL_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: BRIDGE_TTL_SEC,
  });
}

export function clearLocalSessionCookie(res: NextResponse): void {
  res.cookies.set(LOCAL_SESSION_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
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
  remainingSec?: number;
} | null> {
  const authHeader = request.headers.get("authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const localIdentity = await verifyLocalSessionToken(authHeader.slice(7));
    if (localIdentity) {
      return { identity: localIdentity, via: "local_bearer", remainingSec: localIdentity.remainingSec };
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
  return { identity: localIdentity, via: "local_cookie", remainingSec: localIdentity.remainingSec };
}

export function attachGoogleBridgeCookie(res: NextResponse, token: string): void {
  res.cookies.set(GOOGLE_BRIDGE_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: BRIDGE_TTL_SEC,
  });
}

export function clearGoogleBridgeCookie(res: NextResponse): void {
  res.cookies.set(GOOGLE_BRIDGE_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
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
  remainingSec?: number;
} | null> {
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const neonIdentity = await verifyNeonAuthBearerToken(authHeader);
    if (neonIdentity) return { identity: neonIdentity, via: "neon_jwt" };
    if (authHeader.startsWith("Bearer ")) {
      const bridgeIdentity = await verifyGoogleBridgeToken(authHeader.slice(7));
      if (bridgeIdentity) {
        return {
          identity: bridgeIdentity,
          via: "bridge_bearer",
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
  return {
    identity: bridgeIdentity,
    via: "bridge_cookie",
    remainingSec: bridgeIdentity.remainingSec,
  };
}
