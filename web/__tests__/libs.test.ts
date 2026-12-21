import { describe, expect, it } from "vitest";
import { PRIMARY_DEFAULT_HASH, hashPassword, verifyPassword } from "../lib/passwordHash";
import {
  createEmptyProfileData,
  createProfile,
  importProfileJson,
  parseRatingsCsv,
  toggleProfileListId,
  updateProfileRating,
} from "../lib/profileStore";
import {
  buildTasteModel,
  computeMuseDiscoveries,
  rankTasteHome,
  ratingRecencyWeight,
  tasteDailyKey,
} from "../lib/tasteEngine";
import { handleSmartBack, newPairCode, normalizeTvKey } from "../lib/tvBridge";
import type { Movie } from "../lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2024",
    is_released: true,
    score: "7.8 / 10",
    bayesian_quality: 0.72,
    lang_code: "te",
    genres: ["Thriller"],
    moods: ["thriller"],
    categories: ["thriller"],
    platforms: ["Netflix"],
    actions: [{ platform: "Netflix", launch_url: "https://www.netflix.com/title/1" }],
    social: {},
    classifier: {},
    ...overrides,
  };
}

describe("passwordHash", () => {
  it("hashes and verifies arbitrary passwords with salted PBKDF2-SHA256", async () => {
    const h1 = await hashPassword("my-secret-pass");
    const h2 = await hashPassword("my-secret-pass");
    expect(h1.startsWith("pbkdf2_sha256$100000$")).toBe(true);
    expect(h1).not.toBe(h2); // random salt per hash
    expect(await verifyPassword("my-secret-pass", h1)).toBe(true);
    expect(await verifyPassword("wrong-pass", h1)).toBe(false);
    expect(await verifyPassword("anything", "not-a-hash")).toBe(false);
  });

  it("rejects empty or overlong passwords", async () => {
    await expect(hashPassword("")).rejects.toThrow();
    await expect(hashPassword("a".repeat(129))).rejects.toThrow();
  });

  it("primary default hash is well-formed PBKDF2-SHA256", () => {
    const parts = PRIMARY_DEFAULT_HASH.split("$");
    expect(parts.length).toBe(4);
    expect(parts[0]).toBe("pbkdf2_sha256");
    expect(Number(parts[1])).toBe(100000);
  });
});

describe("tasteEngine", () => {
  const catalog: Movie[] = [
    makeMovie({ id: 1, title: "Anchor Telugu Thriller", lang_code: "te", genres: ["Thriller"], moods: ["thriller", "dark"], bayesian_quality: 0.85, director: "Dir A" }),
    makeMovie({ id: 2, title: "Disliked Film", lang_code: "te", genres: ["Thriller"], moods: ["thriller"], bayesian_quality: 0.9 }),
    makeMovie({ id: 3, title: "Hindi Mystery Bridge", lang_code: "hi", genres: ["Mystery", "Drama"], moods: ["dark"], bayesian_quality: 0.88 }),
    makeMovie({ id: 4, title: "English Sci-Fi Gem", lang_code: "en", genres: ["Sci-Fi"], moods: ["mind_bending"], bayesian_quality: 0.86 }),
    makeMovie({ id: 5, title: "Telugu Family Comedy", lang_code: "te", genres: ["Comedy", "Family"], moods: ["family", "comedy"], bayesian_quality: 0.79 }),
    makeMovie({ id: 6, title: "Old 1995 Classic", year: "1995", lang_code: "te", genres: ["Drama"], moods: ["drama"], bayesian_quality: 0.95 }),
    makeMovie({ id: 7, title: "Unreleased Future", year: "2027", is_released: false, lang_code: "en", genres: ["Action"], moods: ["action"], bayesian_quality: 0.99 }),
  ];

  it("computes IST daily key rollover correctly", () => {
    // 18:29 UTC is 23:59 IST same day; 18:31 UTC is 00:01 IST next day
    expect(tasteDailyKey(new Date("2026-12-21T18:29:00Z"))).toBe("2026-12-21");
    expect(tasteDailyKey(new Date("2026-12-21T18:31:00Z"))).toBe("2026-12-22");
  });

  it("decays recency weight monotonically with age", () => {
    const now = Date.now();
    const todayW = ratingRecencyWeight(now, now);
    const oldW = ratingRecencyWeight(now - 90 * 86400 * 1000, now);
    expect(todayW).toBeGreaterThan(oldW);
    expect(oldW).toBeGreaterThanOrEqual(0.35);
  });

  it("excludes disliked, rated, pre-2000, and unreleased items from Taste Home & Muse", () => {
    const data = createEmptyProfileData();
    data.ratings = { "1": 5, "2": 1 };
    data.ratingTs = { "1": Date.now(), "2": Date.now() };
    data.dislikes = [2];
    const byId = new Map(catalog.map((m) => [m.id, m]));
    const model = buildTasteModel(byId, data);

    const tastePicks = rankTasteHome(catalog, model, "2026-12-21", 10);
    const tasteIds = tastePicks.map((m) => m.id);
    expect(tasteIds).not.toContain(1);
    expect(tasteIds).not.toContain(2);
    expect(tasteIds).not.toContain(6);
    expect(tasteIds).not.toContain(7);

    const muse = computeMuseDiscoveries(catalog, model, new Set(tasteIds.slice(0, 1)), 6);
    const museIds = muse.map((p) => p.movie.id);
    expect(museIds).not.toContain(1);
    expect(museIds).not.toContain(2);
    expect(museIds).not.toContain(6);
    expect(museIds).not.toContain(7);
    expect(muse.length).toBeGreaterThan(0);
    expect(muse[0].museReason.length).toBeGreaterThan(10);
  });
});

describe("tvBridge", () => {
  it("normalizes Android TV confirm/back/digit keys", () => {
    expect(normalizeTvKey("Unknown", 23)).toEqual({ type: "confirm" });
    expect(normalizeTvKey("Unknown", 66)).toEqual({ type: "confirm" });
    expect(normalizeTvKey("Unknown", 160)).toEqual({ type: "confirm" });
    expect(normalizeTvKey("Escape")).toEqual({ type: "back" });
    expect(normalizeTvKey("3")).toEqual({ type: "shortcut", digit: 3 });
  });

  it("handles 3-tier Smart Back priority", () => {
    let modal = true;
    let filter = true;
    let scrolled = true;
    const h = {
      hasOpenModal: () => modal,
      closeModal: () => {
        modal = false;
      },
      hasActiveFilter: () => filter,
      resetFilters: () => {
        filter = false;
      },
      isScrolledDown: () => scrolled,
      scrollToTop: () => {
        scrolled = false;
      },
    };
    expect(handleSmartBack(h)).toBe("modal");
    expect(handleSmartBack(h)).toBe("filters");
    expect(handleSmartBack(h)).toBe("top");
    expect(handleSmartBack(h)).toBe("noop");
  });

  it("generates CSPRNG 4-digit pairing codes", () => {
    for (let i = 0; i < 25; i++) {
      const code = newPairCode();
      expect(/^\d{4}$/.test(code)).toBe(true);
      expect(Number(code)).toBeGreaterThanOrEqual(1000);
      expect(Number(code)).toBeLessThanOrEqual(9999);
    }
  });
});

describe("parseRatingsCsv", () => {
  it("parses IMDb/Letterboxd ratings safely", () => {
    const csv = `Title,Year,Your Rating\n"RRR",2022,10\n"Kalki 2898 AD",2024,4`;
    const rows = parseRatingsCsv(csv);
    expect(rows).toEqual([
      { title: "RRR", year: "2022", stars: 5 },
      { title: "Kalki 2898 AD", year: "2024", stars: 4 },
    ]);
  });
});

describe("profileStore invariants", () => {
  it("keeps likes and dislikes mutually exclusive across rating & toggle updates", () => {
    let p = createProfile("Tester", null);
    p = updateProfileRating(p, 101, 5);
    expect(p.data.likes).toContain(101);
    expect(p.data.dislikes).not.toContain(101);

    p = updateProfileRating(p, 101, 3);
    expect(p.data.likes).not.toContain(101);
    expect(p.data.dislikes).not.toContain(101);

    p = toggleProfileListId(p, "likes", 202);
    expect(p.data.likes).toContain(202);
    p = toggleProfileListId(p, "dislikes", 202);
    expect(p.data.dislikes).toContain(202);
    expect(p.data.likes).not.toContain(202);
  });

  it("sanitizes invalid ratings and keys in importProfileJson", () => {
    const imported = importProfileJson(
      JSON.stringify({
        data: {
          ratings: { "10": 5, "11": 99, bad: 4, "12": -1, "13": 2.4 },
          ratingTs: { "10": 1700000000000, bad: 123, "11": -5 },
          likes: [1, -2, "3", 1, "abc"],
        },
      })
    );
    expect(imported?.ratings).toEqual({ "10": 5, "13": 2 });
    expect(imported?.ratingTs).toEqual({ "10": 1700000000000 });
    expect(imported?.likes).toEqual([1, 3]);
  });
});
