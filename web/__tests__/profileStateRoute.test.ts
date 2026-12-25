import { describe, expect, it } from "vitest";
import {
  deriveCanonicalGoogleProfileId,
  sanitizeProfileStatePayload,
  verifyNeonAuthBearerToken,
} from "@/lib/server/profileStateService";

describe("Next.js /api/profile/state service invariants", () => {
  it("derives canonical lowercase email primary key (preserving dots) and falls back to g_<16hex> without email", () => {
    expect(
      deriveCanonicalGoogleProfileId("0a113401-9333-4ad9-88e8-706baa14243e", "  User.Name@Gmail.COM ")
    ).toBe("user.name@gmail.com");
    expect(deriveCanonicalGoogleProfileId("0a113401-9333-4ad9-88e8-706baa14243e")).toBe(
      "g_0a11340193334ad9"
    );
    expect(deriveCanonicalGoogleProfileId("a0d1229c-2639-4ad9-a736-c7bf3b52cbbc")).toBe(
      "g_a0d1229c26394ad9"
    );
    const shortId = deriveCanonicalGoogleProfileId("abc");
    expect(shortId).toMatch(/^g_[0-9a-f]{16}$/);
  });

  it("defaults syncMode to merge and honors authoritative mode explicitly", () => {
    expect(sanitizeProfileStatePayload({}).syncMode).toBe("merge");
    expect(sanitizeProfileStatePayload({ syncMode: "invalid" }).syncMode).toBe("merge");
    expect(sanitizeProfileStatePayload({ syncMode: "authoritative" }).syncMode).toBe("authoritative");
  });

  it("rejects missing, malformed, and non-Bearer tokens without calling network", async () => {
    expect(await verifyNeonAuthBearerToken(null)).toBeNull();
    expect(await verifyNeonAuthBearerToken("")).toBeNull();
    expect(await verifyNeonAuthBearerToken("Basic abc123")).toBeNull();
    expect(await verifyNeonAuthBearerToken("Bearer ")).toBeNull();
  });

  it("sanitizes ratings, lists, shares, and addons strictly while rejecting invalid inputs", () => {
    const out = sanitizeProfileStatePayload({
      ratings: { "579974": 5, "101": 6, "-5": 3, abc: 4, "202": 1 },
      ratingTs: { "579974": 1735000000, "202": 1735000000000 },
      likes: [579974, 579974, -1, 0, "157336"],
      dislikes: [999, "bad"],
      ignored: [888],
      watched: [579974],
      watchlist: [1163258],
      inProgress: [
        { movie_id: 579974, platform: "Netflix", launched_at: 1735000000 },
        { movie_id: -3, platform: "Bad" },
      ],
      pendingShares: [
        { id: "s1", url: "https://www.instagram.com/reel/abc/", sourceHost: "www.instagram.com", title: "Reel" },
        { id: "s2", url: "http://evil.example.com/reel/xyz/", sourceHost: "evil.example.com" },
        { id: "s3", url: "javascript:alert(1)" },
      ],
      addons: ["Netflix", "netflix", "  Aha  ", ""],
    });

    expect(out.ratings).toEqual({ "579974": 5, "202": 1 });
    // Seconds auto-normalized to ms
    expect(out.ratingTs["579974"]).toBe(1735000000000);
    expect(out.ratingTs["202"]).toBe(1735000000000);
    expect(out.likes).toEqual([579974, 157336]);
    expect(out.dislikes).toEqual([999]);
    expect(out.ignored).toEqual([888]);
    expect(out.watched).toEqual([579974]);
    expect(out.watchlist).toEqual([1163258]);
    expect(out.inProgress).toHaveLength(1);
    expect(out.inProgress[0].launched_at).toBe(1735000000000);
    // Non-HTTPS and javascript: URLs strictly stripped
    expect(out.pendingShares).toHaveLength(1);
    expect(out.pendingShares[0].url).toBe("https://www.instagram.com/reel/abc/");
    // Case-insensitive addon dedupe
    expect(out.addons).toEqual(["Netflix", "Aha"]);
  });
});
