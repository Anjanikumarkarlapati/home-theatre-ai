import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SignJWT, decodeProtectedHeader, decodeJwt } from "jose";

const mockEnsureGoogleProfileRow = vi.fn();

vi.mock("@/lib/server/profileStateService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/profileStateService")>();
  return {
    ...actual,
    ensureGoogleProfileRow: (...args: unknown[]) => mockEnsureGoogleProfileRow(...args),
  };
});

import {
  BRIDGE_AUDIENCE,
  BRIDGE_ISSUER,
  BRIDGE_JWT_TYP,
  issueGoogleBridgeToken,
  verifyGoogleBridgeToken,
} from "@/lib/server/googleSessionBridge";
import { applyCorsHeaders, isAllowedOrigin } from "@/lib/server/cors";
import type { VerifiedGoogleIdentity } from "@/lib/server/profileStateService";

const TEST_SECRET = "supreme-test-ht-jwt-secret-at-least-32-chars!!";
const SECRET_KEY = new TextEncoder().encode(TEST_SECRET);

const SAMPLE_IDENTITY: VerifiedGoogleIdentity = {
  googleUserId: "google-uid-supreme-1",
  email: "supreme.viewer@gmail.com",
  displayName: "Supreme Viewer",
  avatarUrl: "https://lh3.googleusercontent.com/a/supreme",
};

function b64url(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), "utf-8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

describe("Supreme S2 — Bridge JWT, Neon Auth verification, CORS matrix & auth routes", () => {
  const origSecret = process.env.HT_JWT_SECRET;
  const origAllowed = process.env.API_ALLOWED_ORIGINS;
  const origPreview = process.env.API_ALLOWED_PREVIEW_ORIGINS;
  const origVercelUrl = process.env.VERCEL_URL;
  const origNeonUrl = process.env.NEON_AUTH_URL;
  const origJwksUrl = process.env.NEON_AUTH_JWKS_URL;

  beforeEach(async () => {
    vi.restoreAllMocks();
    mockEnsureGoogleProfileRow.mockReset();
    process.env.HT_JWT_SECRET = TEST_SECRET;
    delete process.env.API_ALLOWED_ORIGINS;
    delete process.env.API_ALLOWED_PREVIEW_ORIGINS;
    delete process.env.VERCEL_URL;
    const store = (await import("@/lib/server/distributedStore")) as {
      clearDistributedMemoryStore: () => void;
    };
    store.clearDistributedMemoryStore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (origSecret === undefined) delete process.env.HT_JWT_SECRET;
    else process.env.HT_JWT_SECRET = origSecret;
    if (origAllowed === undefined) delete process.env.API_ALLOWED_ORIGINS;
    else process.env.API_ALLOWED_ORIGINS = origAllowed;
    if (origPreview === undefined) delete process.env.API_ALLOWED_PREVIEW_ORIGINS;
    else process.env.API_ALLOWED_PREVIEW_ORIGINS = origPreview;
    if (origVercelUrl === undefined) delete process.env.VERCEL_URL;
    else process.env.VERCEL_URL = origVercelUrl;
    if (origNeonUrl === undefined) delete process.env.NEON_AUTH_URL;
    else process.env.NEON_AUTH_URL = origNeonUrl;
    if (origJwksUrl === undefined) delete process.env.NEON_AUTH_JWKS_URL;
    else process.env.NEON_AUTH_JWKS_URL = origJwksUrl;
  });

  it("issues HS256 bridge JWT with typ=ht-bridge+jwt and required claims jti/nbf/iss/aud/sub/exp", async () => {
    const token = await issueGoogleBridgeToken(SAMPLE_IDENTITY, 600);
    expect(token).toBeTruthy();

    const header = decodeProtectedHeader(token!);
    expect(header.alg).toBe("HS256");
    expect(header.typ).toBe(BRIDGE_JWT_TYP);

    const payload = decodeJwt(token!);
    expect(payload.sub).toBe(SAMPLE_IDENTITY.googleUserId);
    expect(payload.iss).toBe(BRIDGE_ISSUER);
    expect(payload.aud).toBe(BRIDGE_AUDIENCE);
    expect(typeof payload.jti).toBe("string");
    expect((payload.jti as string).length).toBeGreaterThanOrEqual(16);
    expect(typeof payload.nbf).toBe("number");
    expect(typeof payload.exp).toBe("number");
    expect(payload.typ).toBeUndefined();

    const verified = await verifyGoogleBridgeToken(token);
    expect(verified?.googleUserId).toBe(SAMPLE_IDENTITY.googleUserId);
    expect(verified?.email).toBe(SAMPLE_IDENTITY.email);
  });

  it("rejects tampered signature, wrong iss/aud/typ, missing jti/nbf, alg:none, guest_ sub, >4096 chars, and missing secret", async () => {
    const valid = (await issueGoogleBridgeToken(SAMPLE_IDENTITY, 600))!;
    const [h, p, s] = valid.split(".");
    // Flip the first character (bits 0..5, always significant; final base64url char holds 2 ignored padding bits for 32-byte HS256).
    const tamperedSig = `${h}.${p}.${s!.startsWith("A") ? "B" : "A"}${s!.slice(1)}`;
    expect(await verifyGoogleBridgeToken(tamperedSig)).toBeNull();

    const nowSec = Math.floor(Date.now() / 1000);
    const wrongIss = await new SignJWT({ email: SAMPLE_IDENTITY.email })
      .setProtectedHeader({ alg: "HS256", typ: BRIDGE_JWT_TYP })
      .setSubject(SAMPLE_IDENTITY.googleUserId)
      .setIssuer("wrong-issuer")
      .setAudience(BRIDGE_AUDIENCE)
      .setJti(globalThis.crypto.randomUUID())
      .setNotBefore(nowSec)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 600)
      .sign(SECRET_KEY);
    expect(await verifyGoogleBridgeToken(wrongIss)).toBeNull();

    const wrongAud = await new SignJWT({ email: SAMPLE_IDENTITY.email })
      .setProtectedHeader({ alg: "HS256", typ: BRIDGE_JWT_TYP })
      .setSubject(SAMPLE_IDENTITY.googleUserId)
      .setIssuer(BRIDGE_ISSUER)
      .setAudience("wrong-audience")
      .setJti(globalThis.crypto.randomUUID())
      .setNotBefore(nowSec)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 600)
      .sign(SECRET_KEY);
    expect(await verifyGoogleBridgeToken(wrongAud)).toBeNull();

    const wrongTyp = await new SignJWT({ email: SAMPLE_IDENTITY.email })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject(SAMPLE_IDENTITY.googleUserId)
      .setIssuer(BRIDGE_ISSUER)
      .setAudience(BRIDGE_AUDIENCE)
      .setJti(globalThis.crypto.randomUUID())
      .setNotBefore(nowSec)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 600)
      .sign(SECRET_KEY);
    expect(await verifyGoogleBridgeToken(wrongTyp)).toBeNull();

    const missingJtiAndNbf = await new SignJWT({ email: SAMPLE_IDENTITY.email })
      .setProtectedHeader({ alg: "HS256", typ: BRIDGE_JWT_TYP })
      .setSubject(SAMPLE_IDENTITY.googleUserId)
      .setIssuer(BRIDGE_ISSUER)
      .setAudience(BRIDGE_AUDIENCE)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 600)
      .sign(SECRET_KEY);
    expect(await verifyGoogleBridgeToken(missingJtiAndNbf)).toBeNull();

    const algNone = `${b64url({ alg: "none", typ: BRIDGE_JWT_TYP })}.${b64url({
      sub: SAMPLE_IDENTITY.googleUserId,
      email: SAMPLE_IDENTITY.email,
      iss: BRIDGE_ISSUER,
      aud: BRIDGE_AUDIENCE,
      jti: globalThis.crypto.randomUUID(),
      nbf: nowSec,
      exp: nowSec + 600,
    })}.`;
    expect(await verifyGoogleBridgeToken(algNone)).toBeNull();

    // guest_ sub blocked on both issue and verify
    expect(
      await issueGoogleBridgeToken({ ...SAMPLE_IDENTITY, googleUserId: "guest_abc123" }, 600)
    ).toBeNull();
    const guestSigned = await new SignJWT({ email: SAMPLE_IDENTITY.email })
      .setProtectedHeader({ alg: "HS256", typ: BRIDGE_JWT_TYP })
      .setSubject("guest_abc123")
      .setIssuer(BRIDGE_ISSUER)
      .setAudience(BRIDGE_AUDIENCE)
      .setJti(globalThis.crypto.randomUUID())
      .setNotBefore(nowSec)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 600)
      .sign(SECRET_KEY);
    expect(await verifyGoogleBridgeToken(guestSigned)).toBeNull();

    // > 4096 char token rejected
    expect(await verifyGoogleBridgeToken(`a.${"b".repeat(4096)}.c`)).toBeNull();

    // Missing secret fails closed
    delete process.env.HT_JWT_SECRET;
    expect(await issueGoogleBridgeToken(SAMPLE_IDENTITY, 600)).toBeNull();
    expect(await verifyGoogleBridgeToken(valid)).toBeNull();
  });

  it("rejects Neon Auth JWTs with email_verified: false or wrong issuer", async () => {
    const { verifyNeonAuthBearerToken } = await vi.importActual<
      typeof import("@/lib/server/profileStateService")
    >("@/lib/server/profileStateService");
    const jose = await import("jose");
    const { publicKey, privateKey } = await jose.generateKeyPair("ES256");
    const pubJwk = await jose.exportJWK(publicKey);
    pubJwk.kid = "test-kid-1";
    pubJwk.alg = "ES256";
    pubJwk.use = "sig";

    process.env.NEON_AUTH_URL = "https://auth.example.neon.tech/neondb/auth";
    process.env.NEON_AUTH_JWKS_URL = "https://auth.example.neon.tech/neondb/auth/.well-known/jwks.json";

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ keys: [pubJwk] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
    );

    const nowSec = Math.floor(Date.now() / 1000);
    const unverifiedEmailJwt = await new SignJWT({
      email: "unverified@gmail.com",
      email_verified: false,
      name: "Unverified",
    })
      .setProtectedHeader({ alg: "ES256", kid: "test-kid-1" })
      .setSubject("neon-uid-1")
      .setIssuer("https://auth.example.neon.tech/neondb/auth")
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 600)
      .sign(privateKey);
    expect(await verifyNeonAuthBearerToken(`Bearer ${unverifiedEmailJwt}`)).toBeNull();

    const wrongIssuerJwt = await new SignJWT({
      email: "verified@gmail.com",
      email_verified: true,
    })
      .setProtectedHeader({ alg: "ES256", kid: "test-kid-1" })
      .setSubject("neon-uid-1")
      .setIssuer("https://evil.example.com")
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 600)
      .sign(privateKey);
    expect(await verifyNeonAuthBearerToken(`Bearer ${wrongIssuerJwt}`)).toBeNull();

    const validJwt = await new SignJWT({
      email: "verified@gmail.com",
      email_verified: true,
      name: "Verified Viewer",
    })
      .setProtectedHeader({ alg: "ES256", kid: "test-kid-1" })
      .setSubject("neon-uid-1")
      .setIssuer("https://auth.example.neon.tech/neondb/auth")
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 600)
      .sign(privateKey);
    const verified = await verifyNeonAuthBearerToken(`Bearer ${validJwt}`);
    expect(verified?.email).toBe("verified@gmail.com");
    expect(verified?.googleUserId).toBe("neon-uid-1");
  });

  it("enforces full CORS matrix, Vary: Origin, nosniff, no-store, and opt-in credentials", () => {
    const endpoint = "https://home-theatre-ai.vercel.app/api/nlp/nlu/";

    // Origin: null
    expect(
      isAllowedOrigin(new Request(endpoint, { headers: { Origin: "null" } }))
    ).toBe(false);
    // Substring spoof
    expect(
      isAllowedOrigin(
        new Request(endpoint, {
          headers: { Origin: "https://home-theatre-ai.vercel.app.evil.com" },
        })
      )
    ).toBe(false);
    // Preview lookalike
    expect(
      isAllowedOrigin(
        new Request(endpoint, {
          headers: { Origin: "https://home-theatre-attacker.vercel.app" },
        })
      )
    ).toBe(false);
    // Exact allowlist
    const allowedReq = new Request(endpoint, {
      headers: { Origin: "https://anjanikumarkarlapati.github.io" },
    });
    expect(isAllowedOrigin(allowedReq)).toBe(true);

    const res = applyCorsHeaders(allowedReq, new Response("ok"));
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://anjanikumarkarlapati.github.io"
    );
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBeNull();
    expect(res.headers.get("Vary")).toContain("Origin");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toBe("no-store");

    const credRes = applyCorsHeaders(allowedReq, new Response("ok"), { credentials: true });
    expect(credRes.headers.get("Access-Control-Allow-Credentials")).toBe("true");
  });

  it("returns uniform 403 for missing code vs wrong secret on GET /api/auth/tv-pair/ and security headers", async () => {
    const tvPairRoutePath = "@/app/api/auth/tv-pair/route";
    const { POST, GET } = await import(tvPairRoutePath);
    const tvOrigin = "https://anjanikumarkarlapati.github.io";
    const apiBase = "https://home-theatre-ai.vercel.app/api/auth/tv-pair/";

    const startRes = await POST(
      new NextRequest(apiBase, { method: "POST", headers: { Origin: tvOrigin } })
    );
    const { code } = (await startRes.json()) as { code: string };

    const missingCodeRes = await GET(
      new NextRequest(`${apiBase}?code=ZZZZZZ`, {
        method: "GET",
        headers: { Origin: tvOrigin, "X-TV-Poll-Secret": "x".repeat(32) },
      })
    );
    const wrongSecretRes = await GET(
      new NextRequest(`${apiBase}?code=${code}`, {
        method: "GET",
        headers: { Origin: tvOrigin, "X-TV-Poll-Secret": "x".repeat(32) },
      })
    );

    expect(missingCodeRes.status).toBe(403);
    expect(wrongSecretRes.status).toBe(403);
    expect(await missingCodeRes.json()).toEqual(await wrongSecretRes.json());
    expect(missingCodeRes.headers.get("X-Frame-Options")).toBe("DENY");
    expect(missingCodeRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(missingCodeRes.headers.get("Pragma")).toBe("no-cache");
  });

  it("fails closed with 500 on POST /api/auth/google-session/ when HT_JWT_SECRET is missing", async () => {
    const validBridge = (await issueGoogleBridgeToken(SAMPLE_IDENTITY, 600))!;
    expect(validBridge).toBeTruthy();

    // First verify resolveRequestGoogleIdentity works when secret exists, then simulate missing secret via mock
    const bridgeMod = await import("@/lib/server/googleSessionBridge");
    vi.spyOn(bridgeMod, "resolveRequestGoogleIdentity").mockResolvedValueOnce({
      identity: SAMPLE_IDENTITY,
      via: "neon_jwt",
    });
    vi.spyOn(bridgeMod, "issueGoogleBridgeToken").mockResolvedValueOnce(null);
    mockEnsureGoogleProfileRow.mockResolvedValueOnce(SAMPLE_IDENTITY.email);

    const googleSessionRoutePath = "@/app/api/auth/google-session/route";
    const { POST } = await import(googleSessionRoutePath);
    const res = await POST(
      new NextRequest("https://home-theatre-ai.vercel.app/api/auth/google-session/", {
        method: "POST",
        headers: {
          Origin: "https://home-theatre-ai.vercel.app",
          Authorization: "Bearer fake-neon-jwt",
        },
      })
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { authenticated?: boolean };
    expect(body.authenticated).toBe(false);
  });

  it("rejects invalid/negative Content-Length with 400 on POST /api/auth/tv-pair/approve/", async () => {
    const approveRoutePath = "@/app/api/auth/tv-pair/approve/route";
    const { POST } = await import(approveRoutePath);
    const res = await POST(
      new NextRequest("https://home-theatre-ai.vercel.app/api/auth/tv-pair/approve/", {
        method: "POST",
        headers: {
          Origin: "https://home-theatre-ai.vercel.app",
          "Content-Type": "application/json",
          "Content-Length": "-5",
        },
        body: JSON.stringify({ code: "ABCDEF" }),
      })
    );
    expect(res.status).toBe(400);
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Pragma")).toBe("no-cache");
  });
});
