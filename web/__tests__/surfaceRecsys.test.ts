import { describe, expect, it } from "vitest";
import { canonicalEntityId, dedupeCanonicalEntities } from "../lib/canonicalEntity";
import { createEmptyProfileData } from "../lib/profileStore";
import { buildTasteModel, rankSurface } from "../lib/tasteEngine";
import type { Movie } from "../lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2024",
    is_released: true,
    score: "8.0 / 10",
    bayesian_quality: 0.78,
    lang_code: "te",
    genres: ["Thriller"],
    moods: ["thriller"],
    categories: ["thriller"],
    platforms: ["Netflix"],
    actions: [{ platform: "Netflix", launch_url: "https://www.netflix.com/title/1" }],
    social: {},
    classifier: {},
    runtime: 115,
    ...overrides,
  };
}

describe("canonicalEntity dedup & remake guard", () => {
  it("collapses dubbed variants and aggregates audio_langs while keeping remakes distinct by year", () => {
    const movies: Movie[] = [
      makeMovie({ id: 10, title: "Kalki 2898 AD", year: "2024", lang_code: "te", is_dub: false }),
      makeMovie({ id: 11, title: "Kalki 2898 AD (Hindi Dub)", year: "2024", lang_code: "hi", is_dub: true }),
      makeMovie({ id: 20, title: "Don", year: "2006", lang_code: "hi" }),
      makeMovie({ id: 21, title: "Don", year: "2022", lang_code: "ta" }),
    ];

    expect(canonicalEntityId(movies[0])).toBe(canonicalEntityId(movies[1]));
    expect(canonicalEntityId(movies[2])).not.toBe(canonicalEntityId(movies[3]));

    const deduped = dedupeCanonicalEntities(movies, "te");
    expect(deduped.length).toBe(3);

    const kalki = deduped.find((m) => m.id === 10);
    expect(kalki).toBeDefined();
    expect(kalki?.audio_langs).toEqual(["hi", "te"]);
    expect(deduped.some((m) => m.id === 20)).toBe(true);
    expect(deduped.some((m) => m.id === 21)).toBe(true);
  });
});

describe("6-surface rankSurface", () => {
  const catalog: Movie[] = [
    makeMovie({ id: 1, title: "Anchor Hit", runtime: 135, genres: ["Thriller", "Action"], moods: ["thriller"], director: "Dir A", bayesian_quality: 0.9 }),
    makeMovie({ id: 2, title: "Disliked Film", runtime: 100, genres: ["Thriller"], director: "Dir B", bayesian_quality: 0.95 }),
    makeMovie({ id: 3, title: "Crisp 105m Thriller", runtime: 105, genres: ["Thriller"], director: "Dir C", social: { velocity_score: 0.2, trend_badge: "steady" } }),
    makeMovie({ id: 4, title: "Epic 165m Drama", runtime: 165, genres: ["Drama"], director: "Dir D", social: { velocity_score: 2.2, rank_delta: 8, trend_badge: "rising" } }),
    makeMovie({ id: 5, title: "Missing Runtime Film", runtime: undefined, genres: ["Comedy"], director: "Dir E" }),
    makeMovie({ id: 6, title: "Hindi Rising Gem", lang_code: "hi", runtime: 118, genres: ["Thriller", "Mystery"], director: "Dir F", social: { velocity_score: 1.9, rank_delta: 5, trend_badge: "rising" } }),
    makeMovie({ id: 7, title: "Pre-2000 Classic", year: "1998", runtime: 110, director: "Dir G", bayesian_quality: 0.99 }),
  ];

  it("enforces strict runtime <= 120 (excluding null/missing) on weeknight_sub2h and zero disliked leakage", () => {
    const data = createEmptyProfileData();
    data.ratings = { "1": 5, "2": 1 };
    data.dislikes = [2];
    const model = buildTasteModel(new Map(catalog.map((m) => [m.id, m])), data);

    const weeknight = rankSurface("weeknight_sub2h", catalog, model);
    const ids = weeknight.map((c) => c.movie.id);
    expect(ids).toContain(3);
    expect(ids).toContain(6);
    expect(ids).not.toContain(2); // disliked
    expect(ids).not.toContain(4); // 165m > 120m
    expect(ids).not.toContain(5); // missing runtime
    expect(ids).not.toContain(7); // pre-2000
  });

  it("ranks rising velocity titles first on trending_velocity", () => {
    const model = buildTasteModel(new Map(catalog.map((m) => [m.id, m])), createEmptyProfileData());
    const trending = rankSurface("trending_velocity", catalog, model);
    const top2 = new Set(trending.slice(0, 2).map((c) => c.movie.id));
    expect(top2).toEqual(new Set([4, 6]));
    expect(trending.some((c) => c.movie.id === 7)).toBe(false);
  });

  it("returns empty array for because_you_watched when no positive anchor exists, and non-empty when anchored", () => {
    const emptyModel = buildTasteModel(new Map(catalog.map((m) => [m.id, m])), createEmptyProfileData());
    expect(rankSurface("because_you_watched", catalog, emptyModel)).toEqual([]);

    const data = createEmptyProfileData();
    data.ratings = { "1": 5 };
    data.ratingTs = { "1": Date.now() };
    const anchoredModel = buildTasteModel(new Map(catalog.map((m) => [m.id, m])), data);
    const byw = rankSurface("because_you_watched", catalog, anchoredModel);
    expect(byw.length).toBeGreaterThan(0);
    expect(byw.map((c) => c.movie.id)).not.toContain(1);
  });

  it("returns continue_watching items in order while excluding disliked/watched", () => {
    const data = createEmptyProfileData();
    data.dislikes = [2];
    const model = buildTasteModel(new Map(catalog.map((m) => [m.id, m])), data);
    const cw = rankSurface("continue_watching", catalog, model, { inProgressIds: [2, 3, 4] });
    expect(cw.map((c) => c.movie.id)).toEqual([3, 4]);
  });
});
