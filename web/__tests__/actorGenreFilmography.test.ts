import { describe, expect, it } from "vitest";
import {
  buildLocalActorFilmographyByGenre,
  detectActorQueryInCatalog,
  mergeLocalAndRemoteActorFilmography,
} from "@/lib/actorFilmography";
import type { Movie } from "@/lib/types";

function makeMovie(id: number, overrides: Partial<Movie>): Movie {
  return {
    id,
    title: `Movie ${id}`,
    year: "2022",
    is_released: true,
    score: "7.8",
    score_num: 7.8,
    bayesian_quality: 0.78,
    lang_code: "te",
    genres: ["Drama"],
    moods: [],
    categories: [],
    cast: "Nani, Mrunal Thakur",
    platforms: ["Netflix"],
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

describe("actorFilmography", () => {
  it("scans 100% of full cast with zero top-6 or limit-8 omission and divides cleanly by genre", () => {
    const movies: Movie[] = [];
    // 12 movies featuring Nani — including a movie where Nani is billed 9th in cast!
    for (let i = 1; i <= 12; i++) {
      const genres =
        i <= 4 ? ["Comedy", "Romance"] : i <= 8 ? ["Action", "Thriller"] : ["Drama"];
      const cast =
        i === 12
          ? "Actor1, Actor2, Actor3, Actor4, Actor5, Actor6, Actor7, Actor8, Nani"
          : "Nani, Sai Pallavi";
      movies.push(
        makeMovie(1000 + i, {
          title: `Nani Film ${i}`,
          year: String(2012 + i),
          genres,
          cast,
        })
      );
    }
    // Add a pre-2000 title to test conditional year >= 2000 gate
    movies.push(
      makeMovie(1999, {
        title: "Old Nani Cameo",
        year: "1998",
        genres: ["Drama"],
        cast: "Nani",
      })
    );

    const defaultRes = buildLocalActorFilmographyByGenre("Nani", movies);
    expect(defaultRes.totalCount).toBe(12);
    expect(defaultRes.minYear).toBe(2000);
    expect(defaultRes.pre2000HiddenCount).toBe(1);
    expect(defaultRes.allMovies.some((m) => m.id === 1012)).toBe(true); // 9th billed cast included!

    const genreKeys = defaultRes.byGenre.map((b) => b.key);
    expect(genreKeys).toEqual(expect.arrayContaining(["comedy", "romance", "action", "thriller", "drama"]));

    // Unlock pre-2000 explicitly
    const withPre2000 = buildLocalActorFilmographyByGenre("Nani", movies, { allowPre2000: true });
    expect(withPre2000.totalCount).toBe(13);
    expect(withPre2000.allMovies.some((m) => m.id === 1999)).toBe(true);

    // Detect actor query
    const detected = detectActorQueryInCatalog("Nani", movies);
    expect(detected?.actorName).toBe("Nani");
    expect(detected?.matchCount).toBeGreaterThanOrEqual(12);
  });

  it("merges remote TMDB credits with local catalog preserving local Indian OTT metadata without duplicates", () => {
    const localMovies = [
      makeMovie(501, { title: "Jersey", year: "2019", genres: ["Drama"], platforms: ["ZEE5"], cast: "Nani" }),
    ];
    const local = buildLocalActorFilmographyByGenre("Nani", localMovies);
    const remote = [
      makeMovie(501, { title: "Jersey", year: "2019", genres: ["Drama"], platforms: [], cast: "Nani" }),
      makeMovie(502, { title: "Eega", year: "2012", genres: ["Fantasy", "Action"], platforms: [], cast: "Nani" }),
    ];
    const merged = mergeLocalAndRemoteActorFilmography(local, remote);
    expect(merged.totalCount).toBe(2);
    const jersey = merged.allMovies.find((m) => m.id === 501);
    expect(jersey?.platforms).toEqual(["ZEE5"]);
    expect(merged.byGenre.some((b) => b.key === "scifi_fantasy")).toBe(true);
  });
});
