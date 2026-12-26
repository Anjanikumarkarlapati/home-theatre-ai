import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildGoogleProfileId,
  clearMemoryGoogleBridgeToken,
  findOrCreateGoogleProfile,
  getNeonAuthClient,
  getNeonAuthToken,
  getNeonAuthUrl,
  isNeonAuthConfigured,
  linkGuestProfileToGoogle,
  resolveGoogleCallbackUrl,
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
});
