import { describe, expect, it } from "vitest";
import {
  getActiveFestival,
  getIstDateParts,
  selectFestivalMovies,
} from "../lib/seasonalCalendar";
import { buildTasteModel } from "../lib/tasteEngine";
import type { Movie, ProfileData } from "../lib/types";

function makeMovie(overrides: Partial<Movie>): Movie {
  return {
    id: 1,
    title: "Sample Film",
    year: "2024",
    score: "8.0",
    lang_code: "en",
    original_language: "en",
    audio_languages: ["en"],
    is_dubbed: false,
    is_released: true,
    genres: ["Family", "Comedy"],
    moods: ["feel-good", "family"],
    categories: ["Feel-Good"],
    bayesian_quality: 0.8,
    platforms: ["Netflix"],
    overview: "A warm story.",
    director: `Director ${overrides.id ?? 1}`,
    cast: "Cast Member",
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

const EMPTY_PROFILE: ProfileData = {
  ratings: {},
  ratingTs: {},
  likes: [],
  dislikes: [],
  ignored: [],
  watched: [],
  watchlist: [],
  inProgress: [],
  customItems: [],
  addons: [],
  events: [],
  pendingShares: [],
};

describe("seasonalCalendar (Asia/Kolkata)", () => {
  it("converts UTC timestamps cleanly into Asia/Kolkata calendar dates", () => {
    // 2026-12-17T19:00:00Z == 2026-12-18 00:30 IST
    const parts = getIstDateParts(new Date("2026-12-17T19:00:00Z"));
    expect(parts.iso).toBe("2026-12-18");
    expect(parts.month).toBe(12);
    expect(parts.day).toBe(18);
  });

  it("activates Christmas strictly inside Dec 18–26 IST and hides outside", () => {
    expect(getActiveFestival(new Date("2026-12-17T12:00:00+05:30"))).toBeNull();
    expect(getActiveFestival(new Date("2026-12-18T00:05:00+05:30"))?.key).toBe("christmas");
    expect(getActiveFestival(new Date("2026-12-23T15:00:00+05:30"))?.key).toBe("christmas");
    expect(getActiveFestival(new Date("2026-12-26T23:55:00+05:30"))?.key).toBe("christmas");
    expect(getActiveFestival(new Date("2026-12-27T00:05:00+05:30"))).toBeNull();
  });

  it("activates Sankranthi/Pongal (Jan 12–16), Halloween (Oct 24–31), Summer, and Monsoon", () => {
    expect(getActiveFestival(new Date("2026-01-14T10:00:00+05:30"))?.key).toBe("sankranthi");
    expect(getActiveFestival(new Date("2026-10-29T18:00:00+05:30"))?.key).toBe("halloween");
    expect(getActiveFestival(new Date("2026-05-10T12:00:00+05:30"))?.key).toBe("summer");
    expect(getActiveFestival(new Date("2026-07-20T12:00:00+05:30"))?.key).toBe("monsoon");
  });

  it("activates lunar festivals (Diwali, Holi, Ugadi, Eid) from per-year IST tables", () => {
    expect(getActiveFestival(new Date("2025-10-20T12:00:00+05:30"))?.key).toBe("diwali");
    expect(getActiveFestival(new Date("2026-11-08T12:00:00+05:30"))?.key).toBe("diwali");
    expect(getActiveFestival(new Date("2026-03-04T12:00:00+05:30"))?.key).toBe("holi");
    expect(getActiveFestival(new Date("2026-03-19T12:00:00+05:30"))?.key).toBe("ugadi");
    expect(getActiveFestival(new Date("2026-03-21T12:00:00+05:30"))?.key).toBe("eid");
  });

  it("respects manual Settings override ('off' and explicit festival keys)", () => {
    const christmasDay = new Date("2026-12-25T10:00:00+05:30");
    expect(getActiveFestival(christmasDay, "off")).toBeNull();

    const regularDay = new Date("2026-02-10T10:00:00+05:30");
    expect(getActiveFestival(regularDay, "auto")).toBeNull();
    expect(getActiveFestival(regularDay, "christmas")?.key).toBe("christmas");
    expect(getActiveFestival(regularDay, "diwali")?.key).toBe("diwali");
  });

  it("excludes horror from Christmas/Diwali, never returns an empty row, and keeps Malayalam dubs out of non-Telugu views", () => {
    const catalog: Movie[] = [
      makeMovie({ id: 101, title: "Klaus Christmas Tale", genres: ["Family", "Animation"], overview: "A festive Santa holiday adventure." }),
      makeMovie({ id: 102, title: "Winter Snow Romance", genres: ["Romance", "Comedy"], overview: "Cozy snow holiday romance." }),
      makeMovie({ id: 103, title: "Holiday Family Feast", genres: ["Family", "Comedy"], overview: "Warm family celebration." }),
      makeMovie({ id: 104, title: "Festive Lights", genres: ["Family", "Drama"], overview: "A warm festive homecoming." }),
      makeMovie({ id: 105, title: "Haunted Christmas Slasher", genres: ["Horror", "Thriller"], overview: "A bloody Christmas ghost terror." }),
      makeMovie({
        id: 106,
        title: "Premalu (Telugu Dub)",
        lang_code: "te",
        original_language: "ml",
        audio_languages: ["ml", "te"],
        is_dubbed: true,
        genres: ["Romance", "Comedy"],
        overview: "A festive holiday love story in Hyderabad.",
      }),
    ];

    const byId = new Map(catalog.map((m) => [m.id, m]));
    const model = buildTasteModel(byId, EMPTY_PROFILE);
    const fest = getActiveFestival(new Date("2026-12-23T12:00:00+05:30"));
    expect(fest?.key).toBe("christmas");

    const enPicks = selectFestivalMovies(catalog, fest, model, { activeLang: "en" });
    expect(enPicks.length).toBeGreaterThanOrEqual(4);
    expect(enPicks.some((m) => m.id === 105)).toBe(false); // Horror blocked
    expect(enPicks.some((m) => m.id === 106)).toBe(false); // Malayalam-dubbed Telugu blocked on EN

    // Never return an empty row when fewer than minMovies match
    const tinyCatalog = catalog.slice(0, 2);
    expect(selectFestivalMovies(tinyCatalog, fest, model, { activeLang: "en" })).toEqual([]);
  });
});
