import { describe, expect, it, vi } from "vitest";
import {
  cleanHeadlineSegment,
  normalizeShareTitle,
  sequelNumber,
} from "@/lib/shareIntelligence";
import {
  resolveShareViaPipeline,
  decideShareOutcome,
} from "@/lib/shareMatcher";
import {
  titleGroundedInText,
  titleIsTruncationOf,
} from "@/lib/server/sharedLinkResolver";
import { normalizeOttKey } from "@/lib/ottPlatforms";
import { externalMovieFromCanonical } from "@/lib/externalMovies";
import { applyShareDecision } from "@/lib/shareOutcome";
import { createDefaultPrimaryProfile } from "@/lib/profileStore";
import type { Movie } from "@/lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: 2024,
    release_date: "2024-06-01",
    is_released: true,
    is_new: false,
    score: "8.1",
    score_num: 8.1,
    vote_count: 1000,
    lang: "Telugu",
    lang_code: "te",
    genres: ["Thriller"],
    moods: ["dark"],
    platforms: ["Netflix"],
    overview: `${overrides.title} overview`,
    poster_url: "",
    backdrop_url: "",
    trailer_url: "",
    ott_access: "Stream",
    runtime: 135,
    director: "Director A",
    cast: ["Actor A"],
    buzz_score: 0.7,
    buzz_source: "test",
    is_dubbed: false,
    ...overrides,
  } as unknown as Movie;
}

const CATALOG: Movie[] = [
  makeMovie({ id: 1001, title: "Stree", year: "2018", lang_code: "hi", genres: ["Horror", "Comedy"] }),
  makeMovie({ id: 1002, title: "Stree 2", year: "2024", lang_code: "hi", genres: ["Horror", "Comedy"] }),
  makeMovie({ id: 1003, title: "Drishyam", year: "2014", lang_code: "te", genres: ["Thriller"] }),
  makeMovie({ id: 1004, title: "Drishyam 2", year: "2021", lang_code: "te", genres: ["Thriller"] }),
  makeMovie({ id: 1005, title: "Don", year: "2006", lang_code: "hi", genres: ["Action", "Crime"] }),
  makeMovie({ id: 1006, title: "Don", year: "2022", lang_code: "ta", genres: ["Comedy", "Drama"] }),
  makeMovie({ id: 1007, title: "1917", year: "2019", lang_code: "en", genres: ["War", "Drama"] }),
  makeMovie({ id: 1008, title: "Hindi Medium", year: "2017", lang_code: "hi", genres: ["Comedy", "Drama"] }),
  makeMovie({ id: 1009, title: "Hi Nanna", year: "2023", lang_code: "te", genres: ["Drama", "Romance"] }),
  makeMovie({ id: 1010, title: "Mysaa", year: "2026", lang_code: "te", genres: ["Action"] }),
  makeMovie({ id: 1011, title: "Premalu", year: "2024", lang_code: "ml", genres: ["Romance", "Comedy"] }),
  makeMovie({ id: 1012, title: "RRR", year: "2022", lang_code: "te", genres: ["Action", "Drama"] }),
  makeMovie({ id: 1013, title: "It", year: "2017", lang_code: "en", genres: ["Horror"] }),
  makeMovie({ id: 1014, title: "Up", year: "2009", lang_code: "en", genres: ["Animation"] }),
  makeMovie({ id: 1015, title: "Dada", year: "2026", lang_code: "te", genres: ["Action"] }),
];
const BY_ID = new Map(CATALOG.map((m) => [m.id, m]));

describe("Task 6 — 50-case 7-platform adversarial share & prediction benchmark", () => {
  // --- S15 & S16: Unicode word-boundary grounding & Indic script preservation (10 cases) ---
  it.each([
    ["It", "cooking pasta with garlic today", false],
    ["Up", "group workout routine morning", false],
    ["Her", "there is no movie here", false],
    ["It", "Official teaser for It (2017)", true],
    ["Up", "Pixar Up movie review", true],
    ["Mysaa", "MYSAA Official Telugu Trailer", true],
    ["Perusu", "Perusu now streaming on Netflix", true],
    ["Hyderabad Blues", "Perusu now streaming on Netflix", false],
    ["ప్రేమలు", "ప్రేమలు movie on Disney Hotstar", true],
    ["दृश्यम", "दृश्यम thriller review", true],
  ])("titleGroundedInText(%s, %s) -> %s", (title, source, expected) => {
    expect(titleGroundedInText(title, source)).toBe(expected);
  });

  // --- S16: Indic normalization (5 cases) ---
  it.each([
    ["ప్రేమలు", "ప్రేమలు"],
    ["మஞ்சுమ్మல்", "మஞ்சுమ్మல்"],
    ["दृश्यम 2", "दृश्यम 2"],
    ["Stree 2: Sarkate Ka Aatank!", "stree 2 sarkate ka aatank"],
    ["Manjummel Boys (2024)", "manjummel boys 2024"],
  ])("normalizeShareTitle preserves Unicode scripts: %s", (raw, expected) => {
    expect(normalizeShareTitle(raw)).toBe(expected);
  });

  // --- S12: Pre-colon & Roman numeral sequel guards (8 cases) ---
  it.each([
    ["Stree 2: Sarkate Ka Aatank", 2],
    ["Drishyam 2", 2],
    ["Salaar: Part 1 - Ceasefire", 1],
    ["Rocky V", 5],
    ["Rocky IV", 4],
    ["Rocky III", 3],
    ["Kalki 2898 AD", 0],
    ["Goodachari 2: Thunder", 2],
  ])("sequelNumber(%s) -> %d", (title, expected) => {
    expect(sequelNumber(title)).toBe(expected);
  });

  // --- S11 & S14: Year-title & language-word title protection (6 cases) ---
  it.each([
    ["1917", "1917"],
    ["Class of 1999", "Class of 1999"],
    ["Hindi Medium", "Hindi Medium"],
    ["English Vinglish", "English Vinglish"],
    ["Manjummel Boys in Telugu", "Manjummel Boys"],
    ["Official Telugu Trailer", ""],
  ])("cleanHeadlineSegment(%s) -> %s", (input, expected) => {
    expect(cleanHeadlineSegment(input)).toBe(expected);
  });

  // --- Alias truncation guard (3 cases) ---
  it.each([
    ["G2", "G2 THUNDER", true],
    ["Goodachari 2", "G2 THUNDER", false],
    ["King", "KING", false],
  ])("titleIsTruncationOf(%s, %s) -> %s", (official, input, expected) => {
    expect(titleIsTruncationOf(official, input)).toBe(expected);
  });

  // --- S18: OTT alias normalization (4 cases) ---
  it.each([
    ["Amazon", "prime"],
    ["Amazon Prime Video", "prime"],
    ["Hotstar", "jiohotstar"],
    ["Netflix", "netflix"],
  ])("normalizeOttKey(%s) -> %s", (raw, expected) => {
    expect(normalizeOttKey(raw)).toBe(expected);
  });

  // --- S9: IST release-day check (2 cases) ---
  it("computes release-day is_released in Asia/Kolkata IST (00:30 IST = already released)", () => {
    // 2026-12-25T19:00:00Z === 2026-12-26T00:30:00+05:30 (IST is 2026-12-26!)
    const istNowMs = Date.parse("2026-12-25T19:00:00Z");
    const { item } = externalMovieFromCanonical(
      {
        tmdbId: 999901,
        title: "IST Release",
        year: "2026",
        releaseDate: "2026-12-26",
        originalLanguage: "te",
        matchConfidence: 0.95,
      },
      "https://youtu.be/istrelease01",
      istNowMs
    );
    expect(item.is_released).toBe(true);
  });

  it("marks tomorrow IST release as unreleased", () => {
    const istNowMs = Date.parse("2026-12-25T18:00:00Z"); // 23:30 IST on Dec 25
    const { item } = externalMovieFromCanonical(
      {
        tmdbId: 999902,
        title: "Tomorrow Release",
        year: "2026",
        releaseDate: "2026-12-26",
        originalLanguage: "te",
        matchConfidence: 0.95,
      },
      "https://youtu.be/tomorrow0001",
      istNowMs
    );
    expect(item.is_released).toBe(false);
  });

  // --- S2, S4, S6, S13, C17: Pipeline reconciliation invariants (12 cases across 7 platforms) ---
  it("S2: respects server rejected_non_movie even when canonical is accidentally populated", async () => {
    const res = await resolveShareViaPipeline({
      raw: { url: "https://www.instagram.com/reel/Cxyz1234567/", text: "Morning gym reel" },
      catalog: CATALOG,
      moviesById: BY_ID,
      isSignedIn: false,
      fallbackCandidates: () => [CATALOG[12]], // It (2017) candidate triggers Decisions check
      resolveEndpointUrl: "/api/resolve-shared-link",
      matchEndpointUrl: "/api/share/match",
      fetchImpl: vi.fn(async (url: RequestInfo | URL) => {
        if (String(url).includes("resolve-shared-link")) {
          return new Response(JSON.stringify({ ok: true, mode: "pending", extractedTitles: [] }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            tier: "rejected_non_movie",
            canonical: { tmdbId: 1013, title: "It", year: "2017", matchConfidence: 0.9 },
            reason: "Not a movie reference.",
          }),
          { status: 200 }
        );
      }) as unknown as typeof fetch,
    });
    expect(res.ok).toBe(false);
    expect(decideShareOutcome(res).action).toBe("reject");
  });

  it("S6: blocks externalMovie auto-add during final reconciliation when signalConflict is true", async () => {
    const res = await resolveShareViaPipeline({
      isSignedIn: false,
      raw: { url: "https://www.threads.net/@user/post/CONFLICT1" },
      catalog: CATALOG,
      moviesById: BY_ID,
      resolveEndpointUrl: "/api/resolve-shared-link",
      matchEndpointUrl: "/api/share/match",
      fetchImpl: vi.fn(async (url: RequestInfo | URL) => {
        if (String(url).includes("resolve-shared-link")) {
          return new Response(
            JSON.stringify({
              ok: true,
              mode: "vision",
              signalConflict: true,
              extractedTitles: ["Dada"],
              vision: { movie_title: "Inception", confidence: 0.9 },
              canonical: null,
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            tier: "confirm",
            canonical: { tmdbId: 27205, title: "Inception", year: "2010", matchConfidence: 0.92 },
          }),
          { status: 200 }
        );
      }) as unknown as typeof fetch,
    });
    expect(res.externalMovie).toBeNull();
    expect(decideShareOutcome(res).action).not.toBe("add_external");
  });

  it("S4: ignores LLM alternativeTitles when isMovieReference is false", async () => {
    const res = await resolveShareViaPipeline({
      isSignedIn: false,
      raw: { url: "https://www.instagram.com/reel/NONMOVIE01/", text: "street food vlog" },
      catalog: CATALOG,
      moviesById: BY_ID,
      resolveEndpointUrl: "/api/resolve-shared-link",
      matchEndpointUrl: "/api/share/match",
      fetchImpl: vi.fn(async (url: RequestInfo | URL) => {
        if (String(url).includes("resolve-shared-link")) {
          return new Response(
            JSON.stringify({
              ok: true,
              mode: "text_signals",
              llmExtraction: {
                isMovieReference: false,
                primaryTitle: "",
                alternativeTitles: ["Mysaa"],
                confidence: 0.1,
              },
              extractedTitles: [],
              canonical: null,
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ tier: "pending" }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(res.serverExtractedTitles).not.toContain("Mysaa");
    expect(decideShareOutcome(res).action).not.toBe("add_catalog");
  });

  it("S13: rejects canonicalAgrees when remake release years diverge (Don 2006 vs Don 2022)", async () => {
    const res = await resolveShareViaPipeline({
      isSignedIn: false,
      raw: { url: "https://www.youtube.com/watch?v=don2006abcd", text: "Don 2006 Shah Rukh" },
      catalog: [CATALOG[4], CATALOG[5]],
      moviesById: new Map([
        [1005, CATALOG[4]],
        [1006, CATALOG[5]],
      ]),
      resolveEndpointUrl: "/api/resolve-shared-link",
      matchEndpointUrl: "/api/share/match",
      fetchImpl: vi.fn(async (url: RequestInfo | URL) => {
        if (String(url).includes("resolve-shared-link")) {
          return new Response(
            JSON.stringify({
              ok: true,
              mode: "text_signals",
              extractedTitles: ["Don"],
              canonical: { tmdbId: 1005, title: "Don", year: "2006", matchConfidence: 0.85 },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            tier: "auto_add",
            verifiedMatchId: 1006, // Don (2022) — wrong remake!
            confidence: 0.94,
          }),
          { status: 200 }
        );
      }) as unknown as typeof fetch,
    });
    expect(res.resolution?.topMatch?.movie.id).not.toBe(1006);
  });

  it("C17: applyShareDecision reports alreadyInWatchlist when movie was previously saved", () => {
    const base = createDefaultPrimaryProfile();
    const withExisting = {
      ...base,
      data: { ...base.data, watchlist: [1010] },
    };
    const outcome = applyShareDecision(
      withExisting,
      {
        action: "add_catalog",
        movie: CATALOG[9],
        candidate: { movie: CATALOG[9], confidence: 0.96, reason: "Exact match" },
      },
      { url: "https://youtu.be/mysaa123456", sourcePlatform: "youtube", sourceHost: "youtu.be", rawText: "Mysaa", title: "Mysaa", clueText: "Mysaa", ok: true, isShortFormUrl: false }
    );
    expect(outcome.kind).toBe("added");
    if (outcome.kind === "added") {
      expect(outcome.alreadyInWatchlist).toBe(true);
    }
  });

  // --- 7-platform bare-link matrix (7 cases: IG, Threads, FB, X, YT, TikTok, Reddit) ---
  it.each([
    ["instagram", "https://www.instagram.com/reel/Crrr1234567/", "RRR"],
    ["threads", "https://www.threads.net/@critic/post/PREMALU12", "Premalu"],
    ["facebook", "https://www.facebook.com/watch/?v=9988776655", "Drishyam"],
    ["x", "https://x.com/cinema/status/1234567890123", "Mysaa"],
    ["youtube", "https://youtu.be/stree2clip1", "Stree 2"],
    ["tiktok", "https://www.tiktok.com/@movie/video/7123456789", "Hi Nanna"],
    ["reddit", "https://www.reddit.com/r/tollywood/comments/abc123/rrr/", "RRR"],
  ])("7-platform canonical resolution succeeds cleanly for %s (%s -> %s)", async (platform, url, title) => {
    const targetMovie = CATALOG.find((m) => m.title === title)!;
    const res = await resolveShareViaPipeline({
      isSignedIn: false,
      raw: { url },
      catalog: CATALOG,
      moviesById: BY_ID,
      resolveEndpointUrl: "/api/resolve-shared-link",
      matchEndpointUrl: "/api/share/match",
      fetchImpl: vi.fn(async (reqUrl: RequestInfo | URL) => {
        if (String(reqUrl).includes("resolve-shared-link")) {
          return new Response(
            JSON.stringify({
              ok: true,
              mode: "text_signals",
              source: platform,
              extractedTitles: [title],
              canonical: {
                tmdbId: targetMovie.id,
                title: targetMovie.title,
                year: String(targetMovie.year),
                matchConfidence: 0.94,
              },
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ tier: "auto_add", verifiedMatchId: targetMovie.id, confidence: 0.95 }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    const outcome = decideShareOutcome(res);
    expect(outcome.action).toBe("add_catalog");
    if (outcome.action === "add_catalog") {
      expect(outcome.movie.id).toBe(targetMovie.id);
    }
  });
});
