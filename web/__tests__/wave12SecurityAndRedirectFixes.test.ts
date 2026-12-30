import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import {
  clearEphemeralRateLimitBlocks,
  getClientIp,
} from "@/lib/server/rateLimit";
import { getNimBaseURL, NIM_DEFAULT_BASE_URL } from "@/lib/server/nimServer";
import {
  clearTokenVersionCache,
  issueGoogleBridgeToken,
  issueLocalSessionToken,
  LOCAL_SESSION_COOKIE,
  readBoundedJsonBody,
  verifyGoogleBridgeToken,
  verifyLocalSessionToken,
} from "@/lib/server/googleSessionBridge";
import { withLlmAuthAndLimits } from "@/lib/server/llmRouteGuard";
import { isUrlForOttPlatform } from "@/lib/ottPlatforms";
import { clearDistributedMemoryStore } from "@/lib/server/distributedStore";

const TEST_SECRET = "wave12-regression-secret-key-32-bytes-minimum!!";

describe("Wave 1.2 Security, API Metadata & Redirect-Loop Hardening", () => {
  const prevVercel = process.env.VERCEL;
  const prevTrustProxy = process.env.HT_TRUST_PROXY;
  const prevNimUrl = process.env.NVIDIA_NIM_BASE_URL;
  const prevSecret = process.env.HT_JWT_SECRET;
  const prevDb = process.env.DATABASE_URL;

  beforeEach(() => {
    clearDistributedMemoryStore();
    clearEphemeralRateLimitBlocks();
    clearTokenVersionCache();
    process.env.HT_JWT_SECRET = TEST_SECRET;
    delete process.env.DATABASE_URL;
  });

  afterEach(() => {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevTrustProxy === undefined) delete process.env.HT_TRUST_PROXY;
    else process.env.HT_TRUST_PROXY = prevTrustProxy;
    if (prevNimUrl === undefined) delete process.env.NVIDIA_NIM_BASE_URL;
    else process.env.NVIDIA_NIM_BASE_URL = prevNimUrl;
    if (prevSecret === undefined) delete process.env.HT_JWT_SECRET;
    else process.env.HT_JWT_SECRET = prevSecret;
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
  });

  it("ignores spoofed X-Vercel-Forwarded-For off Vercel and uses rightmost XFF hop only when HT_TRUST_PROXY=true", () => {
    delete process.env.VERCEL;
    delete process.env.HT_TRUST_PROXY;
    const h = new Headers({
      "x-vercel-forwarded-for": "1.1.1.1",
      "x-forwarded-for": "2.2.2.2, 198.51.100.77",
      "x-real-ip": "203.0.113.5",
    });
    expect(getClientIp(h)).toBe("local");

    process.env.HT_TRUST_PROXY = "true";
    expect(getClientIp(h)).toBe("198.51.100.77");

    process.env.VERCEL = "1";
    expect(getClientIp(h)).toBe("1.1.1.1");
  });

  it("blocks private/loopback/userinfo NVIDIA_NIM_BASE_URL overrides (SEC-A8)", () => {
    for (const bad of [
      "http://integrate.api.nvidia.com/v1",
      "https://user:pass@integrate.api.nvidia.com/v1",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/v1",
      "https://127.0.0.1/v1",
      "https://[::ffff:127.0.0.1]/v1",
      "https://redis.internal/v1",
      "https://integrate.api.nvidia.com/v1?foo=bar",
    ]) {
      process.env.NVIDIA_NIM_BASE_URL = bad;
      expect(getNimBaseURL()).toBe(NIM_DEFAULT_BASE_URL);
    }
    process.env.NVIDIA_NIM_BASE_URL = "https://custom-nim.example.com/v1/";
    expect(getNimBaseURL()).toBe("https://custom-nim.example.com/v1");
  });

  it("embeds token_version (tv) in Google & local JWTs and enforces pre-parse byte limits in readBoundedJsonBody", async () => {
    const gTok = await issueGoogleBridgeToken(
      { googleUserId: "uid-1", email: "user@gmail.com", displayName: "User", avatarUrl: null },
      3600,
      4
    );
    const gVerified = await verifyGoogleBridgeToken(gTok);
    expect(gVerified?.tokenVersion).toBe(4);

    const lTok = await issueLocalSessionToken("demo_user", "Demo", 3600, 3);
    const lVerified = await verifyLocalSessionToken(lTok);
    expect(lVerified?.tokenVersion).toBe(3);

    const negLenReq = new Request("https://home-theatre-ai.vercel.app/api/profile/state/", {
      method: "PUT",
      headers: { "content-length": "-5" },
      body: "{}",
    });
    expect(await readBoundedJsonBody(negLenReq, 1024)).toMatchObject({ ok: false, status: 400 });

    const bigReq = new Request("https://home-theatre-ai.vercel.app/api/profile/state/", {
      method: "PUT",
      body: JSON.stringify({ pad: "x".repeat(200) }),
    });
    expect(await readBoundedJsonBody(bigReq, 64)).toMatchObject({ ok: false, status: 413 });
  });

  it("authenticates @username local sessions in llmRouteGuard so they do not burn guest daily budget", async () => {
    const lTok = await issueLocalSessionToken("local_tester", "Tester", 3600, 1);
    const req = new NextRequest("https://home-theatre-ai.vercel.app/api/nlp/nlu/", {
      method: "POST",
      headers: {
        Origin: "https://home-theatre-ai.vercel.app",
        Cookie: `${LOCAL_SESSION_COOKIE}=${lTok}`,
        "X-Requested-With": "HomeTheatreAI",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: "telugu thrillers" }),
    });
    const guard = await withLlmAuthAndLimits(req, {
      routeKey: "nlp_nlu_test",
      maxBodyBytes: 4096,
      rpmLimit: 10,
    });
    expect(guard.ok).toBe(true);
    if (guard.ok) {
      expect(guard.authenticated).toBe(true);
      expect(guard.rateLimit.limit).toBe(10);
      expect(guard.rateLimit.remaining).toBe(9);
    }
  });

  it("requires X-Requested-With CSRF header on POST /api/auth/local-account/ for login/register too", async () => {
    const route = await import("@/app/api/auth/local-account/route");
    const req = new NextRequest("https://home-theatre-ai.vercel.app/api/auth/local-account/", {
      method: "POST",
      headers: {
        Origin: "https://home-theatre-ai.vercel.app",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "login", username: "demo_user", password: "password123" }),
    });
    const res = await route.POST(req);
    expect(res.status).toBe(403);
    expect(res.headers.get("x-api-version")).toBe("2026-12");
    expect(res.headers.get("x-request-id")).toBeTruthy();
  });

  it("rejects arbitrary non-OTT hosts even when platform key is 'other' (SEC-A14)", () => {
    expect(isUrlForOttPlatform("https://evil.example.com/watch", "other")).toBe(false);
    expect(isUrlForOttPlatform("https://www.netflix.com/title/81476453", "other")).toBe(true);
    expect(isUrlForOttPlatform("https://tv.apple.com/in/movie/demo", "appletv")).toBe(true);
  });

  it("emits X-Request-Id and X-API-Version on /api/healthz/", async () => {
    const route = await import("@/app/api/healthz/route");
    const req = new NextRequest("https://home-theatre-ai.vercel.app/api/healthz/", {
      headers: { "X-Request-Id": "req-healthz-123" },
    });
    const res = route.GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBe("req-healthz-123");
    expect(res.headers.get("x-api-version")).toBe("2026-12");
  });
});
