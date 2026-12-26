import { describe, expect, it } from "vitest";
import {
  MOOD_COLOR_MAP,
  buildLanguageCategoryRails,
  rankDubbedMoviesForTaste,
} from "@/lib/categoryRails";
import { isFestivalEligibleLanguage } from "@/lib/seasonalCalendar";
import { createEmptyProfileData } from "@/lib/profileStore";
import { buildTasteModel } from "@/lib/tasteEngine";
import type { Movie } from "@/lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2024",
    is_released: true,
    score: "7.8",
    bayesian_quality: 0.78,
    lang_code: "te",
    original_language: "te",
    genres: ["Drama"],
    moods: ["feel-good"],
    categories: [],
    platforms: ["Netflix"],
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

describe("Task 3.2: Mood Color System, Sad & Tired-Brain Shelves, Taste-Ranked Dubs & TE/HI Festivals", () => {
  it("defines semantic color codes for Comedy (yellow), Sad (blue), and Tired Brain (mint)", () => {
    expect(MOOD_COLOR_MAP.comedy).toBe("#F5C518");
    expect(MOOD_COLOR_MAP.sad).toBe("#60A5FA");
    expect(MOOD_COLOR_MAP.tired_brain).toBe("#34D399");
  });

  it("restricts automatic festivals strictly to Telugu (te) and Hindi (hi)", () => {
    expect(isFestivalEligibleLanguage("te")).toBe(true);
    expect(isFestivalEligibleLanguage("hi")).toBe(true);
    expect(isFestivalEligibleLanguage("en")).toBe(false);
    expect(isFestivalEligibleLanguage("all")).toBe(false);
  });

  it("attaches accentColor to every category rail and includes Sad & Tired Brain shelves", () => {
    const catalog: Movie[] = [];
    for (let i = 1; i <= 5; i++) {
      catalog.push(
        makeMovie({
          id: 100 + i,
          title: `Comedy ${i}`,
          genres: ["Comedy"],
          moods: ["light", "comedy"],
          runtime: 112,
        }),
        makeMovie({
          id: 200 + i,
          title: `Sad Drama ${i}`,
          genres: ["Drama"],
          moods: ["emotional", "sad"],
          overview: "A heartbreaking emotional story of grief, loss, and healing.",
        }),
        makeMovie({
          id: 300 + i,
          title: `Easy Watch ${i}`,
          genres: ["Comedy", "Family"],
          moods: ["feel-good", "warm", "light"],
          runtime: 108,
        })
      );
    }
    const model = buildTasteModel(new Map(catalog.map((m) => [m.id, m])), createEmptyProfileData());
    const rails = buildLanguageCategoryRails(catalog, "te", model);
    expect(rails.length).toBeGreaterThanOrEqual(3);
    for (const r of rails) {
      expect(r.accentColor).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
    expect(rails.some((r) => r.id.includes("comedy") && r.accentColor === "#F5C518")).toBe(true);
    expect(rails.some((r) => r.id.includes("sad") && r.accentColor === "#60A5FA")).toBe(true);
    expect(rails.some((r) => r.id.includes("tired") && r.accentColor === "#34D399")).toBe(true);
  });

  it("ranks dubbed movies by user taste and excludes disliked genres", () => {
    const thrillerDub = makeMovie({
      id: 1,
      title: "Great Thriller Dub",
      lang_code: "ml",
      original_language: "ml",
      is_dub: true,
      dub_lang: "te",
      genres: ["Thriller", "Crime"],
      moods: ["thriller"],
    });
    const horrorDub = makeMovie({
      id: 2,
      title: "Bad Horror Dub",
      lang_code: "ta",
      original_language: "ta",
      is_dub: true,
      dub_lang: "te",
      genres: ["Horror"],
      moods: ["dark"],
    });
    const seedLike = makeMovie({
      id: 3,
      title: "Seed Thriller",
      genres: ["Thriller", "Crime"],
      moods: ["thriller"],
    });
    const seedDislike = makeMovie({
      id: 4,
      title: "Seed Horror",
      genres: ["Horror"],
      moods: ["dark"],
    });
    const data = {
      ...createEmptyProfileData(),
      ratings: { "3": 5, "4": 1 },
      ratingTs: { "3": Date.now(), "4": Date.now() },
      likes: [3],
      dislikes: [4],
    };
    const model = buildTasteModel(
      new Map([thrillerDub, horrorDub, seedLike, seedDislike].map((m) => [m.id, m])),
      data
    );
    const ranked = rankDubbedMoviesForTaste([horrorDub, thrillerDub], model);
    expect(ranked[0]?.id).toBe(1);
  });
});
