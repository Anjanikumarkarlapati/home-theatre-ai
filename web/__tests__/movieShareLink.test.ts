import { describe, expect, it } from "vitest";
import {
  buildMovieShareMessage,
  buildMovieShareUrl,
  hydrateRecommendedMovie,
  parseMovieShareFromSearch,
} from "@/lib/movieShareLink";
import type { Movie } from "@/lib/types";

const sampleMovie: Movie = {
  id: 834654,
  title: "Ante... Sundaraniki!",
  year: "2022",
  release_date: "2022-06-10",
  is_released: true,
  score: "7.8",
  bayesian_quality: 0.78,
  runtime: 176,
  lang_code: "te",
  language: "Telugu",
  media_type: "movie",
  genres: ["Comedy", "Romance", "Drama"],
  moods: ["feel-good", "rom-com"],
  categories: ["Romance"],
  platforms: ["Netflix"],
  ott_access: "subscription",
  is_dub: false,
  is_family_safe: true,
  director: "Vivek Athreya",
  cast: "Nani, Nazriya Nazim",
  overview: "Two childhood sweethearts invent wild stories to win over their families.",
  poster_url: "https://image.tmdb.org/t/p/w500/sample.jpg",
  backdrop_url: "https://image.tmdb.org/t/p/w780/sample-bg.jpg",
  actions: [],
  social: {},
  classifier: {},
};

describe("movieShareLink", () => {
  it("round-trips full movie metadata, labels, and UTF-8 sender names", () => {
    const url = buildMovieShareUrl(sampleMovie, "Anjani కుమార్", "https://home-theatre-ai.vercel.app/");
    const parsed = parseMovieShareFromSearch(new URL(url).search);

    expect(parsed).not.toBeNull();
    expect(parsed?.id).toBe(834654);
    expect(parsed?.from).toBe("Anjani కుమార్");
    expect(parsed?.title).toBe("Ante... Sundaraniki!");
    expect(parsed?.year).toBe("2022");
    expect(parsed?.score).toBe("7.8");
    expect(parsed?.runtime).toBe(176);
    expect(parsed?.genres).toEqual(["Comedy", "Romance", "Drama"]);
    expect(parsed?.moods).toEqual(["feel-good", "rom-com"]);
    expect(parsed?.platforms).toEqual(["Netflix"]);
    expect(parsed?.is_family_safe).toBe(true);
    expect(parsed?.director).toBe("Vivek Athreya");
    expect(parsed?.cast).toBe("Nani, Nazriya Nazim");
    expect(parsed?.poster_url).toBe("https://image.tmdb.org/t/p/w500/sample.jpg");
  });

  it("formats a readable share message mentioning sender and CineQ", () => {
    const msg = buildMovieShareMessage(sampleMovie, "Anjani");
    expect(msg).toContain('Anjani shared movie "Ante... Sundaraniki!"');
    expect(msg).toContain("for your taste");
    expect(msg).toContain("Netflix");
  });

  it("rejects unsafe URLs, malformed payloads, and invalid IDs", () => {
    expect(parseMovieShareFromSearch("")).toBeNull();
    expect(parseMovieShareFromSearch("?rec=not-valid-base64!!!")).toBeNull();

    const unsafe = Buffer.from(
      JSON.stringify({
        v: 1,
        id: 123,
        title: "Test",
        from: "Sender",
        poster_url: "javascript:alert(1)",
        backdrop_url: "data:text/html,<script>",
      })
    ).toString("base64url");
    const parsed = parseMovieShareFromSearch(`?rec=${unsafe}`);
    expect(parsed?.poster_url).toBeUndefined();
    expect(parsed?.backdrop_url).toBeUndefined();

    const badId = Buffer.from(JSON.stringify({ v: 1, id: -5, title: "Bad" })).toString("base64url");
    expect(parseMovieShareFromSearch(`?rec=${badId}`)).toBeNull();
  });

  it("hydrates catalog movies directly and marks missing titles as external", () => {
    const url = buildMovieShareUrl(sampleMovie, "Priya", "https://anjanikumarkarlapati.github.io/home-theatre-ai");
    const rec = parseMovieShareFromSearch(new URL(url).search)!;

    const inCatalog = hydrateRecommendedMovie(rec, [sampleMovie]);
    expect(inCatalog.isExternal).toBe(false);
    expect(inCatalog.movie).toBe(sampleMovie);

    const external = hydrateRecommendedMovie(rec, []);
    expect(external.isExternal).toBe(true);
    expect(external.movie.id).toBe(834654);
    expect(external.movie.why).toBe("Shared by Priya for your taste");
  });
});
