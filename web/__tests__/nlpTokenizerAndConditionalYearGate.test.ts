import { describe, expect, it } from "vitest";
import {
  damerauLevenshtein,
  orderInvariantFuzzyScore,
  resolveEffectiveMinYear,
  tokenizeNormalized,
} from "@/lib/nlpTokenizer";
import { searchAnchorMovies } from "@/lib/similarMovies";
import { searchMoviesWithNearby } from "@/lib/smartSearch";
import type { Movie } from "@/lib/types";

function mkMovie(id: number, title: string, lang = "en", year = "2004"): Movie {
  return {
    id,
    title,
    year,
    is_released: true,
    score: "7.8",
    score_num: 7.8,
    bayesian_quality: 0.78,
    vote_count: 1500,
    runtime: 112,
    lang_code: lang,
    original_language: lang,
    genres: ["Comedy", "Romance"],
    moods: ["feel-good"],
    categories: ["comedy"],
    platforms: ["Netflix"],
    director: "Luke Greenfield",
    cast: "Emile Hirsch, Elisha Cuthbert",
    overview: "A teen falls for his mysterious new neighbor.",
    actions: [],
    social: {},
    classifier: {},
  };
}

const TEST_CATALOG: Movie[] = [
  mkMovie(10591, "The Girl Next Door", "en", "2004"),
  mkMovie(800345, "Ante Sundaraniki", "te", "2022"),
  mkMovie(579974, "RRR", "te", "2022"),
  mkMovie(256040, "Baahubali: The Beginning", "te", "2015"),
  mkMovie(10001, "Drishyam", "hi", "2015"),
  mkMovie(10002, "Happy Gilmore", "en", "1996"),
];

describe("nlpTokenizer & conditional year >= 2000 gate", () => {
  it("scores short-word transpositions, vowel drops, and shuffled word order cleanly", () => {
    expect(damerauLevenshtein("gril", "girl")).toBe(1);
    const target = tokenizeNormalized("The Girl Next Door");
    expect(orderInvariantFuzzyScore(tokenizeNormalized("gril next dor"), target)).toBeGreaterThan(0.8);
    expect(orderInvariantFuzzyScore(tokenizeNormalized("DOOR NEXT GIRL"), target)).toBeGreaterThan(0.95);
    expect(orderInvariantFuzzyScore(tokenizeNormalized("the gurl nxt door"), target)).toBeGreaterThan(0.75);
  });

  it("matches transposed, misspelled, out-of-order, and uppercase queries identically across Search and Similar", () => {
    for (const q of ["gril next dor", "DOOR NEXT GIRL", "the gurl nxt door"]) {
      expect(searchMoviesWithNearby(TEST_CATALOG, q).directMatches[0]?.movie.title).toBe(
        "The Girl Next Door"
      );
      expect(searchAnchorMovies(q, TEST_CATALOG, 5)[0]?.title).toBe("The Girl Next Door");
    }
    for (const q of ["ante sundarniki", "SUNDARANIKI ANTE"]) {
      expect(searchMoviesWithNearby(TEST_CATALOG, q).directMatches[0]?.movie.title).toBe(
        "Ante Sundaraniki"
      );
      expect(searchAnchorMovies(q, TEST_CATALOG, 5)[0]?.title).toBe("Ante Sundaraniki");
    }
  });

  it("enforces year >= 2000 by default and unlocks pre-2000 ONLY on explicit pre-2000 queries or chip toggle", () => {
    expect(resolveEffectiveMinYear({ query: "Adam Sandler comedies" })).toEqual({
      minYear: 2000,
      maxYear: null,
      explicitPre2000: false,
    });
    expect(resolveEffectiveMinYear({ query: "90s Adam Sandler comedies" })).toEqual({
      minYear: 1990,
      maxYear: 1999,
      explicitPre2000: true,
    });
    expect(resolveEffectiveMinYear({ query: "1996 comedy" })).toEqual({
      minYear: 1996,
      maxYear: 1996,
      explicitPre2000: true,
    });
    expect(resolveEffectiveMinYear({ query: "before 2000 classics" })).toEqual({
      minYear: 1950,
      maxYear: 1999,
      explicitPre2000: true,
    });
    expect(
      resolveEffectiveMinYear({ query: "Adam Sandler", allowPre2000Override: true })
    ).toEqual({
      minYear: 1950,
      maxYear: null,
      explicitPre2000: true,
    });
  });
});
