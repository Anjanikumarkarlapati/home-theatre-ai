import { describe, expect, it, vi, afterEach } from "vitest";
import { customItemToMovie, externalMovieFromCanonical } from "../lib/externalMovies";
import { ensureWatchlistContains, upsertCustomMovieItem } from "../lib/profileStore";
import { applyShareDecision } from "../lib/shareOutcome";
import {
  decideShareOutcome,
  extractAndValidateSharePayload,
  matchSharePayloadToCatalog,
  resolveShareViaPipeline,
  type CanonicalTmdbMatch,
  type ResolveSharePipelineResult,
} from "../lib/shareMatcher";
import {
  resolveSharedLinkServer,
  type GeminiInteractionsClientLike,
} from "../lib/server/sharedLinkResolver";
import type { Movie, Profile } from "../lib/types";

const originalTmdbKey = process.env.TMDB_API_KEY;
afterEach(() => {
  if (originalTmdbKey === undefined) delete process.env.TMDB_API_KEY;
  else process.env.TMDB_API_KEY = originalTmdbKey;
});

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2026",
    score: "8.0",
    bayesian_quality: 0.8,
    lang_code: "te",
    original_language: "te",
    audio_languages: ["te"],
    is_dubbed: false,
    is_released: true,
    genres: ["Drama"],
    moods: [],
    categories: [],
    platforms: [],
    overview: "",
    director: "",
    cast: "",
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

const CATALOG: Movie[] = [
  makeMovie({ id: 946025, title: "Kathal", year: "2023", lang_code: "hi", original_language: "hi" }),
  makeMovie({ id: 154913, title: "Anand", year: "2004" }),
  makeMovie({ id: 148884, title: "Shankar Dada M.B.B.S.", year: "2004" }),
  makeMovie({ id: 32740, title: "Krrish", year: "2006", lang_code: "hi", original_language: "hi" }),
  makeMovie({ id: 540189, title: "Goodachari", year: "2018" }),
  makeMovie({ id: 1504630, title: "Mysaa", year: "2026" }),
];

const byId = new Map(CATALOG.map((m) => [m.id, m]));

function canonical(overrides: Partial<CanonicalTmdbMatch> & { tmdbId: number; title: string }): CanonicalTmdbMatch {
  return {
    year: "2026",
    originalLanguage: "te",
    posterPath: "/poster.jpg",
    overview: "Overview",
    genreIds: [28, 18],
    popularity: 5,
    matchConfidence: 0.96,
    ...overrides,
  };
}

function makeShareProfile(): Profile {
  return {
    id: "primary",
    name: "Test",
    isPrimary: true,
    passwordHash: null,
    createdAt: 1,
    accountType: "guest",
    data: {
      ratings: {},
      ratingTs: {},
      likes: [],
      dislikes: [],
      ignored: [],
      watched: [],
      watchlist: [],
      customItems: [],
      pendingShares: [],
      addons: [],
      events: [],
    },
  };
}

describe("share pipeline accuracy — tier gating and external TMDB movies", () => {
  it("Dada link resolves to external TMDB Dada (2026) and never promotes Kathal/Anand", async () => {
    const tmdbDada = canonical({
      tmdbId: 1494621,
      title: "Dada",
      originalTitle: "దాదా",
      year: "2026",
      overview: "A stylish underworld don.",
      releaseDate: "2026-12-24",
      voteAverage: 0,
      voteCount: 0,
      matchConfidence: 0.99,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("resolve-shared-link")) {
        return new Response(
          JSON.stringify({
            ok: true,
            mode: "text_signals",
            source: "oembed",
            extractedText:
              "Dada Trailer | NBK | Kajal Aggarwal | Manchu Manoj | Gopichandh Malineni | Thaman",
            extractedTitles: ["Dada"],
            llmExtraction: {
              isMovieReference: true,
              primaryTitle: "Dada",
              alternativeTitles: [],
              year: "2026",
              confidence: 0.96,
            },
            canonical: tmdbDada,
            tmdbSuggestions: [tmdbDada],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ tier: "pending" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const res = await resolveShareViaPipeline({
      raw: {
        text: "Dada Trailer | NBK | Kajal Aggarwal | Manchu Manoj | Gopichandh Malineni | Thaman https://www.youtube.com/watch?v=xxscwO4JyFQ",
      },
      catalog: CATALOG,
      moviesById: byId,
      resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
      matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
      isSignedIn: false,
      crossOrigin: true,
      fetchImpl: fetchMock,
    });

    expect(res.ok).toBe(true);
    expect(res.canonical?.tmdbId).toBe(1494621);
    expect(res.externalMovie?.title).toBe("Dada");
    expect(res.externalMovie?.year).toBe("2026");
    expect(res.resolution?.candidates.some((c) => c.movie.title === "Kathal")).toBe(false);

    const decision = decideShareOutcome(res);
    expect(decision.action).toBe("add_external");
    // Decisions API is skipped because the canonical TMDB match is already strong.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("King link resolves to external King (2026) instead of catalog Anand", async () => {
    const tmdbKing = canonical({
      tmdbId: 1145110,
      title: "King",
      originalTitle: "King",
      year: "2026",
      originalLanguage: "hi",
      matchConfidence: 0.97,
    });
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          mode: "text_signals",
          extractedText:
            "KING | Official Telugu Trailer | Shah Rukh Khan | Siddharth Anand | In cinemas 24.12.26",
          extractedTitles: ["King"],
          canonical: tmdbKing,
          tmdbSuggestions: [tmdbKing],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    ) as unknown as typeof fetch;

    const res = await resolveShareViaPipeline({
      raw: {
        text: "KING | Official Telugu Trailer | Shah Rukh Khan | Siddharth Anand | In cinemas 24.12.26 https://www.youtube.com/watch?v=4sqyWSNvxKs",
      },
      catalog: CATALOG,
      moviesById: byId,
      resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
      matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
      isSignedIn: true,
      fetchImpl: fetchMock,
    });

    expect(res.externalMovie?.title).toBe("King");
    expect(res.resolution?.candidates.some((c) => c.movie.title === "Anand")).toBe(false);
    expect(decideShareOutcome(res).action).toBe("add_external");
  });

  it("recovers an external TMDB canonical from /api/share/match when the resolve response lacked it", async () => {
    const georgeCanonical = canonical({
      tmdbId: 1618208,
      title: "George Krish",
      year: "2027",
      originalLanguage: "te",
      matchConfidence: 0.962,
    });
    let resolveCalls = 0;
    let matchCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("resolve-shared-link")) {
        resolveCalls += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            mode: "text_signals",
            extractedTitles: ["George Krish"],
            canonical: null,
            tmdbSuggestions: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      matchCalls += 1;
      return new Response(
        JSON.stringify({
          tier: "pending",
          verifiedMatchId: null,
          confidence: 0.5,
          extractedTitles: ["George Krish"],
          canonical: georgeCanonical,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const res = await resolveShareViaPipeline({
      raw: {
        text: "George Krish Official Teaser | Sharwa | Manasa Varanasi | Sreenu Vaitla | Anil Sunkara https://www.youtube.com/watch?v=HCosqvY9-pk",
      },
      catalog: CATALOG,
      moviesById: byId,
      resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
      matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
      isSignedIn: true,
      fetchImpl: fetchMock,
      fallbackCandidates: () => [],
    });

    expect(resolveCalls).toBe(1);
    expect(matchCalls).toBe(1);
    expect(res.externalMovie?.title).toBe("George Krish");
    expect(decideShareOutcome(res).action).toBe("add_external");
  });

  it("never fabricates a canonical match from unverified TMDB suggestions", async () => {
    let resolveCalls = 0;
    let matchCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("resolve-shared-link")) {
        resolveCalls += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            mode: "text_signals",
            extractedTitles: ["G2 THUNDER", "G2"],
            // Server could NOT verify a canonical match — suggestions are lookalikes only.
            canonical: null,
            tmdbSuggestions: [
              { tmdbId: 1626096, title: "The Truth About G2", year: "2012", matchConfidence: 0.85 },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      matchCalls += 1;
      return new Response(
        JSON.stringify({
          tier: "pending",
          verifiedMatchId: null,
          confidence: 0.3,
          extractedTitles: ["G2 THUNDER"],
          canonical: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const res = await resolveShareViaPipeline({
      raw: { url: "https://www.youtube.com/watch?v=zE9yQVobnp4" },
      catalog: CATALOG,
      moviesById: byId,
      resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
      matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
      isSignedIn: true,
      fetchImpl: fetchMock,
      fallbackCandidates: () => [],
    });

    expect(resolveCalls).toBe(1);
    expect(matchCalls).toBe(1);
    expect(res.canonical).toBeNull();
    expect(res.externalMovie).toBeNull();
    expect(res.resolution?.topMatch).toBeNull();
    expect(res.resolution?.candidates.some((c) => c.movie.title === "The Truth About G2")).toBe(false);
    const decision = decideShareOutcome(res);
    expect(decision.action).toBe("pending");
  });

  it("wrong user clue cannot override link content even with the LLM down (quota condition)", async () => {
    process.env.TMDB_API_KEY = "test-tmdb-key";
    // Bare Mysaa trailer link + a WRONG clue "Dada". Extraction LLM rejects (simulated 429 quota).
    // Link oEmbed title "MYSAA Trailer..." is the only link content. Expected: Mysaa wins, Dada never added.
    const tmdbQueries: string[] = [];
    const platformFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.themoviedb.org")) {
        const q = (new URL(url).searchParams.get("query") || "").toLowerCase();
        tmdbQueries.push(q);
        if (q === "mysaa") {
          return new Response(
            JSON.stringify({ results: [{ id: 1504630, title: "Mysaa", release_date: "2026-12-31", original_language: "te" }] }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        if (q === "dada") {
          return new Response(
            JSON.stringify({ results: [{ id: 1494621, title: "Dada", release_date: "2026-12-24", original_language: "te" }] }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("youtube.com/oembed")) {
        return new Response(
          JSON.stringify({
            title: "MYSAA Trailer (Telugu) | Rashmika | Rawindra Pulle | UnFormula Films",
            author_name: "UnFormula Films",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("<html><head><title>YouTube</title></head></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }) as unknown as typeof fetch;

    const rejectingAi: GeminiInteractionsClientLike = {
      interactions: {
        create: vi.fn(async () => {
          throw new Error("429 Rate limit exceeded for model gemini-helium (limit: 20 requests per day on Free Tier).");
        }),
      },
    };

    // Production-parity pipeline mock: route /api/resolve-shared-link through the REAL
    // resolver with the note from the request body, and the rejecting LLM (quota condition).
    const pipelineFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("resolve-shared-link")) {
        const body = JSON.parse(String(init?.body || "{}")) as { url?: string; note?: string };
        const resolved = await resolveSharedLinkServer({
          url: body.url || "https://www.youtube.com/watch?v=NacYvYkzUs0",
          note: body.note,
          userText: "",
          fetchImpl: platformFetch,
          aiClient: rejectingAi,
          bypassCache: true,
        });
        return new Response(JSON.stringify(resolved), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ tier: "pending", verifiedMatchId: null, confidence: 0.3 }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const res = await resolveShareViaPipeline({
      raw: { url: "https://www.youtube.com/watch?v=NacYvYkzUs0" },
      extraNote: "Dada",
      catalog: [
        ...CATALOG,
        makeMovie({ id: 1494621, title: "Dada", year: "2026" }),
      ],
      moviesById: byId,
      resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
      matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
      isSignedIn: true,
      fetchImpl: pipelineFetch,
      fallbackCandidates: () => [],
    });

    // Link content must win: Mysaa in My List, Dada never added.
    expect(tmdbQueries[0]?.toLowerCase()).toBe("mysaa");
    expect(res.canonical?.tmdbId).toBe(1504630);
    expect(res.externalMovie ?? res.resolution?.topMatch?.movie?.id ?? null).not.toBe(1494621);
    const decision = decideShareOutcome(res);
    expect(decision.action).not.toBe("pending");
    if (decision.action === "add_catalog") {
      expect(decision.movie.id).toBe(1504630);
    } else if (decision.action === "add_external") {
      expect(decision.canonical.tmdbId).toBe(1504630);
    }
  });

  it("verifies a catalog TMDB hit (Mysaa) and returns add_catalog", async () => {
    const mysaa = CATALOG.find((m) => m.id === 1504630)!;
    const tmdbMysaa = canonical({
      tmdbId: 1504630,
      title: "Mysaa",
      year: "2026",
      matchConfidence: 0.963,
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("resolve-shared-link")) {
        return new Response(
          JSON.stringify({
            ok: true,
            mode: "text_signals",
            extractedTitles: ["Mysaa"],
            canonical: tmdbMysaa,
            tmdbSuggestions: [tmdbMysaa],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ tier: "auto_add", verifiedMatchId: 1504630, confidence: 0.95 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const res = await resolveShareViaPipeline({
      raw: {
        text: "Mysa Trailer | Rashmika | Rawindra Pulle https://www.youtube.com/watch?v=NacYvYkzUs0",
      },
      // Slight typo means local match is only confirm-tier, so the server TMDB canonical must verify it.
      catalog: CATALOG,
      moviesById: new Map([...byId, [mysaa.id, mysaa]]),
      resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
      matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
      isSignedIn: true,
      crossOrigin: true,
      fetchImpl: fetchMock,
    });

    expect(res.externalMovie).toBeNull();
    expect(res.resolution?.tier).toBe("auto_add");
    expect(res.resolution?.topMatch?.movie.title).toBe("Mysaa");
    expect(res.canonical?.tmdbId).toBe(1504630);
    const decision = decideShareOutcome(res);
    expect(decision.action).toBe("add_catalog");
    if (decision.action === "add_catalog") {
      expect(decision.movie.id).toBe(1504630);
    }
  });

  it("confirm tier never auto-adds and opens the confirmation path", async () => {
    const remakes = [
      makeMovie({ id: 1, title: "Dada", year: "2024", lang_code: "en", original_language: "en" }),
      makeMovie({ id: 2, title: "Dada", year: "2026", lang_code: "te", original_language: "te" }),
    ];
    const payload = {
      text: "Dada movie review https://www.youtube.com/watch?v=abc12345",
    };
    const local = matchSharePayloadToCatalog(
      // local check uses same payload validation inside pipeline
      {
        ok: true,
        url: "https://www.youtube.com/watch?v=abc12345",
        sourceHost: "www.youtube.com",
        sourcePlatform: "youtube",
        isShortFormUrl: false,
        title: "",
        clueText: "Dada movie review",
        rawText: "Dada movie review",
      },
      remakes
    );
    expect(local.tier).toBe("confirm");

    let call = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      call += 1;
      const url = String(input);
      if (url.includes("resolve-shared-link")) {
        return new Response(
          JSON.stringify({ ok: true, mode: "text_signals", extractedTitles: ["Dada"] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({ tier: "confirm", verifiedMatchId: null, confidence: 0.55 }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const res = await resolveShareViaPipeline({
      raw: payload,
      catalog: remakes,
      moviesById: new Map(remakes.map((m) => [m.id, m])),
      resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
      matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
      isSignedIn: true,
      fetchImpl: fetchMock,
    });

    expect(call).toBeGreaterThanOrEqual(1);
    expect(res.resolution?.tier).toBe("confirm");
    expect(res.externalMovie).toBeNull();
    const decision = decideShareOutcome(res);
    expect(decision.action).toBe("confirm");
  });

  it("decideShareOutcome handles reject, pending, and ambiguous auto_add safely", () => {
    const baseResolution = {
      tier: "auto_add" as const,
      extractedQuery: "Dada",
      bestConfidence: 0.96,
      topMatch: { movie: CATALOG[0], confidence: 0.96, reason: "Exact title match" },
      candidates: [{ movie: CATALOG[0], confidence: 0.96, reason: "Exact title match" }],
      payload: {
        ok: true,
        url: "https://www.youtube.com/watch?v=abc12345",
        sourceHost: "www.youtube.com",
        sourcePlatform: "youtube" as const,
        isShortFormUrl: false,
        title: "",
        clueText: "Dada",
        rawText: "Dada",
      },
    };

    // A confirm tier with candidates must NOT be treated as auto_add even if a top candidate exists.
    const confirmRes: ResolveSharePipelineResult = {
      ok: true,
      validated: baseResolution.payload,
      resolution: { ...baseResolution, tier: "confirm", bestConfidence: 0.74 },
    };
    expect(decideShareOutcome(confirmRes).action).toBe("confirm");

    // auto_add with high confidence is accepted.
    const autoRes: ResolveSharePipelineResult = {
      ok: true,
      validated: baseResolution.payload,
      resolution: baseResolution,
    };
    expect(decideShareOutcome(autoRes).action).toBe("add_catalog");

    // Pending saves the best candidate title for the inbox.
    const pendingRes: ResolveSharePipelineResult = {
      ok: true,
      validated: baseResolution.payload,
      resolution: {
        ...baseResolution,
        tier: "pending",
        bestConfidence: 0,
        topMatch: null,
        candidates: [],
        extractedQuery: "",
      },
      canonical: canonical({ tmdbId: 1494621, title: "Dada" }),
    };
    const pendingDecision = decideShareOutcome(pendingRes);
    expect(pendingDecision.action).toBe("pending");
    if (pendingDecision.action === "pending") {
      expect(pendingDecision.candidateTitle).toBe("Dada");
    }

    expect(decideShareOutcome({ ok: false, error: "No movie detected" })).toEqual({
      action: "reject",
      error: "No movie detected",
    });
  });

  it("applyShareDecision writes to My List only for add_catalog / add_external and never for confirm / pending", () => {
    const validated = extractAndValidateSharePayload({
      text: "Dada Trailer | NBK | Kajal Aggarwal https://www.youtube.com/watch?v=xxscwO4JyFQ",
    });
    const catalogMovie = CATALOG.find((m) => m.id === 1504630)!;
    const tmdbDada = canonical({
      tmdbId: 1494621,
      title: "Dada",
      year: "2026",
      overview: "A stylish underworld don.",
      posterPath: "/dada.jpg",
    });

    const catalogApplied = applyShareDecision(
      makeShareProfile(),
      {
        action: "add_catalog",
        movie: catalogMovie,
        candidate: { movie: catalogMovie, confidence: 0.96, reason: "Exact title match" },
      },
      validated,
      { nowMs: 1_700_000_000_000 }
    );
    expect(catalogApplied.kind).toBe("added");
    if (catalogApplied.kind === "added") {
      expect(catalogApplied.source).toBe("catalog");
      expect(catalogApplied.profile.data.watchlist).toEqual([1504630]);
      expect(catalogApplied.profile.data.customItems).toHaveLength(0);
    }

    const externalApplied = applyShareDecision(
      makeShareProfile(),
      { action: "add_external", canonical: tmdbDada, movie: customItemToMovie(externalMovieFromCanonical(tmdbDada).item) },
      validated,
      { nowMs: 1_700_000_000_000 }
    );
    expect(externalApplied.kind).toBe("added");
    if (externalApplied.kind === "added") {
      expect(externalApplied.source).toBe("tmdb");
      expect(externalApplied.movie.title).toBe("Dada");
      expect(externalApplied.profile.data.watchlist).toEqual([1494621]);
      expect(externalApplied.profile.data.customItems[0]?.source).toBe("social_share_tmdb");
      expect(externalApplied.profile.data.customItems[0]?.poster_url).toContain("/dada.jpg");
    }

    const confirmApplied = applyShareDecision(
      makeShareProfile(),
      {
        action: "confirm",
        resolution: {
          tier: "confirm",
          extractedQuery: "Dada",
          bestConfidence: 0.74,
          topMatch: null,
          candidates: [],
          payload: validated,
        },
      },
      validated
    );
    expect(confirmApplied.kind).toBe("confirm");
    expect(confirmApplied.profile.data.watchlist).toEqual([]);
    expect(confirmApplied.profile.data.pendingShares).toHaveLength(0);

    const pendingApplied = applyShareDecision(
      makeShareProfile(),
      { action: "pending", candidateTitle: "Dada" },
      validated,
      { noteText: "TMDB identified Dada (2026) but it is not in catalog" }
    );
    expect(pendingApplied.kind).toBe("pending");
    expect(pendingApplied.profile.data.watchlist).toEqual([]);
    expect(pendingApplied.profile.data.pendingShares).toHaveLength(1);
    expect(pendingApplied.profile.data.pendingShares?.[0]?.extractedCandidate).toBe("Dada");
    expect(pendingApplied.profile.data.pendingShares?.[0]?.note).toContain("Dada (2026)");
  });

  it("persists external TMDB movies into My List and converts them back to renderable Movie records", () => {
    const tmdbDada = canonical({
      tmdbId: 1494621,
      title: "Dada",
      year: "2026",
      overview: "A stylish underworld don.",
      posterPath: "/dada.jpg",
      genreIds: [28, 18],
      releaseDate: "2026-12-24",
      voteAverage: 7.4,
      voteCount: 120,
    });
    const { item, movie } = externalMovieFromCanonical(
      tmdbDada,
      "https://www.youtube.com/watch?v=xxscwO4JyFQ",
      1_700_000_000_000
    );
    expect(item.source).toBe("social_share_tmdb");
    expect(item.id).toBe(1494621);
    expect(item.poster_url).toBe("https://image.tmdb.org/t/p/w500/dada.jpg");
    expect(movie.title).toBe("Dada");
    expect(movie.year).toBe("2026");
    expect(movie.genres).toEqual(["Action", "Drama"]);
    expect(movie.poster_url).toContain("image.tmdb.org");

    let profile = makeShareProfile();
    profile = upsertCustomMovieItem(profile, item);
    const { profile: withWatch, added } = ensureWatchlistContains(profile, movie.id, 1_700_000_000_001, {
      source: "social_share_tmdb",
    });
    expect(added).toBe(true);
    expect(withWatch.data.watchlist).toEqual([1494621]);
    expect(withWatch.data.customItems[0]?.source).toBe("social_share_tmdb");
    const resolved = customItemToMovie(withWatch.data.customItems[0]!);
    expect(resolved.id).toBe(1494621);
    expect(resolved.original_language).toBe("te");
  });
});
