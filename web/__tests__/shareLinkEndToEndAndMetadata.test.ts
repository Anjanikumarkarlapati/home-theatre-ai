import { describe, expect, it } from "vitest";
import {
  buildMovieShareUrl,
  buildSharedMovieMetadataSummary,
  parseMovieShareFromSearch,
} from "@/lib/movieShareLink";
import {
  extractAndValidateSharePayload,
  resolveShareViaPipeline,
} from "@/lib/shareMatcher";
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

describe("End-to-end bidirectional movie link sharing, dynamic OG metadata & CSRF header parity", () => {
  it("round-trips compact truncation-proof ?movie= URLs AND legacy ?rec= URLs with formatted language/runtime/OTT metadata", () => {
    const compactUrl = buildMovieShareUrl(
      sampleMovie,
      "Anjani కుమార్",
      "https://home-theatre-ai.vercel.app/",
      { compact: true }
    );
    expect(compactUrl.length).toBeLessThan(260);
    const parsedCompact = parseMovieShareFromSearch(compactUrl);
    expect(parsedCompact?.id).toBe(834654);
    expect(parsedCompact?.from).toBe("Anjani కుమార్");
    expect(parsedCompact?.title).toBe("Ante... Sundaraniki!");

    const legacyUrl = buildMovieShareUrl(
      sampleMovie,
      "Anjani కుమార్",
      "https://home-theatre-ai.vercel.app/"
    );
    const parsedLegacy = parseMovieShareFromSearch(legacyUrl);
    expect(parsedLegacy?.id).toBe(834654);
    expect(parsedLegacy?.title).toBe("Ante... Sundaraniki!");

    const meta = buildSharedMovieMetadataSummary(sampleMovie, "Anjani");
    expect(meta.languageLabel).toBe("Telugu");
    expect(meta.runtimeLabel).toBe("2h 56m");
    expect(meta.ogImage).toBe("https://image.tmdb.org/t/p/w780/sample-bg.jpg");
    expect(meta.ottLabel).toBe("Streaming on Netflix");
  });

  it("resolves pasted CineQ share links in 0ms, accepts public OTT hosts, and sends X-Requested-With on server calls", async () => {
    const cineqUrl = buildMovieShareUrl(sampleMovie, "Priya", "https://home-theatre-ai.vercel.app/", {
      compact: true,
    });
    const validatedCineq = extractAndValidateSharePayload({ text: `Watch this! ${cineqUrl}` });
    expect(validatedCineq.ok).toBe(true);
    expect(validatedCineq.sourcePlatform).toBe("cineq");

    const validatedOtt = extractAndValidateSharePayload({
      url: "https://www.jiohotstar.com/in/movies/drishyam/123456",
    });
    expect(validatedOtt.ok).toBe(true);
    expect(validatedOtt.sourcePlatform).toBe("ott");

    let fetchCalled = false;
    const cineqResolved = await resolveShareViaPipeline({
      raw: { text: cineqUrl },
      catalog: [sampleMovie],
      moviesById: new Map([[sampleMovie.id, sampleMovie]]),
      resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
      matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
      isSignedIn: true,
      crossOrigin: false,
      fallbackCandidates: () => [],
      fetchImpl: (async () => {
        fetchCalled = true;
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });
    expect(fetchCalled).toBe(false);
    expect(cineqResolved.ok).toBe(true);
    expect(cineqResolved.resolution?.tier).toBe("auto_add");
    expect(cineqResolved.resolution?.topMatch?.movie.id).toBe(834654);

    const seenHeaders: Array<Record<string, string>> = [];
    const igResolved = await resolveShareViaPipeline({
      raw: { text: "https://www.instagram.com/reel/C9abc123/" },
      catalog: [sampleMovie],
      moviesById: new Map([[sampleMovie.id, sampleMovie]]),
      resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
      matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
      isSignedIn: true,
      crossOrigin: false,
      fallbackCandidates: () => [],
      fetchImpl: (async (_u, init) => {
        seenHeaders.push((init?.headers || {}) as Record<string, string>);
        return new Response(JSON.stringify({ ok: true, mode: "pending", tier: "pending" }), {
          status: 200,
        });
      }) as typeof fetch,
    });
    expect(igResolved.validated?.ok).toBe(true);
    expect(seenHeaders[0]?.["X-Requested-With"]).toBe("HomeTheatreAI");
  });
});
