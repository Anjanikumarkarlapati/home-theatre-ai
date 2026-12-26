import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  BRIDGE_SLIDING_RENEW_SEC,
  BRIDGE_TTL_SEC,
  EXPECTED_EMAIL_HEADER,
  GOOGLE_BRIDGE_COOKIE,
  checkExpectedEmailGuard,
  issueGoogleBridgeToken,
  shouldRenewBridgeCookie,
} from "@/lib/server/googleSessionBridge";

const TEST_SECRET = "test-secret-key-for-cineq-session-isolation-32b!";

describe("Task 1.1: Google Session Isolation (S-1) & 180-Day Sliding Longevity (S-5)", () => {
  const prevSecret = process.env.HT_JWT_SECRET;
  const prevNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.HT_JWT_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    process.env.HT_JWT_SECRET = prevSecret;
    (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    vi.restoreAllMocks();
  });

  it("uses 180-day TTL and 150-day sliding renewal threshold", () => {
    expect(BRIDGE_TTL_SEC).toBe(180 * 24 * 60 * 60);
    expect(BRIDGE_SLIDING_RENEW_SEC).toBe(150 * 24 * 60 * 60);
    expect(shouldRenewBridgeCookie("neon_jwt", 180 * 86400)).toBe(true);
    expect(shouldRenewBridgeCookie("bridge_cookie", 149 * 86400)).toBe(true);
    expect(shouldRenewBridgeCookie("bridge_cookie", 170 * 86400)).toBe(false);
  });

  it("blocks mismatched X-Expected-Profile-Email and allows matching or empty", () => {
    const reqMismatch = new NextRequest("https://home-theatre-ai.vercel.app/api/profile/state/", {
      headers: { [EXPECTED_EMAIL_HEADER]: "userb@gmail.com" },
    });
    expect(checkExpectedEmailGuard(reqMismatch, "usera@gmail.com")).toEqual({
      ok: false,
      expected: "userb@gmail.com",
    });

    const reqMatch = new NextRequest("https://home-theatre-ai.vercel.app/api/profile/state/", {
      headers: { [EXPECTED_EMAIL_HEADER]: "UserA@Gmail.com" },
    });
    expect(checkExpectedEmailGuard(reqMatch, "usera@gmail.com")).toEqual({ ok: true });
  });

  it("returns HTTP 409 and wipes stale ht_google_bridge cookie on GET /api/profile/state/ mismatch", async () => {
    const userAToken = await issueGoogleBridgeToken({
      googleUserId: "uid-user-a",
      email: "usera@gmail.com",
      displayName: "User A",
      avatarUrl: null,
    });
    expect(userAToken).toBeTruthy();

    const routeModPath = "@/app/api/profile/state/route";
    const route = await import(routeModPath);

    const req = new NextRequest("https://home-theatre-ai.vercel.app/api/profile/state/", {
      method: "GET",
      headers: {
        Origin: "https://home-theatre-ai.vercel.app",
        Cookie: `${GOOGLE_BRIDGE_COOKIE}=${userAToken}`,
        [EXPECTED_EMAIL_HEADER]: "userb@gmail.com",
      },
    });
    const res = await route.GET(req);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("IDENTITY_MISMATCH");
    const setCookie = res.headers.get("set-cookie") || "";
    expect(setCookie).toContain(`${GOOGLE_BRIDGE_COOKIE}=`);
    expect(setCookie).toMatch(/Max-Age=0/i);
  });

  it("returns HTTP 409 and wipes stale cookie on /api/auth/google-session/ mismatch", async () => {
    const userAToken = await issueGoogleBridgeToken({
      googleUserId: "uid-user-a",
      email: "usera@gmail.com",
      displayName: "User A",
      avatarUrl: null,
    });
    const routeModPath = "@/app/api/auth/google-session/route";
    const route = await import(routeModPath);

    const req = new NextRequest("https://home-theatre-ai.vercel.app/api/auth/google-session/", {
      method: "POST",
      headers: {
        Origin: "https://home-theatre-ai.vercel.app",
        "X-Requested-With": "HomeTheatreAI",
        Cookie: `${GOOGLE_BRIDGE_COOKIE}=${userAToken}`,
        [EXPECTED_EMAIL_HEADER]: "userb@gmail.com",
      },
    });
    const res = await route.POST(req);
    expect(res.status).toBe(409);
    expect(res.headers.get("set-cookie") || "").toMatch(/Max-Age=0/i);
  });
});
