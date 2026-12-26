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
export const BRIDGE_ISSUER = "home-theatre-ai:google-bridge";
export const BRIDGE_AUDIENCE = "home-theatre-ai:profile-state";
export const BRIDGE_TTL_SEC = 7 * 24 * 60 * 60;

const GUEST_ID_RE = /^guest[-_]/i;
const CSRF_HEADER_NAME = "x-requested-with";
const CSRF_HEADER_VALUE = "HomeTheatreAI";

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
    typ: GOOGLE_BRIDGE_COOKIE,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(identity.googleUserId)
    .setIssuer(BRIDGE_ISSUER)
    .setAudience(BRIDGE_AUDIENCE)
    .setIssuedAt(nowSec)
    .setExpirationTime(nowSec + safeTtl)
    .sign(secretKey);
}

export async function verifyGoogleBridgeToken(
  rawToken?: string | null
): Promise<VerifiedGoogleIdentity | null> {
  const secretKey = getBridgeSecretKey();
  if (!secretKey) return null;
  const token = String(rawToken || "").trim();
  if (!token || token.length > 4096) return null;

  try {
    const { payload } = await jwtVerify(token, secretKey, {
      algorithms: ["HS256"],
      issuer: BRIDGE_ISSUER,
      audience: BRIDGE_AUDIENCE,
    });
    if (payload.typ !== GOOGLE_BRIDGE_COOKIE) return null;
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

    return {
      googleUserId: sub,
      email,
      displayName,
      avatarUrl,
    };
  } catch {
    return null;
  }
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
} | null> {
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const neonIdentity = await verifyNeonAuthBearerToken(authHeader);
    if (neonIdentity) return { identity: neonIdentity, via: "neon_jwt" };
    if (authHeader.startsWith("Bearer ")) {
      const bridgeIdentity = await verifyGoogleBridgeToken(authHeader.slice(7));
      if (bridgeIdentity) return { identity: bridgeIdentity, via: "bridge_bearer" };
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
    if (originHeader) {
      try {
        if (new URL(originHeader).origin !== new URL(request.url).origin) {
          return null;
        }
      } catch {
        return null;
      }
    }
  }

  const bridgeIdentity = await verifyGoogleBridgeToken(cookieVal);
  if (!bridgeIdentity) return null;
  return { identity: bridgeIdentity, via: "bridge_cookie" };
}
