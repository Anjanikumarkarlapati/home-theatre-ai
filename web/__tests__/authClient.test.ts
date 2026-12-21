import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authFetch,
  clearAuthState,
  getAccessToken,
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
});
