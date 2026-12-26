import { describe, expect, it, vi } from "vitest";
import { applyShareDecision } from "../lib/shareOutcome";
import { decideShareOutcome, resolveShareViaPipeline } from "../lib/shareMatcher";
import { clearShortcodeCache, resolveSharedLinkServer, type GeminiInteractionsClientLike } from "../lib/server/sharedLinkResolver";
import type { Movie, Profile } from "../lib/types";

/**
 * 7-platform benchmark: bare social link (no caption, no clue) → correct movie in My List.
 * Deterministic: platform fixtures mimic the real extraction ladder (oEmbed / OG / hydration /
 * login shells) documented in docs/REEL_DETECTION_SCALE_RESEARCH.md; Gemini + TMDB are mocked.
 * Each case runs the REAL server resolver + matcher + pipeline + state transition.
 */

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

// Real TMDB ids mirrored from the production catalog (web/public/data/catalog.json).
const CATALOG: Movie[] = [
  makeMovie({ id: 1069945, title: "Manjummel Boys", year: "2024", lang_code: "te", original_language: "ml", audio_languages: ["ml", "te"], is_dubbed: true }),
  makeMovie({ id: 1149791, title: "Premalu", year: "2024", lang_code: "te", original_language: "ml", audio_languages: ["ml", "te"], is_dubbed: true }),
  makeMovie({ id: 1068452, title: "Hi Nanna", year: "2023" }),
  makeMovie({ id: 579974, title: "RRR", year: "2022" }),
  makeMovie({ id: 5003, title: "Drishyam", year: "2014" }),
  makeMovie({ id: 5004, title: "Drishyam 2", year: "2021" }),
  makeMovie({ id: 1504630, title: "Mysaa", year: "2026" }),
];
const byId = new Map(CATALOG.map((m) => [m.id, m]));

const TMDB_RESULTS: Record<string, Array<Record<string, unknown>>> = {
  Mysaa: [{ id: 1504630, title: "Mysaa", release_date: "2026-12-31", original_language: "te", popularity: 3 }],
  "Manjummel Boys": [{ id: 1069945, title: "Manjummel Boys", release_date: "2024-02-22", original_language: "ml", popularity: 12 }],
  Premalu: [{ id: 1149791, title: "Premalu", release_date: "2024-02-09", original_language: "ml", popularity: 9 }],
  Drishyam: [
    { id: 5003, title: "Drishyam", release_date: "2014-07-03", original_language: "te", popularity: 14 },
    { id: 5004, title: "Drishyam 2", release_date: "2021-10-07", original_language: "te", popularity: 8 },
  ],
  RRR: [{ id: 579974, title: "RRR", release_date: "2022-03-25", original_language: "te", popularity: 40 }],
  "Hi Nanna": [{ id: 1068452, title: "Hi Nanna", release_date: "2023-12-07", original_language: "te", popularity: 10 }],
};

const EXTRACTED: Record<string, { primaryTitle: string; year?: string }> = {
  Mysaa: { primaryTitle: "Mysaa" },
  "Manjummel Boys": { primaryTitle: "Manjummel Boys", year: "2024" },
  Premalu: { primaryTitle: "Premalu", year: "2024" },
  Drishyam: { primaryTitle: "Drishyam", year: "2014" },
  RRR: { primaryTitle: "RRR", year: "2022" },
  "Hi Nanna": { primaryTitle: "Hi Nanna", year: "2023" },
};

const FAKE_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452" + "00".repeat(120), "hex");

function makeShareProfile(): Profile {
  return {
    id: "primary",
    name: "Benchmark",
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

interface PlatformCase {
  url: string;
  platform: string;
  oembed?: Record<string, unknown>;
  ogHtml: string;
  tmdbQuery?: string;
  extracted: { primaryTitle: string; year?: string };
  vision?: { movie_title: string; year?: string; language?: string; actors: string[]; confidence: number; evidence: string };
  expectedId: number;
  expectedTitle: string;
  forbidden: string[];
  noLlm?: boolean;
}

async function runPlatformCase(c: PlatformCase): Promise<{ profile: Profile; action: string }> {
  const tmdbCalls: string[] = [];
  const platformFetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("api.themoviedb.org")) {
      const q = new URL(url).searchParams.get("query") || "";
      tmdbCalls.push(q);
      return new Response(JSON.stringify({ results: TMDB_RESULTS[q] || [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("oembed")) {
      return new Response(JSON.stringify(c.oembed ?? {}), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("ytimg.com") || url.includes("cdninstagram") || url.includes("fbcdn")) {
      return new Response(new Uint8Array(FAKE_PNG), {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      });
    }
    return new Response(c.ogHtml, {
      status: 200,
      headers: { "content-type": "text/html" },
    });
  }) as unknown as typeof fetch;

  let llmCalls = 0;
  const ai: GeminiInteractionsClientLike | undefined = c.noLlm
    ? undefined
    : {
        interactions: {
          create: vi.fn(async (params: Record<string, unknown>) => {
            llmCalls += 1;
            const sys = String(params.system_instruction || "");
            if (sys.includes("identify movies or TV shows")) {
              return { output_text: JSON.stringify(c.vision) };
            }
            return {
              output_text: JSON.stringify({
                isMovieReference: true,
                primaryTitle: c.extracted.primaryTitle,
                alternativeTitles: [],
                year: c.extracted.year || "",
                language: "Telugu",
                castHints: [],
                confidence: 0.95,
                evidence: "fixture",
              }),
            };
          }),
        },
      };

  // Real resolver invoked through the pipeline's resolve endpoint (production parity).
  const pipelineFetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("resolve-shared-link")) {
      const res = await resolveSharedLinkServer({
        url: c.url,
        userText: "",
        fetchImpl: platformFetch,
        aiClient: ai,
        bypassCache: true,
      });
      return new Response(JSON.stringify(res), {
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
    raw: { url: c.url },
    catalog: CATALOG,
    moviesById: byId,
    resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
    matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
    isSignedIn: true,
    fetchImpl: pipelineFetch,
    fallbackCandidates: () => [],
  });

  void tmdbCalls;
  void llmCalls;
  const decision = decideShareOutcome(res);
  if (!res.validated) throw new Error("no validated payload");
  const applied = applyShareDecision(makeShareProfile(), decision, res.validated, { nowMs: 1_700_000_000_000 });
  const profile = applied.kind === "added" || applied.kind === "confirm" || applied.kind === "pending"
    ? applied.profile
    : applied.profile;
  return { profile, action: decision.action };
}

describe("7-platform bare-link benchmark — no clue, correct movie, zero wrong adds", () => {
  const cases: PlatformCase[] = [
    {
      url: "https://www.youtube.com/watch?v=NacYvYkzUs0",
      platform: "youtube",
      oembed: { title: "MYSAA Trailer (Telugu) | Rashmika | Rawindra Pulle | UnFormula Films", author_name: "UnFormula Films" },
      ogHtml: "<html><head><title>YouTube</title></head></html>",
      tmdbQuery: "Mysaa",
      extracted: EXTRACTED.Mysaa,
      expectedId: 1504630,
      expectedTitle: "Mysaa",
      forbidden: ["Avatar", "Superman"],
    },
    {
      url: "https://x.com/cinephile/status/1823456789012345",
      platform: "x",
      oembed: {
        title: "",
        author_name: "moviebuff",
        html:
          "<blockquote class=\"twitter-tweet\"><p lang=\"en\" dir=\"ltr\">Just watched Manjummel Boys (2024) in Telugu — best survival thriller of the year! <a href=\"https://t.co/xyz\">pic.twitter.com/xyz</a></p></blockquote>",
      },
      ogHtml: "<html><head><title>Home / X</title></head></html>",
      tmdbQuery: "Manjummel Boys",
      extracted: EXTRACTED["Manjummel Boys"],
      expectedId: 1069945,
      expectedTitle: "Manjummel Boys",
      forbidden: ["Premalu"],
    },
    {
      url: "https://www.threads.net/@filmfan/post/DCx987654321",
      platform: "threads",
      ogHtml:
        '<html><head><title>Threads</title><meta property="og:site_name" content="Threads" /><meta property="og:description" content="Premalu (2024) is the finest Malayalam rom-com of the decade — must watch on Disney+ Hotstar" /></head></html>',
      tmdbQuery: "Premalu",
      extracted: EXTRACTED.Premalu,
      expectedId: 1149791,
      expectedTitle: "Premalu",
      forbidden: ["Manjummel Boys"],
    },
    {
      url: "https://www.facebook.com/reel/1234567890",
      platform: "facebook",
      ogHtml:
        '<html><head><title>Facebook</title><meta property="og:title" content="Drishyam (2014) — the perfect thriller, still holds up" /><meta property="og:description" content="Rewatched this classic this weekend. Goosebumps every time." /></head></html>',
      tmdbQuery: "Drishyam",
      extracted: EXTRACTED.Drishyam,
      expectedId: 5003,
      expectedTitle: "Drishyam",
      forbidden: ["Drishyam 2"],
    },
    {
      url: "https://www.instagram.com/reel/Cx123456789/",
      platform: "instagram",
      ogHtml:
        '<html><head><title>Instagram</title><meta property="og:url" content="https://www.instagram.com/reel/Cx123456789/" /><meta property="og:image" content="https://scontent.cdninstagram.com/v/rrr_thumb.jpg" /></head></html>',
      tmdbQuery: "RRR",
      extracted: EXTRACTED.RRR,
      vision: {
        movie_title: "RRR",
        year: "2022",
        language: "Telugu",
        actors: ["N. T. Rama Rao Jr.", "Ram Charan"],
        confidence: 0.93,
        evidence: "RRR poster frame visible in thumbnail",
      },
      expectedId: 579974,
      expectedTitle: "RRR",
      forbidden: ["Hi Nanna"],
    },
    {
      url: "https://www.tiktok.com/@cinema/video/7450000111222",
      platform: "tiktok",
      oembed: { title: "#reels #viral #fyp", author_name: "cineclip" },
      ogHtml:
        '<html><head><title>TikTok - Make Your Day</title></head><body><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{"__DEFAULT_SCOPE__":{"webapp.video-detail":{"itemInfo":{"itemStruct":{"desc":"Hi Nanna Nani emotional climax edit","video":{"cover":"https://p16-sign-sg.tiktokcdn.com/cover.jpg"}}}}}}</script></body></html>',
      tmdbQuery: "Hi Nanna",
      extracted: EXTRACTED["Hi Nanna"],
      expectedId: 1068452,
      expectedTitle: "Hi Nanna",
      forbidden: ["RRR"],
    },
    {
      url: "https://www.reddit.com/r/tollywood/comments/1a2b3c4/rrr/",
      platform: "reddit",
      oembed: { title: "Just watched RRR again — peak Rajamouli, goosebumps guaranteed", author_name: "u/telugucine" },
      ogHtml: "<html><head><title>Reddit - Dive into anything</title></head></html>",
      tmdbQuery: "RRR",
      extracted: EXTRACTED.RRR,
      expectedId: 579974,
      expectedTitle: "RRR",
      forbidden: ["Hi Nanna"],
    },
  ];

  for (const c of cases) {
    it(`[${c.platform}] bare link → My List gets ${c.expectedTitle} (id ${c.expectedId}), zero wrong adds`, async () => {
      clearShortcodeCache();
      const { profile, action } = await runPlatformCase(c);
      expect(action).toBe("add_catalog");
      expect(profile.data.watchlist).toEqual([c.expectedId]);
      expect(profile.data.customItems).toHaveLength(0);
      for (const title of c.forbidden) {
        const wrong = CATALOG.find((m) => m.title === title);
        if (wrong) expect(profile.data.watchlist).not.toContain(wrong.id);
      }
    });
  }

  it("[youtube] bare link resolves even with the LLM unavailable (deterministic heuristics + TMDB)", async () => {
    clearShortcodeCache();
    const { profile, action } = await runPlatformCase({
      ...cases[0],
      noLlm: true,
    });
    expect(action).toBe("add_catalog");
    expect(profile.data.watchlist).toEqual([1504630]);
  });
});
