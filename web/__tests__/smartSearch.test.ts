import { describe, expect, it } from "vitest";
import { INDIAN_OTT_UNAVAILABLE_MSG } from "../lib/outlierDetector";
import {
  compactSearchText,
  parseSearchIntent,
  searchMoviesWithNearby,
  titleAcronym,
} from "../lib/smartSearch";
import type { Movie } from "../lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    id: overrides.id,
    title: overrides.title,
    year: overrides.year ?? "2024",
    is_released: overrides.is_released ?? true,
    is_new: overrides.is_new ?? false,
    score: overrides.score ?? "8.0/10",
    score_num: overrides.score_num ?? 8.0,
    bayesian_quality: overrides.bayesian_quality ?? 0.8,
    vote_count: overrides.vote_count ?? 400,
    language: overrides.language ?? "Telugu",
    lang_code: overrides.lang_code ?? "te",
    genres: overrides.genres ?? ["Drama"],
    moods: overrides.moods ?? ["thoughtful"],
    categories: overrides.categories ?? ["drama"],
    platforms: overrides.platforms ?? ["Netflix"],
    actions: overrides.actions ?? [
      {
        platform: "Netflix",
        launch_url: "https://www.netflix.com/title/1",
      },
    ],
    poster_url: overrides.poster_url ?? "https://image.tmdb.org/t/p/w500/p.jpg",
    backdrop_url: overrides.backdrop_url ?? "https://image.tmdb.org/t/p/w780/b.jpg",
    overview:
      overrides.overview ??
      "An acclaimed story with gripping direction and standout performances.",
    why: overrides.why ?? "Acclaimed Indian cinema",
    director: overrides.director ?? "Director One",
    cast: overrides.cast ?? "Actor Alpha, Actor Beta",
    runtime: overrides.runtime ?? 135,
    social: overrides.social ?? {},
    classifier: overrides.classifier ?? {},
  };
}

const SAMPLE_CATALOG: Movie[] = [
  makeMovie({
    id: 1,
    title: "Baahubali: The Beginning",
    year: "2015",
    director: "S. S. Rajamouli",
    cast: "Prabhas, Rana Daggubati, Anushka Shetty",
    genres: ["Action", "Adventure", "Drama"],
    moods: ["epic", "intense"],
    platforms: ["Netflix", "SonyLIV"],
    actions: [{ platform: "Netflix", launch_url: "https://netflix.com/1" }],
    overview: "A young man discovers his royal heritage in the ancient kingdom of Mahishmati.",
  }),
  makeMovie({
    id: 2,
    title: "RRR",
    year: "2022",
    director: "S. S. Rajamouli",
    cast: "N. T. Rama Rao Jr., Ram Charan, Alia Bhatt",
    genres: ["Action", "Drama"],
    moods: ["epic", "intense"],
    platforms: ["Netflix", "ZEE5"],
    actions: [{ platform: "Netflix", launch_url: "https://netflix.com/2" }],
    overview: "Two legendary revolutionaries forge a brotherhood against colonial tyranny.",
  }),
  makeMovie({
    id: 3,
    title: "Salaar: Part 1 - Ceasefire",
    year: "2023",
    director: "Prashanth Neel",
    cast: "Prabhas, Prithviraj Sukumaran, Shruti Haasan",
    genres: ["Action", "Thriller"],
    moods: ["intense", "dark"],
    platforms: ["Netflix", "JioHotstar"],
    actions: [{ platform: "Netflix", launch_url: "https://netflix.com/3" }],
    overview: "A fierce protector returns to the violent dystopian city of Khansaar to keep a promise.",
  }),
  makeMovie({
    id: 4,
    title: "Hi Nanna",
    year: "2023",
    director: "Shouryuv",
    cast: "Nani, Mrunal Thakur",
    genres: ["Drama", "Romance", "Family"],
    moods: ["emotional", "feel-good"],
    platforms: ["Netflix"],
    actions: [{ platform: "Netflix", launch_url: "https://netflix.com/4" }],
    overview: "A devoted single father and his six-year-old daughter uncover memories of her mother.",
  }),
  makeMovie({
    id: 5,
    title: "Jersey",
    year: "2019",
    director: "Gowtam Tinnanuri",
    cast: "Nani, Shraddha Srinath",
    genres: ["Drama", "Sport"],
    moods: ["emotional", "inspiring"],
    platforms: ["Prime Video"],
    actions: [{ platform: "Prime Video", launch_url: "https://primevideo.com/5" }],
    overview: "A struggling cricketer returns to the pitch in his thirties to make his young son proud.",
  }),
  makeMovie({
    id: 6,
    title: "Festival Art Film",
    year: "2024",
    director: "Shouryuv",
    cast: "Mrunal Thakur, Indie Star",
    genres: ["Drama", "Romance"],
    moods: ["emotional"],
    platforms: [],
    actions: [],
    overview: "A tender emotional drama about family and memory.",
  }),
];

describe("Smart Search & Nearby Movie Detection", () => {
  it("tolerates typos and Indian spelling variants and suggests Did you mean", () => {
    const res = searchMoviesWithNearby(SAMPLE_CATALOG, "bahuabli");
    expect(res.directMatches.length).toBeGreaterThan(0);
    expect(res.directMatches[0].movie.id).toBe(1);
    expect(res.didYouMean).toBe("Baahubali: The Beginning");

    const hiNana = searchMoviesWithNearby(SAMPLE_CATALOG, "hi nana");
    expect(hiNana.directMatches[0].movie.id).toBe(4);
  });

  it("detects nearby movies by same director, shared cast, mood, and genre", () => {
    const res = searchMoviesWithNearby(SAMPLE_CATALOG, "Baahubali");
    expect(res.directMatches[0].movie.id).toBe(1);
    const nearbyIds = res.nearbyMovies.map((n) => n.movie.id);
    // RRR (same director S. S. Rajamouli + epic/intense) and Salaar (same star Prabhas + action/intense)
    expect(nearbyIds).toContain(2);
    expect(nearbyIds).toContain(3);
    // Direct matches must not duplicate into nearbyMovies
    expect(nearbyIds).not.toContain(1);
  });

  it("handles 'like <movie>' queries and detects nearby movies with exact Indian OTT unavailability notice", () => {
    const res = searchMoviesWithNearby(SAMPLE_CATALOG, "movies like Hi Nanna");
    expect(res.parsedIntent.isLikeQuery).toBe(true);
    expect(res.directMatches[0].movie.id).toBe(4);

    // Jersey (shared star Nani + emotional drama) & Festival Art Film (same director Shouryuv + Mrunal Thakur)
    const jersey = res.nearbyMovies.find((n) => n.movie.id === 5);
    expect(jersey).toBeDefined();
    expect(jersey?.availableInIndia).toBe(true);
    expect(jersey?.primaryOtt).toBe("Prime Video");

    const unavailable = res.nearbyMovies.find((n) => n.movie.id === 6);
    expect(unavailable).toBeDefined();
    expect(unavailable?.availableInIndia).toBe(false);
    expect(unavailable?.availabilityMessage).toBe(INDIAN_OTT_UNAVAILABLE_MSG);
    expect(unavailable?.nearbyReason).toBe(
      "It is not available on any Indian OTT platforms right now."
    );
  });

  it("parses multi-attribute movie details (cast typo, year, OTT, genre, mood)", () => {
    const intent = parseSearchIntent("2023 telugu thriller netflix");
    expect(intent.years).toEqual([2023]);
    expect(intent.langs).toEqual(["te"]);
    expect(intent.genres).toContain("thriller");
    expect(intent.ottKeys).toContain("netflix");

    const res = searchMoviesWithNearby(SAMPLE_CATALOG, "prabas thriller");
    expect(res.directMatches.some((d) => d.movie.id === 3)).toBe(true);
  });

  it("matches case-insensitive compact, partial, acronym, and misspelled titles", () => {
    const extraCatalog: Movie[] = [
      ...SAMPLE_CATALOG,
      makeMovie({
        id: 101,
        title: "Spider-Man: Across the Spider-Verse",
        year: "2023",
        lang_code: "en",
      }),
      makeMovie({
        id: 102,
        title: "The Dark Knight Rises",
        year: "2012",
        lang_code: "en",
      }),
      makeMovie({
        id: 103,
        title: "K.G.F: Chapter 2",
        year: "2022",
        lang_code: "te",
      }),
      makeMovie({
        id: 104,
        title: "Interstellar",
        year: "2014",
        lang_code: "en",
      }),
    ];

    expect(compactSearchText("Spider-Man")).toBe("spiderman");
    expect(titleAcronym("K.G.F: Chapter 2")).toBe("kgfc2");
    expect(searchMoviesWithNearby(extraCatalog, "SPIDERMAN").directMatches[0]?.movie.id).toBe(101);
    expect(searchMoviesWithNearby(extraCatalog, "knight rises").directMatches[0]?.movie.id).toBe(102);
    expect(searchMoviesWithNearby(extraCatalog, "kgf").directMatches[0]?.movie.id).toBe(103);
    expect(searchMoviesWithNearby(extraCatalog, "interstelar").directMatches[0]?.movie.id).toBe(104);
  });
});
