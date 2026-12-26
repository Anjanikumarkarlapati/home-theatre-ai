import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveMovieFranchise } from "@/lib/franchiseGraph";
import type { Movie } from "@/lib/types";

const catalog: Movie[] = JSON.parse(
  readFileSync(resolve(__dirname, "../public/data/catalog.json"), "utf-8")
);

describe("Task 4.2: Automatic Same Franchise Feature (Movies Only)", () => {
  it("detects DC/Batman and Dune franchises automatically", () => {
    const batman = catalog.find((m) => m.id === 414906)!;
    const dc = resolveMovieFranchise(batman, catalog);
    expect(dc).not.toBeNull();
    expect(dc!.movies.length).toBeGreaterThanOrEqual(2);
    expect(dc!.movies.some((m) => m.id === 155)).toBe(true); // The Dark Knight

    const dune = catalog.find((m) => m.id === 438631)!;
    const duneFr = resolveMovieFranchise(dune, catalog);
    expect(duneFr).not.toBeNull();
    expect(duneFr!.movies.some((m) => m.id === 693134)).toBe(true); // Dune: Part Two
  });

  it("never shows Same Franchise for TV series", () => {
    const fakeSeries: Movie = {
      ...catalog.find((m) => m.id === 414906)!,
      id: 999999,
      media_type: "tv",
    };
    expect(resolveMovieFranchise(fakeSeries, catalog)).toBeNull();
  });

  it("returns null for standalone movies with no franchise peers", () => {
    const standalone: Movie = {
      id: 888888,
      title: "Completely Unique Standalone Tale",
      year: "2024",
      is_released: true,
      score: "7.5",
      bayesian_quality: 0.75,
      lang_code: "en",
      media_type: "movie",
      genres: ["Drama"],
      moods: ["emotional"],
      categories: [],
      platforms: ["Netflix"],
      actions: [],
      social: {},
      classifier: {},
    };
    expect(resolveMovieFranchise(standalone, [standalone, ...catalog.slice(0, 20)])).toBeNull();
  });
});
