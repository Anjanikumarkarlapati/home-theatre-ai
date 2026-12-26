import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildGoogleProfileId,
  clearMemoryGoogleBridgeToken,
  findOrCreateGoogleProfile,
  getNeonAuthToken,
  getNeonAuthUrl,
  isNeonAuthConfigured,
  linkGuestProfileToGoogle,
  resolveGoogleCallbackUrl,
  setMemoryGoogleBridgeToken,
} from "@/lib/neonAuth";
import { createDefaultPrimaryProfile } from "@/lib/profileStore";

const ORIGINAL_AUTH_URL = process.env.NEXT_PUBLIC_NEON_AUTH_URL;
const ORIGINAL_BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH;

afterEach(() => {
  if (ORIGINAL_AUTH_URL === undefined) {
    delete process.env.NEXT_PUBLIC_NEON_AUTH_URL;
  } else {
    process.env.NEXT_PUBLIC_NEON_AUTH_URL = ORIGINAL_AUTH_URL;
  }
  if (ORIGINAL_BASE_PATH === undefined) {
    delete process.env.NEXT_PUBLIC_BASE_PATH;
  } else {
    process.env.NEXT_PUBLIC_BASE_PATH = ORIGINAL_BASE_PATH;
  }
});

describe("neonAuth helpers", () => {
  it("stays disabled when NEXT_PUBLIC_NEON_AUTH_URL is unset or insecure", () => {
    delete process.env.NEXT_PUBLIC_NEON_AUTH_URL;
    expect(isNeonAuthConfigured()).toBe(false);
    expect(getNeonAuthUrl()).toBe("");

    process.env.NEXT_PUBLIC_NEON_AUTH_URL = "http://insecure.example.com/neondb/auth";
    expect(isNeonAuthConfigured()).toBe(false);

    process.env.NEXT_PUBLIC_NEON_AUTH_URL = "https://user:pass@ep-test.neon.tech/neondb/auth";
    expect(isNeonAuthConfigured()).toBe(false);
  });

  it("accepts valid https and loopback URLs and trims trailing slashes", () => {
    process.env.NEXT_PUBLIC_NEON_AUTH_URL =
      "https://ep-bold-feather-bi4qsp75.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth///";
    expect(isNeonAuthConfigured()).toBe(true);
    expect(getNeonAuthUrl()).toBe(
      "https://ep-bold-feather-bi4qsp75.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth"
    );

    process.env.NEXT_PUBLIC_NEON_AUTH_URL = "http://127.0.0.1:4000/auth";
    expect(isNeonAuthConfigured()).toBe(true);
  });

  it("maps Google users to canonical lowercase email primary key without clobbering existing ones", () => {
    const primary = createDefaultPrimaryProfile();
    const first = findOrCreateGoogleProfile([primary], {
      id: "Usr_123!ABC",
      email: "  Anjani.Kumar@Example.COM ",
      name: "Anjani Kumar",
    });

    expect(first.isNew).toBe(true);
    expect(first.profile.id).toBe("anjani.kumar@example.com");
    expect(first.profile.email).toBe("anjani.kumar@example.com");
    expect(first.profile.name).toBe("Anjani Kumar");
    expect(first.profile.passwordHash).toBeNull();
    expect(first.profile.isPrimary).toBe(false);

    const second = findOrCreateGoogleProfile([primary, first.profile], {
      id: "Usr_123!ABC",
      email: "anjani.kumar@example.com",
      name: "Updated Name",
    });
    expect(second.isNew).toBe(false);
    expect(second.profile.id).toBe("anjani.kumar@example.com");
    expect(second.profile.name).toBe("Anjani Kumar");
  });

  it("migrates legacy google-<sub_slug> profile to canonical email primary key while preserving data", () => {
    const legacy = {
      ...createDefaultPrimaryProfile(),
      id: "google-user-999",
      isPrimary: false,
      accountType: "google" as const,
      email: "legacy.user@gmail.com",
      data: {
        ...createDefaultPrimaryProfile().data,
        ratings: { "253533": 5 },
      },
    };
    const result = linkGuestProfileToGoogle([legacy], {
      id: "user-999",
      email: "Legacy.User@Gmail.com",
      name: "Legacy User",
    }, null);

    expect(result.profile.id).toBe("legacy.user@gmail.com");
    expect(result.profile.email).toBe("legacy.user@gmail.com");
    expect(result.profile.data.ratings["253533"]).toBe(5);
    expect(result.profiles).toHaveLength(1);
    expect(result.isNew).toBe(true);
  });

  it("falls back to email prefix when Google name is empty and honors explicit callback URL", () => {
    expect(buildGoogleProfileId("!!!")).toBe("google-user");
    const created = findOrCreateGoogleProfile([], {
      id: "id-9",
      email: "viewer@example.com",
      name: "   ",
    });
    expect(created.profile.name).toBe("viewer");
    expect(resolveGoogleCallbackUrl("https://home-theatre-ai.vercel.app/")).toBe(
      "https://home-theatre-ai.vercel.app/"
    );
  });

  it("copies selected guest data while keeping the source profile as a recovery copy", () => {
    const guest = {
      ...createDefaultPrimaryProfile(),
      name: "Anjani",
      passwordHash: "local-secret-hash",
      data: {
        ...createDefaultPrimaryProfile().data,
        ratings: { "123": 5 },
        ratingTs: { "123": 1700000000000 },
        likes: [123],
      },
    };
    const result = linkGuestProfileToGoogle([guest], {
      id: "user-123",
      email: "anjani@example.com",
      name: "Anjani Kumar",
    }, guest.id);

    expect(result.copied).toBe(true);
    expect(result.profile.id).toBe("anjani@example.com");
    expect(result.profile.name).toBe("Anjani Kumar");
    expect(result.profile.accountType).toBe("google");
    expect(result.profile.email).toBe("anjani@example.com");
    expect(result.profile.passwordHash).toBeNull();
    expect(result.profile.data.ratings["123"]).toBe(5);
    expect(result.profile.data.likes).toContain(123);
    expect(result.profiles.find((profile) => profile.id === guest.id)).toEqual(guest);
    expect(result.profiles.filter((profile) => profile.id === result.profile.id)).toHaveLength(1);
  });

  it("keeps local profiles unchanged when the user declines copying", () => {
    const guest = createDefaultPrimaryProfile();
    const result = linkGuestProfileToGoogle([guest], {
      id: "user-456",
      email: "viewer@example.com",
      name: "Viewer",
    }, null);

    expect(result.copied).toBe(false);
    expect(result.profiles).toEqual([guest, result.profile]);
  });

  it("merges into an existing Google profile without duplicating the target", () => {
    const guest = {
      ...createDefaultPrimaryProfile(),
      id: "guest-existing",
      name: "Anjani",
      data: {
        ...createDefaultPrimaryProfile().data,
        ratings: { "456": 4 },
        ratingTs: { "456": 1700000000000 },
        likes: [456],
      },
    };
    const existing = findOrCreateGoogleProfile([], {
      id: "user-789",
      email: "anjani@example.com",
      name: "Google Name",
    }).profile;
    const result = linkGuestProfileToGoogle([guest, existing], {
      id: "user-789",
      email: "anjani@example.com",
      name: "Updated Name",
    }, guest.id);

    expect(result.profile.name).toBe("Google Name");
    expect(result.profile.data.ratings["456"]).toBe(4);
    expect(result.profiles.filter((profile) => profile.id === existing.id)).toHaveLength(1);
    expect(result.profiles.find((profile) => profile.id === guest.id)).toEqual(guest);
  });

  it("extracts unexpired JWT from getSession().data.session.token even when client.token() fails", async () => {
    clearMemoryGoogleBridgeToken();
    process.env.NEXT_PUBLIC_NEON_AUTH_URL =
      "https://ep-test-brave-sync.neonauth.aws.neon.tech/neondb/auth";

    const exp = Math.floor(Date.now() / 1000) + 900;
    const payloadB64 = Buffer.from(JSON.stringify({ sub: "user-brave", exp }))
      .toString("base64url");
    const fakeJwt = `eyJhbGciOiJFZERTQSJ9.${payloadB64}.signature`;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/get-session")) {
        return new Response(
          JSON.stringify({
            user: { id: "user-brave", email: "anjani@example.com", name: "Anjani Kumar" },
            session: { id: "sess-1", token: "opaque-token" },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "set-auth-jwt": fakeJwt,
            },
          }
        );
      }
      if (url.includes("/token")) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ authenticated: false, user: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    try {
      const token = await getNeonAuthToken();
      expect(token).toBe(fakeJwt);
    } finally {
      globalThis.fetch = originalFetch;
      clearMemoryGoogleBridgeToken();
      vi.restoreAllMocks();
    }
  });

  it("re-exchanges an expired memoryBridgeToken when getSession() returns a fresh JWT and awaits bridge exchange on client.token() fallback", async () => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_NEON_AUTH_URL =
      "https://ep-test-bridge-refresh.neonauth.aws.neon.tech/neondb/auth";

    const makeJwt = (expOffsetSec: number, sub: string) => {
      const exp = Math.floor(Date.now() / 1000) + expOffsetSec;
      const payloadB64 = Buffer.from(JSON.stringify({ sub, exp })).toString("base64url");
      return `eyJhbGciOiJFZERTQSJ9.${payloadB64}.sig`;
    };

    const expiringBridgeJwt = makeJwt(5, "old-bridge");
    const freshSessionJwt = makeJwt(900, "fresh-user");
    const renewedBridgeJwt = makeJwt(1200, "new-bridge");
    const tokenFallbackJwt = makeJwt(900, "token-fallback-user");
    const renewedViaFallback = makeJwt(1200, "new-bridge-2");

    const getSessionMock = vi.fn().mockResolvedValue({
      data: {
        user: { id: "fresh-user", email: "anjani@example.com", name: "Anjani" },
        session: { id: "sess-2", token: freshSessionJwt },
      },
      error: null,
    });
    const tokenMock = vi.fn().mockResolvedValue({
      data: { token: tokenFallbackJwt },
      error: null,
    });

    const origWindow = globalThis.window;
    const originalFetch = globalThis.fetch;
    let freshNeonAuth: typeof import("@/lib/neonAuth") | null = null;
    try {
      vi.doMock("@neon/auth", () => ({
        createAuthClient: () => ({
          getSession: getSessionMock,
          token: tokenMock,
          signIn: { social: vi.fn() },
          signOut: vi.fn(),
        }),
      }));

      freshNeonAuth = await import("@/lib/neonAuth");
      freshNeonAuth.clearMemoryGoogleBridgeToken();
      expect(freshNeonAuth.setMemoryGoogleBridgeToken(expiringBridgeJwt)).toBe(true);

      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: {
          location: {
            hostname: "localhost",
            origin: "http://localhost:3000",
            href: "http://localhost:3000/",
          },
        },
      });

      const bridgeCalls: Array<{ method: string; auth: string | null }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/auth/google-session/")) {
          const headers = new Headers(init?.headers);
          bridgeCalls.push({ method: String(init?.method || "GET"), auth: headers.get("Authorization") });
          return new Response(
            JSON.stringify({
              authenticated: true,
              user: { id: "fresh-user", email: "anjani@example.com", name: "Anjani" },
              bridge_token: renewedBridgeJwt,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      }) as unknown as typeof fetch;

      const token = await freshNeonAuth.getNeonAuthToken();
      expect(token).toBe(freshSessionJwt);
      expect(bridgeCalls).toEqual([{ method: "POST", auth: `Bearer ${freshSessionJwt}` }]);
      // Renewed bridge token is now cached in memory for subsequent calls
      const cached = await freshNeonAuth.getNeonAuthToken();
      expect(cached).toBe(renewedBridgeJwt);

      // Now expire memoryBridgeToken again and force fallback to client.token()
      const expiringAgain = makeJwt(5, "old-bridge-2");
      expect(freshNeonAuth.setMemoryGoogleBridgeToken(expiringAgain)).toBe(true);
      bridgeCalls.length = 0;

      getSessionMock.mockResolvedValue({
        data: {
          user: { id: "token-fallback-user", email: "anjani@example.com", name: "Anjani" },
          session: { id: "sess-3", token: "opaque-token" },
        },
        error: null,
      });

      let bridgeFinishedBeforeReturn = false;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/auth/google-session/")) {
          const headers = new Headers(init?.headers);
          bridgeCalls.push({ method: String(init?.method || "GET"), auth: headers.get("Authorization") });
          await new Promise((r) => setTimeout(r, 15));
          bridgeFinishedBeforeReturn = true;
          return new Response(
            JSON.stringify({
              authenticated: true,
              user: { id: "token-fallback-user", email: "anjani@example.com", name: "Anjani" },
              bridge_token: renewedViaFallback,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      }) as unknown as typeof fetch;

      const fallbackResult = await freshNeonAuth.getNeonAuthToken();
      expect(fallbackResult).toBe(tokenFallbackJwt);
      expect(bridgeFinishedBeforeReturn).toBe(true);
      expect(bridgeCalls).toEqual([{ method: "POST", auth: `Bearer ${tokenFallbackJwt}` }]);

      // In-flight bridge exchange must NEVER resurrect memoryBridgeToken after signOutNeonAuth()
      freshNeonAuth.clearMemoryGoogleBridgeToken();
      let markSlowStarted!: () => void;
      const slowStarted = new Promise<void>((resolve) => {
        markSlowStarted = resolve;
      });
      let releaseSlowExchange!: () => void;
      let slowOnce = true;
      const lateJwt = makeJwt(1800, "late-user");
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = String(init?.method || "GET");
        if (url.includes("/api/auth/google-session/") && method === "DELETE") {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.includes("/api/auth/google-session/") && method === "POST") {
          if (slowOnce) {
            slowOnce = false;
            markSlowStarted();
            await new Promise<void>((resolve) => {
              releaseSlowExchange = resolve;
            });
          }
          return new Response(
            JSON.stringify({
              authenticated: true,
              user: { id: "late-user", email: "anjani@example.com", name: "Anjani" },
              bridge_token: lateJwt,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      }) as unknown as typeof fetch;

      const racingCall = freshNeonAuth.getNeonAuthToken();
      await slowStarted;
      await freshNeonAuth.signOutNeonAuth();
      releaseSlowExchange();
      await racingCall;

      // Clear session/token mocks so getNeonAuthToken() only returns memoryBridgeToken if resurrected
      getSessionMock.mockResolvedValue({ data: null, error: null });
      tokenMock.mockResolvedValue({ data: null, error: null });
      expect(await freshNeonAuth.getNeonAuthToken()).toBeNull();
    } finally {
      freshNeonAuth?.clearMemoryGoogleBridgeToken();
      globalThis.fetch = originalFetch;
      if (origWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, "window", {
          configurable: true,
          writable: true,
          value: origWindow,
        });
      }
      vi.doUnmock("@neon/auth");
      vi.restoreAllMocks();
    }
  });

  it("does not repeat POST /api/auth/google-session/ for the same JWT when same-origin omits bridge_token", async () => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_NEON_AUTH_URL =
      "https://ep-test-same-origin-dedupe.neonauth.aws.neon.tech/neondb/auth";

    const makeJwt = (expOffsetSec: number, sub: string) => {
      const exp = Math.floor(Date.now() / 1000) + expOffsetSec;
      const payloadB64 = Buffer.from(JSON.stringify({ sub, exp })).toString("base64url");
      return `eyJhbGciOiJFZERTQSJ9.${payloadB64}.sig`;
    };
    const jwt1 = makeJwt(900, "same-origin-1");
    const jwt2 = makeJwt(900, "same-origin-2");
    const getSessionMock = vi.fn().mockResolvedValue({
      data: {
        user: { id: "same-origin-1", email: "user@example.com", name: "User" },
        session: { id: "sess-so-1", token: jwt1 },
      },
      error: null,
    });

    const origWindow = globalThis.window;
    const originalFetch = globalThis.fetch;
    let freshNeonAuth: typeof import("@/lib/neonAuth") | null = null;
    try {
      vi.doMock("@neon/auth", () => ({
        createAuthClient: () => ({
          getSession: getSessionMock,
          token: vi.fn().mockResolvedValue({ data: null, error: null }),
          signIn: { social: vi.fn() },
          signOut: vi.fn(),
        }),
      }));
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: {
          location: {
            hostname: "home-theatre-ai.vercel.app",
            origin: "https://home-theatre-ai.vercel.app",
            href: "https://home-theatre-ai.vercel.app/",
          },
        },
      });
      let postCount = 0;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/api/auth/google-session/") && init?.method === "POST") {
          postCount += 1;
          return new Response(
            JSON.stringify({
              authenticated: true,
              user: { id: "same-origin-1", email: "user@example.com", name: "User" },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as unknown as typeof fetch;

      freshNeonAuth = await import("@/lib/neonAuth");
      freshNeonAuth.clearMemoryGoogleBridgeToken();

      expect(await freshNeonAuth.getNeonAuthToken()).toBe(jwt1);
      expect(await freshNeonAuth.getNeonAuthToken()).toBe(jwt1);
      expect(postCount).toBe(1);

      // Rotating to a new session JWT triggers one fresh bridge exchange
      getSessionMock.mockResolvedValue({
        data: {
          user: { id: "same-origin-1", email: "user@example.com", name: "User" },
          session: { id: "sess-so-2", token: jwt2 },
        },
        error: null,
      });
      expect(await freshNeonAuth.getNeonAuthToken()).toBe(jwt2);
      expect(postCount).toBe(2);

      // Sign-out clears dedupe state
      await freshNeonAuth.signOutNeonAuth();
      expect(await freshNeonAuth.getNeonAuthToken()).toBe(jwt2);
      expect(postCount).toBe(3);
    } finally {
      freshNeonAuth?.clearMemoryGoogleBridgeToken();
      globalThis.fetch = originalFetch;
      if (origWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, "window", {
          configurable: true,
          writable: true,
          value: origWindow,
        });
      }
      vi.doUnmock("@neon/auth");
      vi.restoreAllMocks();
    }
  });
});
