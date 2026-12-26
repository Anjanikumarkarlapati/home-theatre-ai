import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HOME_RAIL_ORDER_CONFIG } from "@/lib/categoryRails";
import {
  buildComebackRail,
  COMEBACK_ANCHOR_IDS,
  isComebackMovie,
  matchesComebackLanguage,
  PURSUIT_OF_HAPPYNESS_FALLBACK,
} from "@/lib/comebackCatalog";
import { buildTasteModel } from "@/lib/tasteEngine";
import type { Movie, ProfileData } from "@/lib/types";

const catalogPath = path.resolve(__dirname, "../public/data/catalog.json");
const liveCatalog: Movie[] = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
const liveMoviesById = new Map<number, Movie>(liveCatalog.map((m) => [m.id, m]));

function emptyProfile(overrides: Partial<ProfileData> = {}): ProfileData {
  return {
    ratings: {},
    ratingTs: {},
    likes: [],
    dislikes: [],
    ignored: [],
    watched: [],
    watchlist: [],
    customItems: [],
    addons: [],
    events: [],
    ...overrides,
  };
}

describe("COMEBACK Home rail", () => {
  it("includes both 'comeback' and 'indian_festivals' in HOME_RAIL_ORDER_CONFIG", () => {
    const slots = HOME_RAIL_ORDER_CONFIG.map((e) => e.slot);
    expect(slots).toContain("comeback");
    expect(slots).toContain("indian_festivals");
  });

  it("includes 12th Fail (2023) in Hindi and all-languages views from the live catalog", () => {
    const model = buildTasteModel(liveMoviesById, emptyProfile());
    const hiRail = buildComebackRail(liveCatalog, "hi", model, { dailyKey: "2026-12-26" });
    const allRail = buildComebackRail(liveCatalog, "all", model, { dailyKey: "2026-12-26" });

    expect(hiRail.title).toBe("COMEBACK");
    expect(hiRail.movies.some((m) => m.id === COMEBACK_ANCHOR_IDS.hi && m.title === "12th Fail")).toBe(true);
    expect(hiRail.movies[0]?.title).toBe("12th Fail");

    expect(allRail.movies.some((m) => m.id === COMEBACK_ANCHOR_IDS.hi && m.title === "12th Fail")).toBe(true);
  });

  it("includes The Pursuit of Happyness (2006) in English and all-languages views via typed fallback", () => {
    const model = buildTasteModel(liveMoviesById, emptyProfile());
    const enRail = buildComebackRail(liveCatalog, "en", model, { dailyKey: "2026-12-26" });
    const allRail = buildComebackRail(liveCatalog, "all", model, { dailyKey: "2026-12-26" });

    expect(enRail.movies.some((m) => m.id === COMEBACK_ANCHOR_IDS.en && m.title === "The Pursuit of Happyness")).toBe(true);
    expect(enRail.movies[0]?.title).toBe("The Pursuit of Happyness");
    expect(enRail.movies[0]?.year).toBe("2006");
    expect(enRail.movies[0]?.is_released).toBe(true);

    expect(allRail.movies.some((m) => m.id === COMEBACK_ANCHOR_IDS.en && m.title === "The Pursuit of Happyness")).toBe(true);
  });

  it("filters strictly by preferred/active languages using word-boundary tokens", () => {
    const falsePositiveMovie: Movie = {
      ...PURSUIT_OF_HAPPYNESS_FALLBACK,
      id: 9999999,
      title: "Better Things",
      lang_code: "better",
      original_language: "better",
      language: "This is better",
    };

    expect(matchesComebackLanguage(falsePositiveMovie, "te")).toBe(false);
    expect(matchesComebackLanguage(falsePositiveMovie, "hi")).toBe(false);
    expect(matchesComebackLanguage(PURSUIT_OF_HAPPYNESS_FALLBACK, "en")).toBe(true);
    expect(matchesComebackLanguage(PURSUIT_OF_HAPPYNESS_FALLBACK, "hi")).toBe(false);

    const model = buildTasteModel(liveMoviesById, emptyProfile());
    const teRail = buildComebackRail(liveCatalog, "te", model, { dailyKey: "2026-12-26" });
    const taRail = buildComebackRail(liveCatalog, "ta", model, { dailyKey: "2026-12-26" });
    const mlRail = buildComebackRail(liveCatalog, "ml", model, { dailyKey: "2026-12-26" });

    expect(teRail.movies.length).toBeGreaterThanOrEqual(3);
    expect(taRail.movies.length).toBeGreaterThanOrEqual(2);
    expect(mlRail.movies.length).toBeGreaterThanOrEqual(2);
    expect(teRail.movies.some((m) => m.title === "Jersey")).toBe(true);
    expect(taRail.movies.some((m) => m.title === "Sarpatta Parambarai")).toBe(true);
    expect(mlRail.movies.some((m) => m.title === "Manjummel Boys")).toBe(true);

    // Language isolation: Hindi-only anchor must not leak into Telugu-only view
    expect(teRail.movies.some((m) => m.id === COMEBACK_ANCHOR_IDS.hi)).toBe(false);
    expect(teRail.movies.some((m) => m.id === COMEBACK_ANCHOR_IDS.en)).toBe(false);
  });

  it("enforces zero disliked/excluded-item leakage even for anchor movies", () => {
    const model = buildTasteModel(
      liveMoviesById,
      emptyProfile({
        dislikes: [COMEBACK_ANCHOR_IDS.hi, COMEBACK_ANCHOR_IDS.en],
      })
    );
    const allRail = buildComebackRail(liveCatalog, "all", model, { dailyKey: "2026-12-26" });
    const hiRail = buildComebackRail(liveCatalog, "hi", model, { dailyKey: "2026-12-26" });
    const enRail = buildComebackRail(liveCatalog, "en", model, { dailyKey: "2026-12-26" });

    expect(allRail.movies.some((m) => m.id === COMEBACK_ANCHOR_IDS.hi)).toBe(false);
    expect(allRail.movies.some((m) => m.id === COMEBACK_ANCHOR_IDS.en)).toBe(false);
    expect(hiRail.movies.some((m) => m.id === COMEBACK_ANCHOR_IDS.hi)).toBe(false);
    expect(enRail.movies.some((m) => m.id === COMEBACK_ANCHOR_IDS.en)).toBe(false);
  });

  it("enforces year >= 2000, is_released, no duplicates, and blocks horror", () => {
    const pre2000: Movie = {
      ...PURSUIT_OF_HAPPYNESS_FALLBACK,
      id: 9999991,
      year: "1999",
      release_date: "1999-05-01",
    };
    const unreleased: Movie = {
      ...PURSUIT_OF_HAPPYNESS_FALLBACK,
      id: 9999992,
      year: "2027",
      is_released: false,
    };
    const horror: Movie = {
      ...PURSUIT_OF_HAPPYNESS_FALLBACK,
      id: 9999993,
      genres: ["Horror", "Drama"],
    };

    expect(isComebackMovie(pre2000)).toBe(false);
    expect(isComebackMovie(unreleased)).toBe(false);
    expect(isComebackMovie(horror)).toBe(false);

    const model = buildTasteModel(liveMoviesById, emptyProfile());
    const allRail = buildComebackRail(liveCatalog, "all", model, { dailyKey: "2026-12-26" });
    const ids = allRail.movies.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const mv of allRail.movies) {
      expect(Number(mv.year)).toBeGreaterThanOrEqual(2000);
      expect(mv.is_released).toBe(true);
    }
  });
});
