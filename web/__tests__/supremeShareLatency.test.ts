import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractAndValidateSharePayload,
  matchSharePayloadToCatalog,
} from "../lib/shareMatcher";
import {
  extractStructuredMetadataFromHtml,
  resolveTmdbCanonicalForTitles,
  searchTmdbMovieSuggestion,
} from "../lib/server/sharedLinkResolver";
import type { Movie } from "../lib/types";

function buildSyntheticCatalog(size: number): Movie[] {
  const langs = ["en", "te", "hi", "ml", "ta"];
  const genres = [["Drama"], ["Thriller", "Crime"], ["Comedy", "Romance"], ["Action", "Sci-Fi"]];
  const movies: Movie[] = [];
  for (let i = 1; i <= size; i += 1) {
    movies.push({
      id: i,
      title: `Synthetic Film ${i}`,
      original_title: `Synthetic Original ${i}`,
      year: String(1995 + (i % 31)),
      original_language: langs[i % langs.length],
      genres: genres[i % genres.length],
      director: `Director Name ${i % 120}`,
      cast: `Actor Alpha ${i % 200}, Actor Beta ${(i * 7) % 200}`,
      bayesian_quality: 6.0 + (i % 30) * 0.1,
    } as Movie);
  }
  movies[742] = {
    id: 900742,
    title: "Manjummel Boys",
    original_title: "Manjummel Boys",
    year: "2024",
    original_language: "ml",
    genres: ["Thriller", "Adventure"],
    director: "Chidambaram",
    cast: "Soubin Shahir, Sreenath Bhasi, Balu Varghese",
    bayesian_quality: 8.6,
  } as Movie;
  return movies;
}

describe("supremeShareLatency", () => {
  const origTmdbKey = process.env.TMDB_API_KEY;

  afterEach(() => {
    if (origTmdbKey === undefined) {
      delete process.env.TMDB_API_KEY;
    } else {
      process.env.TMDB_API_KEY = origTmdbKey;
    }
    vi.restoreAllMocks();
  });

  it("benchmarks matchSharePayloadToCatalog across 1,500 movies with accurate top hit and < 200ms p95", () => {
    const catalog = buildSyntheticCatalog(1500);
    const payload = extractAndValidateSharePayload({
      url: "https://www.instagram.com/reel/C8x12ab/",
      text: "Just watched Manjummel Boys (2024) survival thriller — Chidambaram direction is unreal!",
    });
    expect(payload.ok).toBe(true);

    // Warm up WeakMap memoization on first pass
    const first = matchSharePayloadToCatalog(payload, catalog);
    expect(first.topMatch?.movie.id).toBe(900742);
    expect(first.tier).toBe("auto_add");

    const timingsMs: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now();
      const res = matchSharePayloadToCatalog(payload, catalog);
      timingsMs.push(performance.now() - t0);
      expect(res.topMatch?.movie.id).toBe(900742);
      expect(res.tier).toBe("auto_add");
    }

    timingsMs.sort((a, b) => a - b);
    const p50 = timingsMs[Math.floor(timingsMs.length * 0.5)];
    const p95 = timingsMs[Math.floor(timingsMs.length * 0.95)];
    console.log(
      `[supremeShareLatency] 1500-movie catalog matchSharePayloadToCatalog p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms`
    );
    expect(p95).toBeLessThan(200);
  });

  it("does NOT retry searchTmdbMovieSuggestion on AbortError timeout (1 fetch per query variant)", async () => {
    process.env.TMDB_API_KEY = "test-tmdb-key";
    const calls: string[] = [];
    const abortingFetch = vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      const err = new Error("The operation was aborted.");
      err.name = "AbortError";
      throw err;
    });

    // Without year: exactly 1 query variant -> 1 fetch
    const noYearRes = await searchTmdbMovieSuggestion(
      "Manjummel Boys",
      undefined,
      abortingFetch as unknown as typeof fetch
    );
    expect(noYearRes).toEqual([]);
    expect(calls).toHaveLength(1);

    // With year: 2 parallel query variants (withYear + null) -> exactly 2 fetches (no retries)
    calls.length = 0;
    const withYearRes = await searchTmdbMovieSuggestion(
      "Manjummel Boys",
      "2024",
      abortingFetch as unknown as typeof fetch
    );
    expect(withYearRes).toEqual([]);
    expect(calls).toHaveLength(2);
    expect(calls.some((u) => u.includes("year=2024"))).toBe(true);
    expect(calls.some((u) => !u.includes("year="))).toBe(true);
  });

  it("short-circuits extractStructuredMetadataFromHtml when og:title, og:description, and og:image are present", async () => {
    const hugeBody = "<div>x</div>".repeat(40_000);
    const html = `<!doctype html><html><head>
      <meta property="og:title" content="Manjummel Boys Trailer" />
      <meta property="og:description" content="Survival thriller directed by Chidambaram." />
      <meta property="og:image" content="https://i.ytimg.com/vi/abc12345678/hqdefault.jpg" />
    </head><body>${hugeBody}</body></html>`;

    const t0 = performance.now();
    const meta = await extractStructuredMetadataFromHtml(html);
    const elapsedMs = performance.now() - t0;

    expect(meta.title).toBe("Manjummel Boys Trailer");
    expect(meta.description).toBe("Survival thriller directed by Chidambaram.");
    expect(meta.image).toBe("https://i.ytimg.com/vi/abc12345678/hqdefault.jpg");
    console.log(
      `[supremeShareLatency] extractStructuredMetadataFromHtml (500KB HTML short-circuit) elapsed=${elapsedMs.toFixed(2)}ms`
    );
    expect(elapsedMs).toBeLessThan(100);
  });

  it("resolveTmdbCanonicalForTitles fires candidate queries in parallel and preserves priority order", async () => {
    process.env.TMDB_API_KEY = "test-tmdb-key";
    let inFlight = 0;
    let maxInFlight = 0;
    const seenQueries: string[] = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const q = url.searchParams.get("query") || "";
      seenQueries.push(q);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Delay first query slightly longer than second to prove priority order is preserved
      await new Promise((r) => setTimeout(r, q.includes("Alpha") ? 45 : 10));
      inFlight -= 1;

      const results = q.includes("Alpha")
        ? [
            {
              id: 101,
              title: "Alpha Priority",
              release_date: "2024-05-10",
              original_language: "te",
              vote_count: 500,
              popularity: 40,
            },
          ]
        : [
            {
              id: 202,
              title: "Beta Secondary",
              release_date: "2024-06-15",
              original_language: "te",
              vote_count: 900,
              popularity: 80,
            },
          ];

      return new Response(JSON.stringify({ results }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const t0 = performance.now();
    const res = await resolveTmdbCanonicalForTitles(
      ["Alpha Priority", "Beta Secondary"],
      undefined,
      mockFetch as unknown as typeof fetch
    );
    const elapsedMs = performance.now() - t0;

    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    expect(seenQueries).toContain("Alpha Priority");
    expect(seenQueries).toContain("Beta Secondary");
    // Priority order must pick Alpha Priority (101) even though Beta Secondary finished first
    expect(res.canonical?.tmdbId).toBe(101);
    expect(res.canonical?.title).toBe("Alpha Priority");
    console.log(
      `[supremeShareLatency] resolveTmdbCanonicalForTitles parallel maxInFlight=${maxInFlight} elapsed=${elapsedMs.toFixed(2)}ms`
    );
  });
});
