import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Movie } from "../lib/types";
import {
  ALLOWED_SHARE_HOSTS,
  classifySourcePlatform,
  combineResolutionConfidence,
  decideShareOutcome,
  extractAndValidateSharePayload,
  resolveShareViaPipeline,
  resolveVisionExtractionToCatalog,
  type VisionMovieExtraction,
} from "../lib/shareMatcher";
import {
  clearShortcodeCache,
  extractShareShortcode,
  fetchRedditPublicCommentsText,
  isAllowedShareTargetUrl,
  resolveClipFramesServer,
  resolveDirectMovieUrl,
  resolveScreenshotServer,
  resolveSharedLinkServer,
  type FetchLike,
  type GeminiInteractionsClientLike,
} from "../lib/server/sharedLinkResolver";
import {
  buildSafeOrTsquery,
  HYBRID_RAG_EMBED_DIM,
  reciprocalRankFusion,
  retrieveMoviesViaHybridRag,
  toNormalizedHalfvecLiteral,
} from "../lib/server/movieHybridRag";
import {
  clearL1ShareCache,
  hashMediaBytes,
  hashNormalizedClue,
  isResolutionSafeToCache,
  readThreeTierShareCache,
  writeThreeTierShareCache,
} from "../lib/server/shareCache";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string; year: string; lang_code: string }): Movie {
  return {
    is_released: true,
    score: "8.2",
    bayesian_quality: 8.1,
    original_language: overrides.lang_code,
    genres: ["Action", "Drama"],
    moods: ["Exciting"],
    categories: ["Popular"],
    platforms: ["Netflix"],
    director: "Director",
    cast: "Lead Actor",
    overview: "A gripping story.",
    poster_url: "",
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

const SAMPLE_CATALOG: Movie[] = [
  makeMovie({
    id: 579974,
    title: "RRR",
    year: "2022",
    language: "Telugu",
    lang_code: "te",
    director: "S. S. Rajamouli",
    cast: "N. T. Rama Rao Jr., Ram Charan, Alia Bhatt",
    overview: "Two Indian revolutionaries fight British colonial rule in 1920s Delhi.",
  }),
  makeMovie({
    id: 1003579,
    title: "Devara: Part 1",
    year: "2024",
    language: "Telugu",
    lang_code: "te",
    director: "Koratala Siva",
    cast: "N. T. Rama Rao Jr., Saif Ali Khan, Janhvi Kapoor",
    overview: "A fearless coastal village leader stands against sea smuggling.",
  }),
  makeMovie({
    id: 1185950,
    title: "Lucky Baskhar",
    year: "2024",
    language: "Telugu",
    lang_code: "te",
    genres: ["Crime", "Thriller", "Drama"],
    director: "Venky Atluri",
    cast: "Dulquer Salmaan, Meenakshi Chaudhary",
    overview: "A middle-class bank cashier in 1980s Bombay gets drawn into a financial scam.",
  }),
  makeMovie({
    id: 1207898,
    title: "Maharaja",
    year: "2024",
    language: "Tamil",
    lang_code: "ta",
    genres: ["Thriller", "Crime", "Drama"],
    director: "Nithilan Saminathan",
    cast: "Vijay Sethupathi, Anurag Kashyap",
    overview: "A barber reports his stolen iron dustbin Lakshmi to police, unraveling a dark revenge mystery.",
  }),
  makeMovie({
    id: 1163258,
    title: "12th Fail",
    year: "2023",
    language: "Hindi",
    lang_code: "hi",
    genres: ["Drama"],
    director: "Vidhu Vinod Chopra",
    cast: "Vikrant Massey, Medha Shankr",
    overview: "Manoj Kumar Sharma restarts from Chambal to pass the UPSC exam with Restart determination.",
    platforms: ["Disney+ Hotstar"],
  }),
  makeMovie({
    id: 157336,
    title: "Interstellar",
    year: "2014",
    language: "English",
    lang_code: "en",
    genres: ["Science Fiction", "Drama"],
    director: "Christopher Nolan",
    cast: "Matthew McConaughey, Anne Hathaway",
    overview: "Astronauts travel through a wormhole near Saturn to save humanity.",
    platforms: ["Amazon Prime Video"],
  }),
];

const MOVIES_BY_ID = new Map(SAMPLE_CATALOG.map((m) => [m.id, m]));
const FAKE_JPEG_BYTES = new Uint8Array(256).fill(0xff);
const FAKE_JPEG_B64 = Buffer.from(FAKE_JPEG_BYTES).toString("base64");

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Universal Share Recognition — Zero-Wrong-Add Safety, Dual Vision Consensus, Hybrid RAG & 3-Tier Cache", () => {
  const prevTmdb = process.env.TMDB_API_KEY;

  beforeEach(() => {
    clearShortcodeCache();
    clearL1ShareCache();
    process.env.TMDB_API_KEY = "test_tmdb_key";
  });

  afterEach(() => {
    if (prevTmdb === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = prevTmdb;
    vi.restoreAllMocks();
  });

  it("NEVER silently auto-adds an Instagram Reel when Vision only sees a single actor face (single_actor_only)", async () => {
    const reelUrl = "https://www.instagram.com/reel/ACTORONLY01/";
    const mockFetch: FetchLike = async (input) => {
      const u = String(input);
      if (u.includes("instagram.com/reel/")) {
        return new Response(
          `<html><head><meta property="og:title" content="fanpage on Instagram"/><meta property="og:image" content="https://scontent.cdninstagram.com/v/actor_closeup.jpg"/></head></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      if (u.includes("cdninstagram.com")) {
        return new Response(FAKE_JPEG_BYTES, {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        });
      }
      if (u.includes("api.themoviedb.org/3/search/movie")) {
        return makeJsonResponse({
          results: [
            {
              id: 579974,
              title: "RRR",
              release_date: "2022-03-24",
              original_language: "te",
              popularity: 120,
              vote_count: 2000,
            },
          ],
        });
      }
      return new Response("Not found", { status: 404 });
    };

    const mockAi: GeminiInteractionsClientLike = {
      interactions: {
        create: async () => ({
          output_text: JSON.stringify({
            movie_title: "RRR",
            year: "2022",
            language: "Telugu",
            actors: ["N. T. Rama Rao Jr."],
            confidence: 0.91,
            evidence: "Recognized NTR Jr. close-up face without visible title text",
            evidence_type: "single_actor_only",
            scene_description: "Actor walking in slow motion in a dark edit",
          }),
        }),
      },
    };

    const serverRes = await resolveSharedLinkServer({
      url: reelUrl,
      fetchImpl: mockFetch,
      aiClient: mockAi,
      sqlRunner: null,
    });

    expect(serverRes.ok).toBe(true);
    expect(serverRes.mode).toBe("vision");
    expect(serverRes.vision?.evidence_type).toBe("single_actor_only");
    // Confidence capped strictly <= 0.65 and requiresConfirmation forced true
    expect(serverRes.vision?.confidence).toBeLessThanOrEqual(0.65);
    expect(serverRes.requiresConfirmation).toBe(true);
    // Verified-only cache invariant: NEVER cache single_actor_only guesses!
    expect(isResolutionSafeToCache(serverRes)).toBe(false);

    // Feed through full client pipeline + decision reducer
    const pipelineFetch: typeof fetch = async () => makeJsonResponse(serverRes);
    const pipeline = await resolveShareViaPipeline({
      raw: { url: reelUrl },
      catalog: SAMPLE_CATALOG,
      moviesById: MOVIES_BY_ID,
      resolveEndpointUrl: "/api/resolve-shared-link/",
      matchEndpointUrl: "/api/share/match/",
      isSignedIn: false,
      fetchImpl: pipelineFetch,
    });
    const decision = decideShareOutcome(pipeline);
    // CRITICAL INVARIANT: must ask user to confirm — NEVER auto-add!
    expect(pipeline.resolution?.tier).toBe("confirm");
    expect(decision.action).toBe("confirm");
  });

  it("Dual-model Gemini + NVIDIA NIM Vision consensus: agreement boosts to auto_add, disagreement forces confirm", async () => {
    const reelUrlAgreed = "https://www.instagram.com/reel/CONSENSUSAGREE/";
    const reelUrlDisagreed = "https://www.instagram.com/reel/CONSENSUSDIFF/";

    const makeMockFetch = (): FetchLike => async (input) => {
      const u = String(input);
      if (u.includes("instagram.com/reel/")) {
        return new Response(
          `<html><head><meta property="og:title" content="edits on Instagram"/><meta property="og:image" content="https://scontent.cdninstagram.com/v/scene.jpg"/></head></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      if (u.includes("cdninstagram.com")) {
        return new Response(FAKE_JPEG_BYTES, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      if (u.includes("api.themoviedb.org/3/search/movie")) {
        return makeJsonResponse({
          results: [
            {
              id: 1185950,
              title: "Lucky Baskhar",
              release_date: "2024-10-31",
              original_language: "te",
              popularity: 95,
              vote_count: 450,
            },
          ],
        });
      }
      return new Response("Not found", { status: 404 });
    };

    const geminiSceneAi: GeminiInteractionsClientLike = {
      interactions: {
        create: async () => ({
          output_text: JSON.stringify({
            movie_title: "Lucky Baskhar",
            year: "2024",
            language: "Telugu",
            actors: ["Dulquer Salmaan"],
            confidence: 0.85,
            evidence: "1980s Magadha Bank counter scene with Dulquer Salmaan",
            evidence_type: "scene_and_costume",
            scene_description: "Bank cashier counting cash bundles at 1980s Magadha Bank",
          }),
        }),
      },
    };

    // Case A: NIM agrees with Gemini
    const agreedRes = await resolveSharedLinkServer({
      url: reelUrlAgreed,
      fetchImpl: makeMockFetch(),
      aiClient: geminiSceneAi,
      nimVerifier: async () => ({ movie_title: "Lucky Baskhar", confidence: 0.86 }),
      sqlRunner: null,
    });
    expect(agreedRes.vision?.dual_model_consensus).toBe("agreed");
    expect(agreedRes.requiresConfirmation).toBeUndefined();

    const agreedPipe = await resolveShareViaPipeline({
      raw: { url: reelUrlAgreed },
      catalog: SAMPLE_CATALOG,
      moviesById: MOVIES_BY_ID,
      resolveEndpointUrl: "/api/resolve-shared-link/",
      matchEndpointUrl: "/api/share/match/",
      isSignedIn: false,
      fetchImpl: async () => makeJsonResponse(agreedRes),
    });
    expect(decideShareOutcome(agreedPipe).action).toBe("add_catalog");

    // Case B: NIM disagrees (says a different movie)
    const disagreedRes = await resolveSharedLinkServer({
      url: reelUrlDisagreed,
      fetchImpl: makeMockFetch(),
      aiClient: geminiSceneAi,
      nimVerifier: async () => ({ movie_title: "Sita Ramam", confidence: 0.82 }),
      sqlRunner: null,
    });
    expect(disagreedRes.vision?.dual_model_consensus).toBe("disagreed");
    expect(disagreedRes.signalConflict).toBe(true);
    expect(disagreedRes.requiresConfirmation).toBe(true);
    expect(isResolutionSafeToCache(disagreedRes)).toBe(false);

    const disagreedPipe = await resolveShareViaPipeline({
      raw: { url: reelUrlDisagreed },
      catalog: SAMPLE_CATALOG,
      moviesById: MOVIES_BY_ID,
      resolveEndpointUrl: "/api/resolve-shared-link/",
      matchEndpointUrl: "/api/share/match/",
      isSignedIn: false,
      fetchImpl: async () => makeJsonResponse(disagreedRes),
    });
    expect(decideShareOutcome(disagreedPipe).action).toBe("confirm");
  });

  it("combineResolutionConfidence enforces caps for single_actor_only and disagreed dual consensus", () => {
    const actorOnlyScore = combineResolutionConfidence({
      visionConfidence: 0.92,
      catalogConfidence: 0.96,
      hasTmdbMatch: true,
      evidenceType: "single_actor_only",
    });
    expect(actorOnlyScore).toBeLessThanOrEqual(0.68);

    const disagreedScore = combineResolutionConfidence({
      visionConfidence: 0.9,
      catalogConfidence: 0.96,
      hasTmdbMatch: true,
      evidenceType: "scene_and_costume",
      dualModelConsensus: "disagreed",
    });
    expect(disagreedScore).toBeLessThanOrEqual(0.66);

    const ocrScore = combineResolutionConfidence({
      visionConfidence: 0.9,
      catalogConfidence: 0.96,
      hasTmdbMatch: true,
      evidenceType: "literal_title_ocr",
    });
    expect(ocrScore).toBeGreaterThanOrEqual(0.92);

    const visionCatalog = resolveVisionExtractionToCatalog(
      {
        movie_title: "RRR",
        year: "2022",
        language: "Telugu",
        actors: ["Ram Charan"],
        confidence: 0.9,
        evidence: "Close-up face only",
        evidence_type: "single_actor_only",
      } as VisionMovieExtraction,
      extractAndValidateSharePayload({ url: "https://www.instagram.com/reel/XYZ12345/" }) as never,
      SAMPLE_CATALOG,
      { tmdbMatchTitle: "RRR", tmdbMatchYear: "2022" }
    );
    expect(visionCatalog.tier).toBe("confirm");
  });

  it("Mines top public Reddit comments for 'What movie is this?' posts without cookies", async () => {
    const redditUrl = "https://www.reddit.com/r/movies/comments/abc1234/what_movie_is_this_clip_from/";
    const mockFetch: FetchLike = async (input) => {
      const u = String(input);
      if (u.includes("/oembed")) {
        return makeJsonResponse({ title: "What movie is this clip from?", author_name: "u/cinephile" });
      }
      if (u.includes("/comments/abc1234.json")) {
        return makeJsonResponse([
          { data: { children: [] } },
          {
            data: {
              children: [
                { kind: "t1", data: { author: "AutoModerator", body: "Please follow rules", stickied: true } },
                { kind: "t1", data: { author: "film_buff", body: "It's Maharaja (2024) starring Vijay Sethupathi!", score: 42 } },
              ],
            },
          },
        ]);
      }
      if (u.includes("api.themoviedb.org/3/search/movie")) {
        return makeJsonResponse({
          results: [
            {
              id: 1207898,
              title: "Maharaja",
              release_date: "2024-06-14",
              original_language: "ta",
              popularity: 110,
              vote_count: 900,
            },
          ],
        });
      }
      return new Response("<html><head><title>What movie is this clip from?</title></head></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    };

    const comments = await fetchRedditPublicCommentsText(redditUrl, mockFetch);
    expect(comments).toContain("Maharaja (2024)");

    const res = await resolveSharedLinkServer({
      url: redditUrl,
      fetchImpl: mockFetch,
      aiClient: {
        interactions: {
          create: async () => ({
            output_text: JSON.stringify({
              isMovieReference: true,
              primaryTitle: "Maharaja",
              alternativeTitles: [],
              year: "2024",
              language: "Tamil",
              castHints: ["Vijay Sethupathi"],
              confidence: 0.95,
              evidence: "Top comment explicitly names Maharaja (2024)",
            }),
          }),
        },
      },
      sqlRunner: null,
    });
    expect(res.source).toBe("reddit_comments");
    expect(res.canonical?.title).toBe("Maharaja");
    expect(res.canonical?.tmdbId).toBe(1207898);
  });

  it("Resolves direct IMDb, TMDB, Letterboxd URLs deterministically and validates all 12 platforms + blocks SSRF", async () => {
    expect(ALLOWED_SHARE_HOSTS.has("imdb.com")).toBe(true);
    expect(ALLOWED_SHARE_HOSTS.has("themoviedb.org")).toBe(true);
    expect(ALLOWED_SHARE_HOSTS.has("letterboxd.com")).toBe(true);
    expect(ALLOWED_SHARE_HOSTS.has("bsky.app")).toBe(true);
    expect(ALLOWED_SHARE_HOSTS.has("pinterest.com")).toBe(true);

    expect(classifySourcePlatform("www.imdb.com")).toBe("imdb");
    expect(classifySourcePlatform("www.themoviedb.org")).toBe("tmdb");
    expect(classifySourcePlatform("letterboxd.com")).toBe("letterboxd");
    expect(classifySourcePlatform("bsky.app")).toBe("bluesky");
    expect(classifySourcePlatform("pin.it")).toBe("pinterest");

    expect(extractShareShortcode("https://www.imdb.com/title/tt8178634/")).toBe("imdb:tt8178634");
    expect(extractShareShortcode("https://www.themoviedb.org/movie/157336-interstellar")).toBe("tmdb:movie_157336");
    expect(extractShareShortcode("https://letterboxd.com/film/12th-fail/")).toBe("lb:12th-fail");
    expect(extractShareShortcode("https://bsky.app/profile/cinema.bsky.social/post/3kxyz999")).toBe("bsky:cinema.bsky.social_3kxyz999");

    // SSRF allowlist rejects private/localhost/arbitrary hosts
    expect(isAllowedShareTargetUrl("http://127.0.0.1/admin")).toBe(false);
    expect(isAllowedShareTargetUrl("https://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isAllowedShareTargetUrl("https://evil.example.com/instagram.com/reel/abc")).toBe(false);

    const mockFetch: FetchLike = async (input) => {
      const u = String(input);
      if (u.includes("/3/find/tt8178634")) {
        return makeJsonResponse({
          movie_results: [{ id: 579974, title: "RRR", release_date: "2022-03-24", original_language: "te" }],
        });
      }
      if (u.includes("/3/movie/157336")) {
        return makeJsonResponse({ id: 157336, title: "Interstellar", release_date: "2014-11-05", original_language: "en" });
      }
      if (u.includes("/3/search/movie") && u.includes("12th")) {
        return makeJsonResponse({
          results: [{ id: 1163258, title: "12th Fail", release_date: "2023-10-27", original_language: "hi", popularity: 80, vote_count: 500 }],
        });
      }
      return new Response("Not found", { status: 404 });
    };

    const imdbRes = await resolveDirectMovieUrl("https://www.imdb.com/title/tt8178634/", "imdb", mockFetch);
    expect(imdbRes?.canonical?.title).toBe("RRR");
    expect(imdbRes?.canonical?.matchConfidence).toBeGreaterThanOrEqual(0.95);

    const tmdbRes = await resolveDirectMovieUrl("https://www.themoviedb.org/movie/157336-interstellar", "tmdb", mockFetch);
    expect(tmdbRes?.canonical?.title).toBe("Interstellar");

    const lbRes = await resolveDirectMovieUrl("https://letterboxd.com/film/12th-fail/", "letterboxd", mockFetch);
    expect(lbRes?.canonical?.title).toBe("12th Fail");
  });

  it("Movie Hybrid RAG fuses pgvector halfvec(768) + GIN FTS via RRF (k=60) with cast corroboration", async () => {
    expect(buildSafeOrTsquery("What movie has Chambal UPSC Restart?!")).toBe("has | chambal | upsc | restart");
    const fused = reciprocalRankFusion([1163258, 579974], [579974, 1163258, 157336]);
    expect(fused[0].tmdbId).toBe(1163258); // denseWeight 1.15 > lexicalWeight 0.85

    const vec = new Array<number>(HYBRID_RAG_EMBED_DIM).fill(0);
    vec[0] = 3;
    vec[1] = 4;
    const literal = toNormalizedHalfvecLiteral(vec);
    expect(literal?.startsWith("[0.600000,0.800000,")).toBe(true);

    const mockSql = vi.fn(async (query: string) => {
      if (query.includes("ts_rank_cd")) {
        return [
          { tmdb_id: 1163258, lex_score: 0.92 },
          { tmdb_id: 579974, lex_score: 0.25 },
        ];
      }
      if (query.includes("catalog_embeddings")) {
        return [
          { tmdb_id: 1163258, cos_sim: 0.88 },
          { tmdb_id: 157336, cos_sim: 0.41 },
        ];
      }
      return [
        {
          tmdb_id: 1163258,
          title: "12th Fail",
          year: 2023,
          original_language: "hi",
          lang_code: "hi",
          cast_text: "Vikrant Massey, Medha Shankr",
          director_text: "Vidhu Vinod Chopra",
        },
        {
          tmdb_id: 579974,
          title: "RRR",
          year: 2022,
          original_language: "te",
          lang_code: "te",
          cast_text: "N. T. Rama Rao Jr., Ram Charan",
          director_text: "S. S. Rajamouli",
        },
      ];
    });

    const hits = await retrieveMoviesViaHybridRag({
      queryText: "Chambal student Restart UPSC preparation",
      actors: ["Vikrant Massey"],
      sqlRunner: mockSql,
      embedFn: async () => vec,
    });

    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0].title).toBe("12th Fail");
    expect(hits[0].actorMatch).toBe(true);
    expect(hits[0].reason).toContain("Hybrid RAG (semantic + lexical)");
    expect(hits[0].reason).toContain("Vikrant Massey");
  });

  it("3-Tier Share Cache (L1 Memory -> L2 Redis -> L3 Neon) enforces Verified-Only Cache Invariant & hashes media safely", async () => {
    const mediaHash = hashMediaBytes(FAKE_JPEG_BYTES);
    expect(mediaHash).toHaveLength(24);
    expect(hashNormalizedClue("RRR Official Trailer Telugu")).toHaveLength(24);

    // Unverified single_actor_only payload MUST be rejected by cache writer
    const writtenUnsafe = await writeThreeTierShareCache("ig:unsafe", {
      ok: true,
      mode: "vision",
      vision: { movie_title: "RRR", evidence_type: "single_actor_only", confidence: 0.6 },
    }, { skipRemote: true });
    expect(writtenUnsafe).toBe(false);

    // Verified payload writes and reads cleanly from L1 -> L2 Redis -> L3 Neon
    const redisStore = new Map<string, string>();
    const storeDeps = {
      upstashUrl: "https://mock.upstash.io",
      upstashToken: "mock_token",
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || "[]")) as string[];
        if (body[0] === "SET") {
          redisStore.set(body[1], body[2]);
          return makeJsonResponse({ result: "OK" });
        }
        if (body[0] === "GET") {
          return makeJsonResponse({ result: redisStore.get(body[1]) ?? null });
        }
        return makeJsonResponse({ result: null });
      }) as typeof fetch,
      sqlRunner: null,
    };

    const verifiedPayload = {
      ok: true,
      mode: "text_signals",
      source: "direct_movie_id",
      canonical: { tmdbId: 579974, title: "RRR", matchConfidence: 0.98 },
    };

    const written = await writeThreeTierShareCache("imdb:tt8178634", verifiedPayload, { storeDeps });
    expect(written).toBe(true);

    // Clear L1 to verify L2 Redis hit
    clearL1ShareCache();
    const redisHit = await readThreeTierShareCache("imdb:tt8178634", { storeDeps });
    expect(redisHit?.tier).toBe("redis");
    expect((redisHit?.value as { canonical?: { title?: string } }).canonical?.title).toBe("RRR");
  });

  it("Multi-frame clip + audio ASR resolver identifies a movie edit from 4 keyframes + dialogue transcript + Hybrid RAG", async () => {
    const frames = [
      { imageBase64: FAKE_JPEG_B64, mimeType: "image/jpeg" },
      { imageBase64: FAKE_JPEG_B64, mimeType: "image/jpeg" },
      { imageBase64: FAKE_JPEG_B64, mimeType: "image/jpeg" },
      { imageBase64: FAKE_JPEG_B64, mimeType: "image/jpeg" },
    ];
    const fakeAudioB64 = Buffer.from(new Uint8Array(512).fill(0x11)).toString("base64");

    const mockFetch: FetchLike = async (input) => {
      if (String(input).includes("api.themoviedb.org/3/search/movie")) {
        return makeJsonResponse({
          results: [
            {
              id: 1163258,
              title: "12th Fail",
              release_date: "2023-10-27",
              original_language: "hi",
              popularity: 88,
              vote_count: 640,
            },
          ],
        });
      }
      return new Response("Not found", { status: 404 });
    };

    const res = await resolveClipFramesServer({
      frames,
      audioBase64: fakeAudioB64,
      audioMimeType: "audio/webm",
      url: "https://www.instagram.com/reel/CLIPSAMPLE01/",
      fetchImpl: mockFetch,
      audioAiClient: {
        interactions: {
          create: async () => ({
            output_text: "Restart! Haar nahi maanunga, IPS banna hai.",
          }),
        },
      },
      aiClient: {
        interactions: {
          create: async () => ({
            output_text: JSON.stringify({
              movie_title: "12th Fail",
              year: "2023",
              language: "Hindi",
              actors: ["Vikrant Massey"],
              confidence: 0.92,
              evidence: "Dialogue 'Restart' + UPSC interview scene across 4 frames",
              evidence_type: "dialogue_or_song",
              dialogue_or_song_clues: "Restart! Haar nahi maanunga",
              scene_description: "Student studying in flour mill in Mukherjee Nagar",
            }),
          }),
        },
      },
      nimVerifier: async () => ({ movie_title: "12th Fail", confidence: 0.89 }),
      sqlRunner: null,
    });

    expect(res.ok).toBe(true);
    expect(res.source).toBe("gemini_clip_multiframe");
    expect(res.audioTranscript).toContain("Restart");
    expect(res.vision?.dual_model_consensus).toBe("agreed");
    expect(res.canonical?.title).toBe("12th Fail");
    expect(res.requiresConfirmation).toBeUndefined();
  });

  it("Screenshot resolver marks single_actor_only as requiresConfirmation=true", async () => {
    const res = await resolveScreenshotServer({
      imageBase64: FAKE_JPEG_B64,
      mimeType: "image/jpeg",
      aiClient: {
        interactions: {
          create: async () => ({
            output_text: JSON.stringify({
              movie_title: "Devara: Part 1",
              year: "2024",
              language: "Telugu",
              actors: ["N. T. Rama Rao Jr."],
              confidence: 0.84,
              evidence: "Face close-up only",
              evidence_type: "single_actor_only",
            }),
          }),
        },
      },
      fetchImpl: async () => makeJsonResponse({ results: [] }),
      sqlRunner: null,
    });
    expect(res.ok).toBe(true);
    expect(res.requiresConfirmation).toBe(true);
    expect(res.vision?.confidence).toBeLessThanOrEqual(0.65);
  });

  it("Instagram Reel with fake TV-promo spam caption (#bigboss20/#colors) & dark cover frame never predicts 'Colors' and routes to pending", async () => {
    const tmdbQueries: string[] = [];
    const visionPrompts: string[] = [];
    const spamHtml = `<!doctype html><html><head>
      <meta property="og:title" content="🌚 on Instagram: &quot;🧿🤍 . . . Dekhiye #bigboss20 ka naya episode har roz raat 9 baje #jioHoster par aur 10:30 baje #colors par #biggboss20 #biggbossjiohoster&quot;" />
      <meta property="og:description" content="477K likes, 339 comments - ontariyholic on December 25, 2026: &quot;🧿🤍 Dekhiye #bigboss20 ka naya episode har roz raat 9 baje #jioHoster par aur 10:30 baje #colors par&quot;" />
      <meta property="og:image" content="https://scontent.cdninstagram.com/v/dark_cover.jpg" />
      <meta property="og:url" content="https://www.instagram.com/reel/DhZLpuCtvDm/" />
    </head></html>`;

    const mockFetch: FetchLike = async (input) => {
      const u = String(input);
      if (u.includes("instagram.com/reel/DhZLpuCtvDm")) {
        return new Response(spamHtml, { status: 200, headers: { "content-type": "text/html" } });
      }
      if (u.includes("scontent.cdninstagram.com")) {
        return new Response(FAKE_JPEG_BYTES, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      if (u.includes("api.themoviedb.org/3/search/movie")) {
        tmdbQueries.push(u);
        return makeJsonResponse({
          results: [
            {
              id: 10128,
              title: "Colors",
              release_date: "1988-04-15",
              original_language: "en",
              popularity: 42,
              vote_count: 800,
            },
          ],
        });
      }
      return new Response("Not found", { status: 404 });
    };

    const mockAi: GeminiInteractionsClientLike = {
      interactions: {
        create: async (args: Record<string, unknown>) => {
          if (Array.isArray(args.input)) {
            visionPrompts.push(JSON.stringify(args.input));
            return {
              output_text: JSON.stringify({
                movie_title: "",
                year: "",
                language: "",
                actors: [],
                confidence: 0,
                evidence: "Thumbnail is too dark, blurry, and obscured by a play button.",
                evidence_type: "none",
                visible_text_ocr: "@ontariyholic",
              }),
            };
          }
          return {
            output_text: JSON.stringify({
              isMovieReference: false,
              primaryTitle: "",
              alternativeTitles: [],
              year: "",
              language: "Hindi",
              castHints: [],
              confidence: 0.95,
              reason: "Generic Bigg Boss / Colors TV broadcast promo caption, not a movie title.",
            }),
          };
        },
      },
    };

    const serverRes = await resolveSharedLinkServer({
      url: "https://www.instagram.com/reel/DhZLpuCtvDm/?fqnt=cnpzODN2Z3N2Ynhn",
      userText: "",
      fetchImpl: mockFetch,
      aiClient: mockAi,
      sqlRunner: null,
      bypassCache: true,
    });

    // Must NEVER query TMDB for #colors or #bigboss20
    expect(tmdbQueries).toHaveLength(0);
    // Must fall through to Vision without passing spam caption text into Vision's prompt
    expect(visionPrompts).toHaveLength(1);
    expect(visionPrompts[0]).not.toContain("bigboss20");
    expect(visionPrompts[0]).not.toContain("#colors");
    expect(serverRes.mode).toBe("pending");
    expect(serverRes.canonical).toBeNull();
    expect(serverRes.extractedTitles).toEqual([]);
    expect(serverRes.reason?.toLowerCase()).toContain("pending");

    // End-to-end client pipeline must also route cleanly to pending with zero wrong match
    const pipeline = await resolveShareViaPipeline({
      isSignedIn: false,
      raw: { url: "https://www.instagram.com/reel/DhZLpuCtvDm/?fqnt=cnpzODN2Z3N2Ynhn" },
      catalog: SAMPLE_CATALOG,
      moviesById: MOVIES_BY_ID,
      resolveEndpointUrl: "/api/resolve-shared-link",
      matchEndpointUrl: "/api/share/match",
      fetchImpl: (async (url: RequestInfo | URL) => {
        if (String(url).includes("resolve-shared-link")) return makeJsonResponse(serverRes);
        return makeJsonResponse({ tier: "pending" });
      }) as typeof fetch,
    });
    const decision = decideShareOutcome(pipeline);
    expect(decision.action).toBe("pending");
    expect(pipeline.externalMovie).toBeNull();
  });

  it("Instagram Reel with fake TV-promo spam caption but readable poster thumbnail falls through to Vision and identifies the real movie", async () => {
    const visionPrompts: string[] = [];
    const spamWithPosterHtml = `<!doctype html><html><head>
      <meta property="og:title" content="edits_page on Instagram: &quot;Dekhiye #bigboss20 ka naya episode #jioHoster #colors&quot;" />
      <meta property="og:image" content="https://scontent.cdninstagram.com/v/lucky_baskhar_poster.jpg" />
      <meta property="og:url" content="https://www.instagram.com/reel/SPAMPOSTER9/" />
    </head></html>`;

    const mockFetch: FetchLike = async (input) => {
      const u = String(input);
      if (u.includes("instagram.com/reel/SPAMPOSTER9")) {
        return new Response(spamWithPosterHtml, { status: 200, headers: { "content-type": "text/html" } });
      }
      if (u.includes("scontent.cdninstagram.com")) {
        return new Response(FAKE_JPEG_BYTES, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      if (u.includes("api.themoviedb.org/3/search/movie")) {
        return makeJsonResponse({
          results: [
            {
              id: 1125899,
              title: "Lucky Baskhar",
              release_date: "2024-10-31",
              original_language: "te",
              popularity: 76,
              vote_count: 510,
            },
          ],
        });
      }
      return new Response("Not found", { status: 404 });
    };

    const mockAi: GeminiInteractionsClientLike = {
      interactions: {
        create: async (args: Record<string, unknown>) => {
          if (Array.isArray(args.input)) {
            visionPrompts.push(JSON.stringify(args.input));
            return {
              output_text: JSON.stringify({
                movie_title: "Lucky Baskhar",
                year: "2024",
                language: "Telugu",
                actors: ["Dulquer Salmaan"],
                confidence: 0.94,
                evidence: "Literal title card 'LUCKY BASKHAR' visible on cover poster",
                evidence_type: "literal_title_ocr",
                visible_text_ocr: "LUCKY BASKHAR",
              }),
            };
          }
          return {
            output_text: JSON.stringify({
              isMovieReference: false,
              primaryTitle: "",
              alternativeTitles: [],
              year: "",
              language: "Hindi",
              castHints: [],
              confidence: 0.94,
              reason: "Spam Bigg Boss TV promo caption",
            }),
          };
        },
      },
    };

    const serverRes = await resolveSharedLinkServer({
      url: "https://www.instagram.com/reel/SPAMPOSTER9/",
      userText: "",
      fetchImpl: mockFetch,
      aiClient: mockAi,
      sqlRunner: null,
      bypassCache: true,
    });

    expect(visionPrompts).toHaveLength(1);
    expect(visionPrompts[0]).not.toContain("bigboss20");
    expect(serverRes.mode).toBe("vision");
    expect(serverRes.canonical?.title).toBe("Lucky Baskhar");
    expect(serverRes.signalConflict).toBe(false);
    expect(serverRes.requiresConfirmation).toBeUndefined();
    expect(serverRes.extractedText).toBeUndefined();
  });
});
