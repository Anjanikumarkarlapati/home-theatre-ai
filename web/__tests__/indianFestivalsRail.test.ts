import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildIndianFestivalRail,
  getFestivalMoviesByLanguage,
  getUpcomingIndianFestival,
  INDIAN_FESTIVALS,
  matchesWordBoundaryToken,
  type IndianFestivalKey,
} from "../lib/festivalCatalog";
import { getActiveFestival, selectFestivalMovies } from "../lib/seasonalCalendar";
import { buildTasteModel } from "../lib/tasteEngine";
import type { Movie, ProfileData } from "../lib/types";

const REAL_CATALOG_PATH = path.resolve(__dirname, "../public/data/catalog.json");
const realCatalog: Movie[] = JSON.parse(fs.readFileSync(REAL_CATALOG_PATH, "utf8"));
const realById = new Map<number, Movie>(realCatalog.map((m) => [m.id, m]));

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

function makeMovie(overrides: Partial<Movie>): Movie {
  return {
    id: 990001,
    title: "Test Film",
    year: "2024",
    score: "8.0",
    lang_code: "te",
    original_language: "te",
    audio_languages: ["te"],
    is_dubbed: false,
    is_released: true,
    genres: ["Family", "Comedy"],
    moods: ["family", "comedy"],
    categories: ["Feel-Good"],
    bayesian_quality: 0.82,
    platforms: ["Netflix"],
    overview: "A warm festival family celebration.",
    director: `Director ${overrides.id ?? 990001}`,
    cast: "Lead Actor",
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

describe("indianFestivalsRail & festivalCatalog", () => {
  it("defines all 10 major Indian festivals with real, released, year >= 2000 catalog IDs", () => {
    const keys = INDIAN_FESTIVALS.map((f) => f.key);
    const expected: IndianFestivalKey[] = [
      "sankranthi",
      "ugadi",
      "holi",
      "eid",
      "raksha_bandhan",
      "ganesh_chaturthi",
      "onam",
      "dussehra",
      "diwali",
      "christmas",
    ];
    for (const key of expected) {
      expect(keys).toContain(key);
    }

    // Zero hallucinated IDs, zero unreleased, zero pre-2000 entries in curated lists
    for (const fest of INDIAN_FESTIVALS) {
      for (const [lang, ids] of Object.entries(fest.curatedIdsByLang)) {
        for (const id of ids || []) {
          const mv = realById.get(id);
          expect(mv, `Festival ${fest.key} (${lang}) references missing ID ${id}`).toBeDefined();
          expect(mv?.is_released, `Festival ${fest.key} ID ${id} is unreleased`).toBe(true);
          expect(
            Number(mv?.year),
            `Festival ${fest.key} ID ${id} has year < 2000 (${mv?.year})`
          ).toBeGreaterThanOrEqual(2000);
        }
      }
    }
  });

  it("activates all major Indian festivals in their Asia/Kolkata windows", () => {
    expect(getActiveFestival(new Date("2026-01-14T10:00:00+05:30"))?.key).toBe("sankranthi");
    expect(getActiveFestival(new Date("2026-03-04T10:00:00+05:30"))?.key).toBe("holi");
    expect(getActiveFestival(new Date("2026-03-19T10:00:00+05:30"))?.key).toBe("ugadi");
    expect(getActiveFestival(new Date("2026-03-21T10:00:00+05:30"))?.key).toBe("eid");
    expect(getActiveFestival(new Date("2026-08-25T10:00:00+05:30"))?.key).toBe("onam");
    expect(getActiveFestival(new Date("2026-08-28T10:00:00+05:30"))?.key).toBe("raksha_bandhan");
    expect(getActiveFestival(new Date("2026-09-14T10:00:00+05:30"))?.key).toBe("ganesh_chaturthi");
    expect(getActiveFestival(new Date("2026-10-19T10:00:00+05:30"))?.key).toBe("dussehra");
    expect(getActiveFestival(new Date("2026-11-08T10:00:00+05:30"))?.key).toBe("diwali");
    expect(getActiveFestival(new Date("2026-12-23T10:00:00+05:30"))?.key).toBe("christmas");
  });

  it("matches short language and title tokens strictly on word boundaries", () => {
    expect(matchesWordBoundaryToken("Watch in te or hi audio", "te")).toBe(true);
    expect(matchesWordBoundaryToken("Watch in te or hi audio", "hi")).toBe(true);
    expect(matchesWordBoundaryToken("Home Theatre Experience", "te")).toBe(false);
    expect(matchesWordBoundaryToken("Hidden Treasure", "hi")).toBe(false);
    expect(matchesWordBoundaryToken("Tamil cinema", "ta")).toBe(false);
    expect(matchesWordBoundaryToken("RRR (2022)", "RRR")).toBe(true);
    expect(matchesWordBoundaryToken("ARRRgh pirates", "RRR")).toBe(false);
    expect(matchesWordBoundaryToken("MAD (2023)", "MAD")).toBe(true);
    expect(matchesWordBoundaryToken("Madras Cafe", "MAD")).toBe(false);
    expect(matchesWordBoundaryToken("KA (2024)", "KA")).toBe(true);
    expect(matchesWordBoundaryToken("Kantara", "KA")).toBe(false);
  });

  it("returns culturally authentic language-filtered movies for every Indian festival from the real catalog", () => {
    const model = buildTasteModel(realById, EMPTY_PROFILE);

    const sankranthiTe = getFestivalMoviesByLanguage(realCatalog, "sankranthi", "te", {
      model,
      limit: 10,
    });
    expect(sankranthiTe.length).toBeGreaterThanOrEqual(4);
    expect(sankranthiTe.some((m) => m.id === 1380920)).toBe(true); // Sankranthiki Vasthunam

    const diwaliHi = getFestivalMoviesByLanguage(realCatalog, "diwali", "hi", {
      model,
      limit: 10,
    });
    expect(diwaliHi.length).toBeGreaterThanOrEqual(4);
    expect(diwaliHi.every((m) => (m.original_language || m.lang_code) === "hi")).toBe(true);

    const onamMl = getFestivalMoviesByLanguage(realCatalog, "onam", "ml", {
      model,
      limit: 10,
    });
    expect(onamMl.length).toBeGreaterThanOrEqual(4);
    expect(onamMl.every((m) => (m.original_language || m.lang_code) === "ml")).toBe(true);

    const pongalTa = getFestivalMoviesByLanguage(realCatalog, "sankranthi", "ta", {
      model,
      limit: 10,
    });
    expect(pongalTa.length).toBeGreaterThanOrEqual(4);
    expect(pongalTa.every((m) => (m.original_language || m.lang_code) === "ta")).toBe(true);

    const xmasEn = getFestivalMoviesByLanguage(realCatalog, "christmas", "en", {
      model,
      limit: 10,
    });
    expect(xmasEn.length).toBeGreaterThanOrEqual(4);
    expect(xmasEn.every((m) => (m.original_language || m.lang_code) === "en")).toBe(true);
  });

  it("enforces zero disliked leakage, year >= 2000, is_released, horror guard, and dub segregation", () => {
    const dislikedId = 1380920; // Sankranthiki Vasthunam
    const syntheticCatalog: Movie[] = [
      ...realCatalog.slice(0, 60),
      realById.get(dislikedId)!,
      makeMovie({ id: 999001, title: "Old Classic 1995", year: "1995" }),
      makeMovie({ id: 999002, title: "Unreleased 2027", year: "2027", is_released: false }),
      makeMovie({
        id: 999003,
        title: "Horror Sankranti",
        genres: ["Horror", "Thriller"],
        overview: "A terrifying sankranthi family curse.",
      }),
      makeMovie({
        id: 999004,
        title: "Malayalam Hit (Telugu Dub)",
        lang_code: "te",
        original_language: "ml",
        audio_languages: ["ml", "te"],
        is_dubbed: true,
        overview: "A warm sankranthi village family comedy.",
      }),
    ];

    const byId = new Map(syntheticCatalog.map((m) => [m.id, m]));
    const profile: ProfileData = {
      ...EMPTY_PROFILE,
      dislikes: [dislikedId],
    };
    const model = buildTasteModel(byId, profile);

    const tePicks = getFestivalMoviesByLanguage(syntheticCatalog, "sankranthi", "te", {
      model,
      limit: 30,
      minMovies: 0,
    });
    expect(tePicks.some((m) => m.id === dislikedId)).toBe(false);
    expect(tePicks.some((m) => m.id === 999001)).toBe(false);
    expect(tePicks.some((m) => m.id === 999002)).toBe(false);
    expect(tePicks.some((m) => m.id === 999003)).toBe(false);

    const enPicks = getFestivalMoviesByLanguage(syntheticCatalog, "sankranthi", "en", {
      model,
      limit: 30,
      minMovies: 0,
    });
    expect(enPicks.some((m) => m.id === 999004)).toBe(false);

    const taSeasonal = selectFestivalMovies(
      realCatalog,
      getActiveFestival(new Date("2026-01-14T10:00:00+05:30")),
      model,
      { activeLang: "ta", limit: 8 }
    );
    expect(taSeasonal.length).toBeGreaterThanOrEqual(4);
    expect(taSeasonal.every((m) => (m.original_language || m.lang_code) === "ta")).toBe(true);
  });

  it("builds a complete Indian Festivals Home rail with NLG copy and festival tabs", () => {
    const model = buildTasteModel(realById, EMPTY_PROFILE);
    const upcoming = getUpcomingIndianFestival(new Date("2026-02-05T10:00:00+05:30"));
    expect(upcoming.festival.key).toBe("holi");
    expect(upcoming.isActiveNow).toBe(false);

    const rail = buildIndianFestivalRail(realCatalog, model, {
      activeLang: "hi",
      festivalOverride: "diwali",
      now: new Date("2026-11-08T10:00:00+05:30"),
    });
    expect(rail).not.toBeNull();
    expect(rail?.title).toContain("Indian Festivals");
    expect(rail?.movies.length).toBeGreaterThanOrEqual(4);
    expect(rail?.festivalTabs.length).toBe(INDIAN_FESTIVALS.length);
    expect(rail?.festivalTabs.find((t) => t.key === "diwali")?.isActive).toBe(true);
    expect(rail?.subtitle.length).toBeGreaterThan(20);
    expect(rail?.subtitle).not.toMatch(/lorem|undefined|null/i);

    const offRail = buildIndianFestivalRail(realCatalog, model, {
      activeLang: "all",
      festivalOverride: "off",
    });
    expect(offRail).toBeNull();

    // Outside active IST festival windows, auto mode hides the rail.
    const inactiveWindowRail = buildIndianFestivalRail(realCatalog, model, {
      activeLang: "te",
      festivalOverride: "auto",
      now: new Date("2026-02-05T10:00:00+05:30"),
    });
    expect(inactiveWindowRail).toBeNull();

    // Inside an active IST festival window (Sankranthi Jan 12-16), auto mode shows it.
    const activeWindowRail = buildIndianFestivalRail(realCatalog, model, {
      activeLang: "te",
      festivalOverride: "auto",
      now: new Date("2026-01-14T10:00:00+05:30"),
    });
    expect(activeWindowRail).not.toBeNull();
    expect(activeWindowRail?.key).toBe("sankranthi");
    expect(activeWindowRail?.isUpcomingFallback).toBe(false);
  });
});
