import { describe, expect, it } from "vitest";
import { createDefaultPrimaryProfile, updateProfileRating } from "@/lib/profileStore";
import { resolvePreservedHeroIndex } from "@/components/HeroSpotlight";

describe("Phase C Task C1 — Rating clear & hero index preservation", () => {
  it("adds 5-star rating to ratings/likes and clears ratings, ratingTs, and likes when set to 0", () => {
    const base = createDefaultPrimaryProfile();
    const withDislike = {
      ...base,
      data: {
        ...base.data,
        dislikes: [500527],
      },
    };

    const rated = updateProfileRating(withDislike, 500527, 5, 1_700_000_000_000);
    expect(rated.data.ratings["500527"]).toBe(5);
    expect(rated.data.ratingTs["500527"]).toBe(1_700_000_000_000);
    expect(rated.data.likes).toContain(500527);
    expect(rated.data.dislikes).not.toContain(500527);

    const cleared = updateProfileRating(rated, 500527, 0, 1_700_000_005_000);
    expect(cleared.data.ratings["500527"]).toBeUndefined();
    expect("500527" in cleared.data.ratings).toBe(false);
    expect(cleared.data.ratingTs["500527"]).toBeUndefined();
    expect("500527" in cleared.data.ratingTs).toBe(false);
    expect(cleared.data.likes).not.toContain(500527);
    expect(cleared.data.dislikes).not.toContain(500527);

    const lastEvent = cleared.data.events[cleared.data.events.length - 1];
    expect(lastEvent).toMatchObject({
      item_id: 500527,
      type: "rate",
      value: 0,
    });
  });

  it("removes movie from dislikes when a 1-star rating is cleared to 0", () => {
    const base = createDefaultPrimaryProfile();
    const rated = updateProfileRating(base, 123, 1, 1_700_000_001_000);
    expect(rated.data.ratings["123"]).toBe(1);
    expect(rated.data.dislikes).toContain(123);

    const cleared = updateProfileRating(rated, 123, 0, 1_700_000_002_000);
    expect("123" in cleared.data.ratings).toBe(false);
    expect("123" in cleared.data.ratingTs).toBe(false);
    expect(cleared.data.dislikes).not.toContain(123);
    expect(cleared.data.likes).not.toContain(123);

    const lastEvent = cleared.data.events[cleared.data.events.length - 1];
    expect(lastEvent).toMatchObject({
      item_id: 123,
      type: "rate",
      value: 0,
    });
  });

  it("preserves hero movie index across pool re-sorts and clamps safely when removed", () => {
    expect(resolvePreservedHeroIndex([10, 20, 30], 20, 0)).toBe(1);
    expect(resolvePreservedHeroIndex([20, 10, 30], 20, 1)).toBe(0);
    expect(resolvePreservedHeroIndex([40, 50], 20, 3)).toBe(1);
    expect(resolvePreservedHeroIndex([], 20, 2)).toBe(0);
  });
});
