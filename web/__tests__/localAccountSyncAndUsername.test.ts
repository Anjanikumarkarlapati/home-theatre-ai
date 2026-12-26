import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  createEmptyProfileData,
  importGuestIntoAccountWithReceipt,
  updateProfileDisplayName,
} from "@/lib/profileStore";
import {
  LOCAL_SESSION_COOKIE,
  EXPECTED_LOCAL_USER_HEADER,
  checkExpectedLocalUserGuard,
  issueLocalSessionToken,
  normalizeLocalUsername,
  verifyLocalSessionToken,
} from "@/lib/server/googleSessionBridge";
import type { Profile } from "@/lib/types";

const TEST_SECRET = "test-secret-key-for-cineq-local-accounts-32b!!";

describe("Task 1.2: Cross-Browser @username Local Accounts, Username Edit & Guest->Google Receipt", () => {
  const prevSecret = process.env.HT_JWT_SECRET;

  beforeEach(() => {
    process.env.HT_JWT_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    process.env.HT_JWT_SECRET = prevSecret;
    vi.restoreAllMocks();
  });

  it("normalizes @username strictly and blocks guest prefixes", () => {
    expect(normalizeLocalUsername("@Anjani_01")).toBe("anjani_01");
    expect(normalizeLocalUsername("ab")).toBe("");
    expect(normalizeLocalUsername("guest_123")).toBe("");
    expect(normalizeLocalUsername("guest-abc")).toBe("");
    expect(normalizeLocalUsername("user@gmail.com")).toBe("");
    expect(normalizeLocalUsername("valid.user-9")).toBe("valid.user-9");
  });

  it("issues and verifies 180-day ht_local_session tokens and rejects mismatched expected user", async () => {
    const token = await issueLocalSessionToken("anjani_01", "Anjani");
    expect(token).toBeTruthy();
    const verified = await verifyLocalSessionToken(token);
    expect(verified?.username).toBe("anjani_01");
    expect(verified?.profileId).toBe("local_anjani_01");

    const mismatchReq = new NextRequest("https://home-theatre-ai.vercel.app/api/profile/state/", {
      headers: {
        Cookie: `${LOCAL_SESSION_COOKIE}=${token}`,
        [EXPECTED_LOCAL_USER_HEADER]: "other_user",
      },
    });
    expect(checkExpectedLocalUserGuard(mismatchReq, "anjani_01").ok).toBe(false);
  });

  it("updates display name cleanly and produces exact Guest->Google transfer receipt counts", () => {
    const guest: Profile = {
      id: "guest_abc",
      name: "Guest",
      isPrimary: false,
      accountType: "guest",
      passwordHash: null,
      createdAt: 1,
      data: {
        ...createEmptyProfileData(),
        ratings: { "155": 5, "272": 4 },
        ratingTs: { "155": 100, "272": 200 },
        watchlist: [414906, 438631],
        watched: [155],
        likes: [155],
      },
    };
    const google: Profile = {
      id: "anjani@gmail.com",
      name: "Anjani K",
      isPrimary: false,
      accountType: "google",
      passwordHash: null,
      email: "anjani@gmail.com",
      createdAt: 2,
      data: {
        ...createEmptyProfileData(),
        watchlist: [438631],
      },
    };

    const renamed = updateProfileDisplayName(google, "  Cinema\nBuff  ");
    expect(renamed.name).toBe("Cinema Buff");

    const res = importGuestIntoAccountWithReceipt([guest, renamed], guest.id, renamed.id);
    expect(res.importedRatings).toBe(2);
    expect(res.importedWatchlist).toBe(1);
    expect(res.importedWatched).toBe(1);
    expect(res.totalImported).toBe(4);
    const updatedGoogle = res.profiles.find((p) => p.id === "anjani@gmail.com")!;
    expect(updatedGoogle.name).toBe("Cinema Buff");
    expect(updatedGoogle.data.ratings["155"]).toBe(5);
    expect(updatedGoogle.data.watchlist).toContain(414906);
  });
});
