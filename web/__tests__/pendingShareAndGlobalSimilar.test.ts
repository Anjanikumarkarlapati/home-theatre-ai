import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rankSimilarMovies } from "@/lib/similarMovies";
import {
  clearGlobalSimilarCaches,
  fetchGlobalSimilarMovies,
  searchGlobalTmdbMovies,
} from "@/lib/server/globalSimilarService";
import {
  clearShortcodeCache,
  resolveSharedLinkServer,
} from "@/lib/server/sharedLinkResolver";
import type { Movie } from "@/lib/types";

const makeMovie = (overrides: Partial<Movie>): Movie => ({
  id: 1,
  title: "Movie",
  year: "2023",
  is_released: true,
  score: "8.0",
  bayesian_quality: 0.8,
  lang_code: "en",
  genres: ["Thriller", "Crime"],
  moods: ["dark", "thriller"],
  categories: [],
  platforms: ["Netflix"],
  actions: [],
  social: {},
  classifier: {},
  ...overrides,
});

describe("Bare Instagram Reel Auto-Resolution & Zero-Friction Pending Inbox", () => {
  afterEach(() => {
    clearShortcodeCache();
    vi.restoreAllMocks();
  });

  it("extracts caption from Instagram public /embed/captioned/ fallback when primary /reel/ HTML is gated", async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/embed/captioned/")) {
        const html = `<html><head><title>Instagram</title></head><body>
          <div class="Caption">Watch Salaar: Part 1 - Ceasefire climax fight scene #Prabhas #TeluguMovie</div>
        </body></html>`;
        return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
      }
      if (url.includes("instagram.com/reel/DS21khIigp-")) {
        return new Response("<html><head><title>Login • Instagram</title></head></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return new Response("", { status: 404 });
    };

    const aiClient = {
      interactions: {
        create: vi.fn(async () => ({
          output_text: JSON.stringify({
            isMovieReference: true,
            primaryTitle: "Salaar: Part 1 - Ceasefire",
            alternativeTitles: ["Salaar"],
            year: "2023",
            language: "Telugu",
            castHints: ["Prabhas"],
            confidence: 0.94,
            evidence: "Caption explicitly names Salaar: Part 1 - Ceasefire",
          }),
        })),
      },
    };

    const res = await resolveSharedLinkServer({
      url: "https://www.instagram.com/reel/DS21khIigp-/",
      userText: "",
      fetchImpl: fakeFetch,
      aiClient,
      bypassCache: true,
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe("text_signals");
    expect(res.extractedText).toContain("Salaar");
  });

  it("runs open-web mirror grounding even when Instagram returns NO thumbnail and NO OG caption", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response("<html><head><title>Instagram</title></head></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });

    const aiClient = {
      interactions: {
        create: vi.fn(async () => ({
          output_text: JSON.stringify({
            movie_title: "Kalki 2898 AD",
            year: "2024",
            evidence: "Public movie-edit discussion referencing shortcode DS21khIigp-",
          }),
        })),
      },
    };

    const res = await resolveSharedLinkServer({
      url: "https://www.instagram.com/reel/DS21khIigp-/",
      userText: "",
      fetchImpl: fakeFetch,
      aiClient,
      enableWebMirrorGrounding: true,
      bypassCache: true,
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe("text_signals");
    expect(res.source).toBe("web_mirror_grounding");
    expect(res.extractedTitles).toContain("Kalki 2898 AD");
    expect(res.requiresConfirmation).toBe(true);
  });

  it("exposes one-tap Listen to Reel, Auto-Identify AI, and Speak Hint in PendingShareInbox with screenshots tucked as secondary", () => {
    const inboxSrc = readFileSync(
      resolve(__dirname, "../components/PendingShareInbox.tsx"),
      "utf-8"
    );
    expect(inboxSrc).toContain("Listen to Reel");
    expect(inboxSrc).toContain("Auto-Identify AI");
    expect(inboxSrc).toContain("Speak Hint");
    expect(inboxSrc).toContain("Open Reel");
    expect(inboxSrc).toContain("Type or screenshot instead");
    expect(inboxSrc).toContain('mode: "audio_listen"');
  });
});

describe("Similar Page Predictions & Global Non-India-OTT Recommendations", () => {
  const originalTmdbKey = process.env.TMDB_API_KEY;

  afterEach(() => {
    clearGlobalSimilarCaches();
    if (originalTmdbKey === undefined) {
      delete process.env.TMDB_API_KEY;
    } else {
      process.env.TMDB_API_KEY = originalTmdbKey;
    }
    vi.restoreAllMocks();
  });

  it("never penalizes movies unavailable on Indian OTT in local rankSimilarMovies and computes calibrated matchPct", () => {
    const anchor = makeMovie({
      id: 900,
      title: "Prisoners",
      year: "2013",
      genres: ["Crime", "Thriller", "Mystery"],
      moods: ["dark", "intense"],
      director: "Denis Villeneuve",
      runtime: 153,
    });

    const nonIndiaStrongMatch = makeMovie({
      id: 901,
      title: "Memories of Murder (Global)",
      year: "2003",
      genres: ["Crime", "Thriller", "Mystery"],
      moods: ["dark", "intense"],
      director: "Denis Villeneuve",
      runtime: 145,
      platforms: [],
      is_ott_available: false,
      bayesian_quality: 0.85,
    });

    const indiaWeakerMatch = makeMovie({
      id: 902,
      title: "Average India OTT Thriller",
      year: "2019",
      genres: ["Thriller"],
      moods: ["intense"],
      director: "Other Filmmaker",
      runtime: 110,
      platforms: ["Netflix", "Prime Video"],
      is_ott_available: true,
      bayesian_quality: 0.72,
    });

    const ranked = rankSimilarMovies(anchor, [anchor, indiaWeakerMatch, nonIndiaStrongMatch], "all", undefined, 5, {
      languageScope: "all",
    });

    expect(ranked).toHaveLength(2);
    expect(ranked[0].movie.id).toBe(901);
    expect(ranked[0].indiaAvailable).toBe(false);
    expect(ranked[0].matchPct).toBeGreaterThanOrEqual(80);
    expect(ranked[1].indiaAvailable).toBe(true);
  });

  it("fetches global TMDB similar & franchise movies including titles unavailable on Indian OTT while enforcing year >= 2000 and is_released", async () => {
    process.env.TMDB_API_KEY = "test-tmdb-key";

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/movie/157336?")) {
        return new Response(
          JSON.stringify({
            id: 157336,
            title: "Interstellar",
            release_date: "2014-11-05",
            original_language: "en",
            genres: [
              { id: 878, name: "Sci-Fi" },
              { id: 18, name: "Drama" },
            ],
            credits: {
              crew: [{ id: 525, name: "Christopher Nolan", job: "Director" }],
              cast: [{ id: 10297, name: "Matthew McConaughey", order: 0 }],
            },
            recommendations: {
              results: [
                {
                  id: 329865,
                  title: "Arrival",
                  release_date: "2016-11-10",
                  original_language: "en",
                  genre_ids: [878, 18],
                  vote_average: 7.6,
                  vote_count: 17000,
                  poster_path: "/arrival.jpg",
                  overview: "A linguist communicates with extraterrestrial visitors.",
                },
                {
                  id: 999111,
                  title: "1995 Old Film Should Be Filtered",
                  release_date: "1995-05-01",
                  original_language: "en",
                  genre_ids: [878],
                  vote_average: 8.5,
                  vote_count: 5000,
                },
                {
                  id: 999222,
                  title: "Future Unreleased Film",
                  release_date: "2099-01-01",
                  original_language: "en",
                  genre_ids: [878],
                  vote_average: 8.0,
                  vote_count: 500,
                },
              ],
            },
            similar: {
              results: [
                {
                  id: 329865,
                  title: "Arrival",
                  release_date: "2016-11-10",
                  original_language: "en",
                  genre_ids: [878, 18],
                  vote_average: 7.6,
                  vote_count: 17000,
                  poster_path: "/arrival.jpg",
                },
                {
                  id: 601234,
                  title: "Solaris Korean Indie (Not in India)",
                  release_date: "2021-08-12",
                  original_language: "ko",
                  genre_ids: [878, 18],
                  vote_average: 7.9,
                  vote_count: 420,
                  poster_path: "/korean_scifi.jpg",
                  overview: "An acclaimed Korean sci-fi drama not licensed on Indian OTT.",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/movie/329865/watch/providers")) {
        return new Response(
          JSON.stringify({
            results: {
              IN: { flatrate: [{ provider_name: "Netflix" }] },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/movie/601234/watch/providers")) {
        // Explicitly unavailable in India
        return new Response(JSON.stringify({ results: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ results: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const res = await fetchGlobalSimilarMovies({
      tmdbId: 157336,
      mode: "all",
      limit: 10,
      fetchImpl: fakeFetch,
    });

    expect(res.ok).toBe(true);
    expect(res.globalEnabled).toBe(true);
    const ids = res.items.map((x) => x.movie.id);
    // Arrival (India OTT) and Solaris Korean Indie (NOT in India) are BOTH returned
    expect(ids).toContain(329865);
    expect(ids).toContain(601234);
    // Pre-2000 and future unreleased movies are strictly excluded
    expect(ids).not.toContain(999111);
    expect(ids).not.toContain(999222);

    const arrival = res.items.find((x) => x.movie.id === 329865)!;
    expect(arrival.indiaAvailable).toBe(true);
    expect(arrival.movie.platforms).toEqual(["Netflix"]);

    const koreanIndie = res.items.find((x) => x.movie.id === 601234)!;
    expect(koreanIndie.indiaAvailable).toBe(false);
    expect(koreanIndie.movie.platforms).toEqual([]);
    expect(koreanIndie.matchPct).toBeGreaterThanOrEqual(62);
  });

  it("degrades gracefully without TMDB_API_KEY", async () => {
    delete process.env.TMDB_API_KEY;
    const sim = await fetchGlobalSimilarMovies({ tmdbId: 157336 });
    expect(sim).toEqual({ ok: true, globalEnabled: false, items: [] });

    const search = await searchGlobalTmdbMovies({ query: "Oldboy" });
    expect(search).toEqual({ ok: true, globalEnabled: false, movies: [] });
  });
});
