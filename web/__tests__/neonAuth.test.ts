import { afterEach, describe, expect, it } from "vitest";
import {
  buildGoogleProfileId,
  findOrCreateGoogleProfile,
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

  it("maps Google users to deterministic local profiles without clobbering existing ones", () => {
    const primary = createDefaultPrimaryProfile();
    const first = findOrCreateGoogleProfile([primary], {
      id: "Usr_123!ABC",
      email: "anjani@example.com",
      name: "Anjani Kumar",
    });

    expect(first.isNew).toBe(true);
    expect(first.profile.id).toBe("google-usr_123-abc");
    expect(first.profile.name).toBe("Anjani Kumar");
    expect(first.profile.passwordHash).toBeNull();
    expect(first.profile.isPrimary).toBe(false);

    const second = findOrCreateGoogleProfile([primary, first.profile], {
      id: "Usr_123!ABC",
      email: "anjani@example.com",
      name: "Updated Name",
    });
    expect(second.isNew).toBe(false);
    expect(second.profile).toBe(first.profile);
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

  it("transfers a selected guest profile's data once and never keeps its password hash", () => {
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

    expect(result.transferred).toBe(true);
    expect(result.profile.id).toBe("google-user-123");
    expect(result.profile.name).toBe("Anjani");
    expect(result.profile.passwordHash).toBeNull();
    expect(result.profile.data.ratings["123"]).toBe(5);
    expect(result.profile.data.likes).toContain(123);
    expect(result.profiles.some((profile) => profile.id === guest.id)).toBe(false);
    expect(result.profiles.filter((profile) => profile.id === result.profile.id)).toHaveLength(1);
  });

  it("keeps local profiles unchanged when the user declines transfer", () => {
    const guest = createDefaultPrimaryProfile();
    const result = linkGuestProfileToGoogle([guest], {
      id: "user-456",
      email: "viewer@example.com",
      name: "Viewer",
    }, null);

    expect(result.transferred).toBe(false);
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
    expect(result.profiles.some((profile) => profile.id === guest.id)).toBe(false);
  });
});
