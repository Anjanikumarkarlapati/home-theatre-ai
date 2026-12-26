import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { rankSimilarMovies, SIMILAR_MATCH_OPTIONS } from "@/lib/similarMovies";
import type { Movie } from "@/lib/types";

const catalog: Movie[] = JSON.parse(
  readFileSync(resolve(__dirname, "../public/data/catalog.json"), "utf-8")
);

describe("Task 4.1: 6-Dimension Similar Engine (Fixing The Batman)", () => {
  it("exposes franchise, genre, cast, director, vibe, era, and timeline match modes", () => {
    const keys = SIMILAR_MATCH_OPTIONS.map((o) => o.key);
    expect(keys).toEqual(
      expect.arrayContaining(["all", "genre", "cast", "director", "vibe", "era", "timeline"])
    );
  });

  it("ranks dark crime/Batman peers above animated/family titles for The Batman (414906)", () => {
    const batman = catalog.find((m) => m.id === 414906);
    expect(batman).toBeDefined();
    const topAll = rankSimilarMovies(batman!, catalog, "all", undefined, 8);
    expect(topAll.length).toBeGreaterThan(0);
    const titles = topAll.map((r) => r.movie.title.toLowerCase());
    expect(
      titles.some((t) => t.includes("dark knight") || t.includes("batman begins") || t.includes("joker"))
    ).toBe(true);
    for (const item of topAll.slice(0, 5)) {
      const g = (item.movie.genres || []).map((x) => x.toLowerCase());
      expect(g.includes("animation") && g.includes("family")).toBe(false);
    }

    const timeline = rankSimilarMovies(batman!, catalog, "timeline", undefined, 10);
    expect(timeline.length).toBeGreaterThan(0);
    for (const item of timeline) {
      const gap = Math.abs(Number(item.movie.year) - Number(batman!.year));
      expect(gap).toBeLessThanOrEqual(3);
    }
  });
});
