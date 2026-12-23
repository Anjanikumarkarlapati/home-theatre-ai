import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthError,
  authFetch,
  clearAuthState,
  getAccessToken,
  getAuthApiBase,
  isApiBaseConfigured,
  loginProfile,
  logoutSession,
  normalizeSafeServiceUrl,
  setAccessToken,
} from "../lib/authClient";

describe("authClient", () => {
  const originalFetch = globalThis.fetch;
  const originalEnvBase = process.env.NEXT_PUBLIC_API_BASE_URL;

  beforeEach(() => {
    clearAuthState();
    process.env.NEXT_PUBLIC_API_BASE_URL = "https://api.example.test";
  });

  afterEach(() => {
    clearAuthState();
    globalThis.fetch = originalFetch;
    if (originalEnvBase === undefined) {
      delete process.env.NEXT_PUBLIC_API_BASE_URL;
    } else {
      process.env.NEXT_PUBLIC_API_BASE_URL = originalEnvBase;
    }
  });

  it("stores access tokens strictly in memory and never touches Web Storage", () => {
    const setItem = vi.fn();
    const prevLocal = (globalThis as unknown as { localStorage?: unknown }).localStorage;
    const prevSession = (globalThis as unknown as { sessionStorage?: unknown }).sessionStorage;
    (globalThis as unknown as { localStorage: unknown }).localStorage = { setItem };
    (globalThis as unknown as { sessionStorage: unknown }).sessionStorage = { setItem };

    try {
      setAccessToken("eyJhbGciOiJIUzI1NiJ9.payload.sig");
      expect(getAccessToken()).toBe("eyJhbGciOiJIUzI1NiJ9.payload.sig");
      expect(setItem).not.toHaveBeenCalled();
    } finally {
      (globalThis as unknown as { localStorage?: unknown }).localStorage = prevLocal;
      (globalThis as unknown as { sessionStorage?: unknown }).sessionStorage = prevSession;
    }
  });

  it("deduplicates 3 concurrent 401 refreshes via a single-flight mutex and sends CSRF + credentials", async () => {
    setAccessToken("expired-token");
    let refreshCalls = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      // Verify credentials and CSRF header, and absence of X-HT-Transport bypass
      expect(init?.credentials).toBe("include");
      expect(headers.get("X-Requested-With")).toBe("HomeTheatreAI");
      expect(headers.has("X-HT-Transport")).toBe(false);

      if (url.endsWith("/api/v1/auth/refresh")) {
        refreshCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(
          JSON.stringify({
            access_token: "fresh-jwt-token",
            token_type: "bearer",
            expires_in: 900,
            profile_id: "primary",
            scopes: ["profile:read", "profile:write"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (headers.get("Authorization") === "Bearer fresh-jwt-token") {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ detail: "expired" }), { status: 401 });
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const [r1, r2, r3] = await Promise.all([
      authFetch("https://api.example.test/api/v1/profiles/primary"),
      authFetch("https://api.example.test/api/v1/profiles/primary"),
      authFetch("https://api.example.test/api/v1/profiles/primary"),
    ]);

    expect(refreshCalls).toBe(1);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(200);
    expect(getAccessToken()).toBe("fresh-jwt-token");
  });

  it("refuses to send Bearer tokens or credentials to a cross-origin URL", async () => {
    setAccessToken("secret-access-jwt");
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(authFetch("https://evil.example.test/steal")).rejects.toBeInstanceOf(AuthError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws typed AuthError with numeric status and clears token cleanly on offline logout", async () => {
    setAccessToken("active-token");
    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ detail: "rate limited" }), { status: 429 });
    }) as unknown as typeof fetch;

    await expect(loginProfile("primary", "wrong")).rejects.toMatchObject({
      name: "AuthError",
      status: 429,
    });

    globalThis.fetch = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;

    await expect(logoutSession()).resolves.toBeUndefined();
    expect(getAccessToken()).toBeNull();
  });

  it("validates service base URLs (allows https and loopback http, rejects remote http and credentials)", () => {
    expect(normalizeSafeServiceUrl("https://api.example.test/")).toBe("https://api.example.test");
    expect(normalizeSafeServiceUrl("http://127.0.0.1:8000/")).toBe("http://127.0.0.1:8000");
    expect(normalizeSafeServiceUrl("http://remote.example.test")).toBe("");
    expect(normalizeSafeServiceUrl("https://user:pass@api.example.test")).toBe("");
    expect(normalizeSafeServiceUrl("javascript:alert(1)")).toBe("");
  });

  it("stays in local-catalog fallback when NEXT_PUBLIC_API_BASE_URL is unset or loopback on HTTPS", async () => {
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
    expect(getAuthApiBase()).toBe("");
    expect(isApiBaseConfigured()).toBe(false);
    await expect(refreshCheckUnconfigured()).resolves.toBeUndefined();

    const prevWindow = (globalThis as unknown as { window?: unknown }).window;
    (globalThis as unknown as { window: unknown }).window = {
      location: { protocol: "https:", hostname: "home-theatre-ai.vercel.app" },
    };
    try {
      process.env.NEXT_PUBLIC_API_BASE_URL = "http://127.0.0.1:8000";
      expect(getAuthApiBase()).toBe("");
      expect(isApiBaseConfigured()).toBe(false);

      process.env.NEXT_PUBLIC_API_BASE_URL = "https://api.example.test";
      expect(getAuthApiBase()).toBe("https://api.example.test");
      expect(isApiBaseConfigured()).toBe(true);
    } finally {
      (globalThis as unknown as { window?: unknown }).window = prevWindow;
    }
  });
});

async function refreshCheckUnconfigured() {
  const fetchMock = vi.fn();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  await logoutSession();
  await expect(loginProfile("primary", "pw")).rejects.toBeInstanceOf(AuthError);
  expect(fetchMock).not.toHaveBeenCalled();
}
