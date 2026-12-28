import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { humanizeStreamingReply } from "@/lib/nlg";
import {
  isUrlForOttPlatform,
  normalizeOttKey,
  pickPrimaryOttAction,
  resolveMovieOttActions,
} from "@/lib/ottPlatforms";
import { INDIAN_OTT_UNAVAILABLE_MSG } from "@/lib/outlierDetector";
import {
  clearGlobalSimilarCaches,
  fetchGlobalSimilarMovies,
} from "@/lib/server/globalSimilarService";
import { rankSimilarMovies } from "@/lib/similarMovies";
import { buildLocalNluConstraints } from "@/lib/smartSearch";
import type { Movie } from "@/lib/types";

const CATALOG_PATH = path.resolve(process.cwd(), "public/data/catalog.json");
const REAL_CATALOG: Movie[] = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf-8"));

function makeMovie(overrides: Partial<Movie>): Movie {
  return {
    id: 900001,
    title: "Kalki 2898 AD",
    year: "2024",
    original_language: "te",
    lang_code: "te",
    genres: ["Sci-Fi", "Action"],
    moods: ["epic", "mass"],
    platforms: ["Netflix", "Prime Video"],
    actions: [],
    score: 7.8,
    votes: 12000,
    is_released: true,
    ...overrides,
  } as Movie;
}

describe("OTT platform redirect accuracy & host verification", () => {
  it("normalizes extended Indian OTT keys including ManoramaMAX, MX Player, and Google Play", () => {
    expect(normalizeOttKey("ManoramaMAX")).toBe("manoramamax");
    expect(normalizeOttKey("MX Player")).toBe("mxplayer");
    expect(normalizeOttKey("Google Play Movies")).toBe("googleplay");
    expect(normalizeOttKey("ETV Win")).toBe("etvwin");
    expect(normalizeOttKey("Amazon Prime Video")).toBe("prime");
    expect(normalizeOttKey("Disney+ Hotstar")).toBe("jiohotstar");
  });

  it("blocks mismatched or aggregator URLs and falls back to the exact official OTT platform", () => {
    expect(isUrlForOttPlatform("https://www.netflix.com/title/81726031", "netflix")).toBe(true);
    expect(isUrlForOttPlatform("https://www.primevideo.com/detail/xyz", "netflix")).toBe(false);
    expect(isUrlForOttPlatform("https://www.themoviedb.org/movie/123", "prime")).toBe(false);
    expect(isUrlForOttPlatform("https://evil-netflix.com/title/1", "netflix")).toBe(false);
    expect(isUrlForOttPlatform("javascript:alert(1)", "netflix")).toBe(false);

    const poisoned = makeMovie({
      platforms: ["Netflix", "Prime Video"],
      actions: [
        {
          platform: "Netflix",
          launch_url: "https://www.themoviedb.org/movie/900001",
          is_direct: true,
        },
        {
          platform: "Prime Video",
          launch_url: "https://www.primevideo.com/detail/0ABC123",
          is_direct: true,
        },
      ],
    });

    const resolved = resolveMovieOttActions(poisoned);
    const netflix = resolved.find((a) => a.key === "netflix");
    const prime = resolved.find((a) => a.key === "prime");

    expect(netflix?.launch_url).toContain("netflix.com/search");
    expect(netflix?.is_direct).toBe(false);
    expect(prime?.launch_url).toBe("https://www.primevideo.com/detail/0ABC123");
    expect(prime?.is_direct).toBe(true);

    // pickPrimaryOttAction prefers verified direct non-YouTube Indian OTT
    const primary = pickPrimaryOttAction(poisoned);
    expect(primary?.key).toBe("prime");
    expect(primary?.launch_url).toBe("https://www.primevideo.com/detail/0ABC123");

    // When preferredPlatform matches an available OTT, route directly to it
    const preferredNetflix = pickPrimaryOttAction(poisoned, "Netflix");
    expect(preferredNetflix?.key).toBe("netflix");

    // When preferredPlatform is NOT available for the movie, fall back to its real OTT
    const preferredAha = pickPrimaryOttAction(poisoned, "aha");
    expect(preferredAha?.key).toBe("prime");
  });

  it("validates every launch_url in the live 1,350-movie catalog belongs to its declared OTT platform", () => {
    let checked = 0;
    for (const movie of REAL_CATALOG) {
      const actions = resolveMovieOttActions(movie);
      for (const act of actions) {
        expect(act.launch_url.startsWith("https://")).toBe(true);
        if (act.key !== "other") {
          expect(isUrlForOttPlatform(act.launch_url, act.key)).toBe(true);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });
});

describe("NLU & NLG social-link clue handling and grounded India OTT notice", () => {
  it("extracts OTT platform, language, and tropes from natural social/voice clues", () => {
    const c1 = buildLocalNluConstraints(
      "telugu inspirational comeback movie on etv win or aha under 2 hours"
    );
    expect(c1.languages).toContain("te");
    expect(c1.ottPlatforms).toEqual(expect.arrayContaining(["etvwin", "aha"]));
    expect(c1.plotTropes).toContain("inspirational_comeback");
    expect(c1.maxRuntimeMin).toBeLessThanOrEqual(120);

    const c2 = buildLocalNluConstraints("new ott drops this week on prime video");
    expect(c2.ottPlatforms).toContain("prime");
    expect(c2.plotTropes).toContain("new_ott_drops");
  });

  it("enforces verbatim Indian OTT unavailability notice in NLG replies when availableInIndia is false", () => {
    const reply = humanizeStreamingReply(
      "That classic title is a standout thriller you can stream right away.",
      {
        query: "rare global film",
        matches: [
          {
            id: 999999,
            title: "Rare Global Film",
            year: "2023",
            lang: "en",
            runtime: 112,
            genres: ["Thriller"],
            moods: ["tense"],
            director: "Test Director",
            cast: ["Actor A"],
            availableInIndia: false,
            primaryOtt: null,
            indianOtts: [],
            availabilityMessage: INDIAN_OTT_UNAVAILABLE_MSG,
            matchReason: "Title match",
            matchSource: "direct",
          },
        ],
      }
    );
    expect(reply).toContain(INDIAN_OTT_UNAVAILABLE_MSG);
  });
});

describe("Similar page millisecond response time & accuracy", () => {
  afterEach(() => {
    clearGlobalSimilarCaches();
    vi.restoreAllMocks();
  });

  it("ranks similar movies over the real 1,350-title catalog in single-digit milliseconds with strict year>=2000 & dislike gates", () => {
    const anchor =
      REAL_CATALOG.find((m) => /rrr/i.test(m.title)) || REAL_CATALOG[0];
    const blockedId = REAL_CATALOG.find((m) => m.id !== anchor.id)!.id;

    // Warm up fast index once, then measure steady-state millisecond query speed
    rankSimilarMovies(anchor, REAL_CATALOG, "all", new Set([blockedId]), 18);

    const t0 = performance.now();
    const matches = rankSimilarMovies(anchor, REAL_CATALOG, "all", new Set([blockedId]), 18);
    const elapsedMs = performance.now() - t0;

    expect(matches.length).toBeGreaterThanOrEqual(12);
    expect(elapsedMs).toBeLessThan(15);
    for (const item of matches) {
      expect(item.movie.id).not.toBe(anchor.id);
      expect(item.movie.id).not.toBe(blockedId);
      expect(Number(item.movie.year)).toBeGreaterThanOrEqual(2000);
      expect(item.movie.is_released).not.toBe(false);
    }
  });

  it("caches /api/similar global TMDB responses and serves warm hits in <5ms with deduplicated provider lookups", async () => {
    clearGlobalSimilarCaches();
    const prevKey = process.env.TMDB_API_KEY;
    process.env.TMDB_API_KEY = "test-tmdb-key";
    try {
      const anchor = REAL_CATALOG[0];

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/watch/providers")) {
          return new Response(
            JSON.stringify({
              results: {
                IN: {
                  flatrate: [{ provider_name: "Netflix" }],
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            id: anchor.id,
            title: anchor.title,
            release_date: `${anchor.year}-01-01`,
            original_language: anchor.original_language || "te",
            genres: [{ id: 28, name: "Action" }],
            credits: { cast: [], crew: [] },
            keywords: { keywords: [] },
            recommendations: {
              results: [
                {
                  id: 777001,
                  title: "Global Action Epic",
                  release_date: "2023-05-12",
                  original_language: "te",
                  genre_ids: [28, 18],
                  vote_average: 8.1,
                  vote_count: 1400,
                  poster_path: "/poster.jpg",
                  overview: "A sweeping epic of loyalty and rebellion.",
                },
              ],
            },
            similar: { results: [] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const first = await fetchGlobalSimilarMovies({
        tmdbId: anchor.id,
        mode: "all",
        limit: 12,
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      expect(Boolean(first.cached)).toBe(false);
      expect(first.items.length).toBeGreaterThan(0);
      expect(first.items[0].movie.platforms).toContain("Netflix");

      const callCountAfterFirst = fetchMock.mock.calls.length;

      const t0 = performance.now();
      const second = await fetchGlobalSimilarMovies({
        tmdbId: anchor.id,
        mode: "all",
        limit: 12,
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      const hitMs = performance.now() - t0;

      expect(second.cached).toBe(true);
      expect(hitMs).toBeLessThan(5);
      expect(fetchMock.mock.calls.length).toBe(callCountAfterFirst);
    } finally {
      if (prevKey === undefined) delete process.env.TMDB_API_KEY;
      else process.env.TMDB_API_KEY = prevKey;
    }
  });
});
