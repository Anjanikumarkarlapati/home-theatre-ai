import { describe, expect, it } from "vitest";
import { rankSimilarMovies, searchAnchorMovies } from "@/lib/similarMovies";
import type { Movie } from "@/lib/types";

const makeMovie = (overrides: Partial<Movie>): Movie => ({
  id: 1,
  title: "Movie",
  year: "2022",
  is_released: true,
  score: "7.8",
  bayesian_quality: 0.78,
  lang_code: "te",
  genres: ["Drama"],
  moods: ["feel-good"],
  categories: [],
  platforms: ["Netflix"],
  actions: [],
  social: {},
  classifier: {},
  ...overrides,
});

const anchor = makeMovie({
  id: 100,
  title: "Ante Sundaraniki",
  year: "2022",
  genres: ["Comedy", "Romance"],
  moods: ["feel-good", "rom-com"],
  cast: "Nani, Nazriya Nazim",
  director: "Vivek Athreya",
});

const catalog: Movie[] = [
  anchor,
  makeMovie({
    id: 101,
    title: "Saripodhaa Sanivaaram",
    year: "2024",
    genres: ["Action", "Drama"],
    moods: ["mass"],
    cast: "Nani, Priyanka Mohan",
    director: "Vivek Athreya",
  }),
  makeMovie({
    id: 102,
    title: "Hi Nanna",
    year: "2023",
    genres: ["Drama", "Romance"],
    moods: ["feel-good", "emotional"],
    cast: "Nani, Mrunal Thakur",
    director: "Shouryuv",
  }),
  makeMovie({
    id: 103,
    title: "Premalu",
    year: "2024",
    lang_code: "ml",
    genres: ["Comedy", "Romance"],
    moods: ["rom-com", "feel-good"],
    cast: "Naslen, Mamitha",
    director: "Girish AD",
  }),
  makeMovie({
    id: 104,
    title: "Old Classic",
    year: "2008",
    genres: ["Horror"],
    moods: ["scary"],
    cast: "Someone Else",
    director: "Other Director",
  }),
];

describe("similarMovies", () => {
  it("excludes anchor movie and filters accurately across all modes", () => {
    expect(rankSimilarMovies(anchor, catalog, "director").map((x) => x.movie.id)).toEqual([101]);
    expect(rankSimilarMovies(anchor, catalog, "cast").map((x) => x.movie.id)).toEqual(
      expect.arrayContaining([101, 102])
    );
    expect(rankSimilarMovies(anchor, catalog, "genre").map((x) => x.movie.id)).not.toContain(104);
    expect(rankSimilarMovies(anchor, catalog, "vibe").map((x) => x.movie.id)).toEqual(
      expect.arrayContaining([102, 103])
    );
    expect(rankSimilarMovies(anchor, catalog, "era").map((x) => x.movie.id)).not.toContain(103);
    expect(rankSimilarMovies(anchor, catalog, "era").map((x) => x.movie.id)).not.toContain(104);
    expect(rankSimilarMovies(anchor, catalog, "all").map((x) => x.movie.id)).not.toContain(100);
  });

  it("finds anchors by title, cast, and director", () => {
    expect(searchAnchorMovies("vivek", catalog).map((m) => m.id)).toEqual(
      expect.arrayContaining([100, 101])
    );
    expect(searchAnchorMovies("premalu", catalog)[0]?.id).toBe(103);
  });
});
