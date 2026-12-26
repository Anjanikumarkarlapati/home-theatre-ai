import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearRateLimitBuckets,
  clearShortcodeCache,
  extractMovieSignalsWithGemini,
  orderTitlesForTmdb,
  resolveSharedLinkServer,
  resolveTmdbCanonicalForTitles,
  searchTmdbMovieSuggestion,
  type GeminiInteractionsClientLike,
} from "../lib/server/sharedLinkResolver";

const originalGemini = process.env.GEMINI_API_KEY;
const originalTmdb = process.env.TMDB_API_KEY;

function restoreEnv(key: string, value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

describe("share server accuracy — LLM extraction + TMDB canonicalization", () => {
  beforeEach(() => {
    clearShortcodeCache();
    clearRateLimitBuckets();
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_SHARE_MODEL;
    delete process.env.TMDB_API_KEY;
  });

  afterEach(() => {
    restoreEnv("GEMINI_API_KEY", originalGemini);
    restoreEnv("TMDB_API_KEY", originalTmdb);
  });

  it("extracts a clean primary title + alternatives with strict JSON schema and few-shot guidance", async () => {
    const createSpy = vi.fn(async (params: Record<string, unknown>) => {
      expect(params.store).toBe(false);
      expect(params.model).toBe("gemini-helium");
      expect(String(params.system_instruction)).toContain("Dada Trailer | NBK");
      return {
        output_text: JSON.stringify({
          isMovieReference: true,
          primaryTitle: "G2",
          alternativeTitles: ["Goodachari 2"],
          year: "",
          language: "Telugu",
          castHints: ["Adivi Sesh"],
          confidence: 0.92,
          evidence: "G2 THUNDER",
        }),
      };
    });
    const mockAi: GeminiInteractionsClientLike = { interactions: { create: createSpy } };
    const res = await extractMovieSignalsWithGemini({
      text: "G2 THUNDER | Adivi Sesh | Emraan Hashmi | Wamiqa Gabbi",
      platform: "youtube",
      aiClient: mockAi,
    });
    expect(res.ok).toBe(true);
    expect(res.extraction?.primaryTitle).toBe("G2");
    expect(res.extraction?.alternativeTitles).toEqual(["Goodachari 2"]);
    expect(res.extraction?.confidence).toBe(0.92);
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it("resolves a noisy Dada YouTube title to canonical TMDB Dada (2026) instead of the raw caption", async () => {
    process.env.TMDB_API_KEY = "test-tmdb-key";
    const tmdbQueries: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("youtube.com/oembed")) {
        return new Response(
          JSON.stringify({
            title:
              "Dada Trailer | NBK | Kajal Aggarwal | Manchu Manoj | Gopichandh Malineni | Thaman",
            author_name: "Vriddhi Cinemas",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("youtube.com/watch")) {
        return new Response("<html><head><title>YouTube</title></head></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url.includes("api.themoviedb.org")) {
        const u = new URL(url);
        tmdbQueries.push(`${u.searchParams.get("query")}|${u.searchParams.get("year") || ""}`);
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 1494621,
                title: "Dada",
                original_title: "దాదా",
                release_date: "2026-12-24",
                original_language: "te",
                poster_path: "/dada.jpg",
                overview: "A stylish underworld don.",
                genre_ids: [28, 18],
                vote_average: 0,
                vote_count: 0,
                popularity: 5.1,
              },
              {
                id: 499225,
                title: "Dada",
                release_date: "1999-01-01",
                original_language: "hi",
                popularity: 2,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const createSpy = vi.fn(async () => ({
      output_text: JSON.stringify({
        isMovieReference: true,
        primaryTitle: "Dada",
        alternativeTitles: [],
        year: "2026",
        language: "Telugu",
        castHints: ["Nandamuri Balakrishna"],
        confidence: 0.96,
        evidence: "Dada Trailer | NBK",
      }),
    }));
    const mockAi: GeminiInteractionsClientLike = { interactions: { create: createSpy } };

    const res = await resolveSharedLinkServer({
      url: "https://www.youtube.com/watch?v=xxscwO4JyFQ",
      fetchImpl: mockFetch,
      aiClient: mockAi,
      bypassCache: true,
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe("text_signals");
    expect(res.llmExtraction?.primaryTitle).toBe("Dada");
    expect(res.extractedTitles?.[0]).toBe("Dada");
    expect(res.canonical?.tmdbId).toBe(1494621);
    expect(res.canonical?.year).toBe("2026");
    expect(res.canonical?.matchConfidence).toBeGreaterThan(0.9);
    expect(res.tmdbSuggestions?.[0]?.tmdbId).toBe(1494621);
    expect(createSpy).toHaveBeenCalledTimes(1);
    // TMDB query must use the clean extracted title, never the raw cast-laden caption.
    expect(tmdbQueries.length).toBeGreaterThan(0);
    expect(tmdbQueries.some((q) => /^Dada\|2026$/.test(q))).toBe(true);
    expect(tmdbQueries.some((q) => /Kajal|Aggarwal|Thaman/i.test(q))).toBe(false);
  });

  it("retries TMDB search without the year filter when the first query returns nothing", async () => {
    process.env.TMDB_API_KEY = "test-tmdb-key";
    const calls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      calls.push(`${u.searchParams.get("query")}|${u.searchParams.get("year") || ""}`);
      if (u.searchParams.get("year") === "2027") {
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          results: [{ id: 1618208, title: "George Krish", release_date: "2027-01-14" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const res = await searchTmdbMovieSuggestion("George Krish", "2027", mockFetch);
    expect(res[0]?.tmdbId).toBe(1618208);
    expect(calls).toEqual(["George Krish|2027", "George Krish|"]);
  });

  it("cleans raw YouTube titles before sending them to TMDB (KING trailer -> King)", async () => {
    process.env.TMDB_API_KEY = "test-tmdb-key";
    const queries: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      queries.push(u.searchParams.get("query") || "");
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await searchTmdbMovieSuggestion(
      "KING | Official Telugu Trailer | Shah Rukh Khan | Siddharth Anand | In cinemas 24.12.26",
      undefined,
      mockFetch
    );
    expect(queries[0]?.toLowerCase()).toBe("king");
  });

  it("does not cache a text resolution when TMDB lookup was expected but returned no matches", async () => {
    process.env.TMDB_API_KEY = "test-tmdb-key";
    let oembedCalls = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("youtube.com/oembed")) {
        oembedCalls += 1;
        return new Response(
          JSON.stringify({
            title:
              "George Krish Official Teaser | Sharwa | Manasa Varanasi | Sreenu Vaitla | Anil Sunkara",
            author_name: "AK Entertainments",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("youtube.com/watch")) {
        return new Response("<html><head><title>YouTube</title></head></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url.includes("api.themoviedb.org")) {
        return new Response("server error", { status: 503 });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const createSpy = vi.fn(async () => ({
      output_text: JSON.stringify({
        isMovieReference: true,
        primaryTitle: "George Krish",
        alternativeTitles: [],
        year: "",
        language: "Telugu",
        castHints: ["Sharwanand"],
        confidence: 0.94,
        evidence: "George Krish Official Teaser",
      }),
    }));
    const mockAi: GeminiInteractionsClientLike = { interactions: { create: createSpy } };

    const first = await resolveSharedLinkServer({
      url: "https://www.youtube.com/watch?v=HCosqvY9-pk",
      fetchImpl: mockFetch,
      aiClient: mockAi,
    });
    expect(first.canonical).toBeNull();
    expect(first.tmdbSuggestions).toEqual([]);

    const second = await resolveSharedLinkServer({
      url: "https://www.youtube.com/watch?v=HCosqvY9-pk",
      fetchImpl: mockFetch,
      aiClient: mockAi,
    });
    // Not served from a poisoned cache: both calls ran the upstream lookup again.
    expect(oembedCalls).toBe(2);
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(second.cached).not.toBe(true);
  });

  it("expands a bare-link banner title via the alias LLM, then verifies on TMDB", async () => {
    process.env.TMDB_API_KEY = "test-tmdb-key";
    const tmdbQueries: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("youtube.com/oembed")) {
        return new Response(
          JSON.stringify({
            title:
              "G2 THUNDER | Adivi Sesh | Emraan Hashmi | Wamiqa Gabbi | Vinay Sirigineedi | PMF, AAA & AK",
            author_name: "People Media Factory",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("youtube.com/watch")) {
        return new Response("<html><head><title>YouTube</title></head></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url.includes("api.themoviedb.org")) {
        const u = new URL(url);
        const q = u.searchParams.get("query") || "";
        tmdbQueries.push(q);
        if (q === "Goodachari 2") {
          return new Response(
            JSON.stringify({
              results: [{ id: 811946, title: "Goodachari 2", original_language: "te", popularity: 2 }],
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            results: [{ id: 154600, title: "G-2", original_language: "en", popularity: 1 }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const createSpy = vi.fn(async (params: Record<string, unknown>) => {
      const sys = String(params.system_instruction || "");
      if (sys.includes("resolve short marketing")) {
        expect(params.generation_config).toMatchObject({ temperature: 0 });
        return {
          output_text: JSON.stringify({
            officialTitle: "Goodachari 2",
            alternativeTitles: [],
            confidence: 0.95,
            evidence: "Adivi Sesh's G2 franchise sequel",
          }),
        };
      }
      return {
        output_text: JSON.stringify({
          isMovieReference: true,
          primaryTitle: "G2 THUNDER",
          alternativeTitles: ["G2"],
          year: "",
          language: "Telugu",
          castHints: ["Adivi Sesh"],
          confidence: 0.92,
          evidence: "G2 THUNDER",
        }),
      };
    });
    const mockAi: GeminiInteractionsClientLike = { interactions: { create: createSpy } };

    const res = await resolveSharedLinkServer({
      url: "https://www.youtube.com/watch?v=zE9yQVobnp4",
      userText: "", // bare link: no caption, no clue
      fetchImpl: mockFetch,
      aiClient: mockAi,
      bypassCache: true,
    });

    expect(res.ok).toBe(true);
    expect(res.aliasExpansion?.officialTitle).toBe("Goodachari 2");
    expect(res.canonical?.tmdbId).toBe(811946);
    expect(res.extractedTitles?.[0]).toBe("Goodachari 2");
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(tmdbQueries).toContain("Goodachari 2");
    // The unexpanded banner title must not win canonicalization.
    expect(res.canonical?.title).toBe("Goodachari 2");
  });

  it("falls back to thumbnail vision on a bare link when text + alias both fail", async () => {
    process.env.TMDB_API_KEY = "test-tmdb-key";
    const fakePng = Buffer.from(
      "89504e470d0a1a0a0000000d49484452" + "00".repeat(120),
      "hex"
    );
    const tmdbQueries: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("youtube.com/oembed")) {
        return new Response(
          JSON.stringify({
            title: "G2 THUNDER | Adivi Sesh | Emraan Hashmi",
            author_name: "People Media Factory",
            thumbnail_url: "https://i.ytimg.com/vi/zE9yQVobnp4/hqdefault.jpg",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("youtube.com/watch")) {
        return new Response("<html><head><title>YouTube</title></head></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url.includes("i.ytimg.com")) {
        return new Response(new Uint8Array(fakePng), {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      if (url.includes("api.themoviedb.org")) {
        const u = new URL(url);
        const q = u.searchParams.get("query") || "";
        tmdbQueries.push(q);
        if (q === "Goodachari 2") {
          return new Response(
            JSON.stringify({
              results: [{ id: 811946, title: "Goodachari 2", original_language: "te" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const createSpy = vi.fn(async (params: Record<string, unknown>) => {
      const sys = String(params.system_instruction || "");
      if (sys.includes("resolve short marketing")) {
        // Model is unsure -> no alias expansion.
        return {
          output_text: JSON.stringify({
            officialTitle: "",
            alternativeTitles: [],
            confidence: 0.2,
            evidence: "not unique",
          }),
        };
      }
      const input = JSON.stringify(params.input || []);
      if (input.includes('"type":"image"') || input.includes('"type": "image"')) {
        return {
          output_text: JSON.stringify({
            movie_title: "Goodachari 2",
            year: "",
            language: "Telugu",
            actors: ["Adivi Sesh"],
            confidence: 0.88,
            evidence: "Sequel poster text visible in thumbnail",
          }),
        };
      }
      return {
        output_text: JSON.stringify({
          isMovieReference: true,
          primaryTitle: "G2 THUNDER",
          alternativeTitles: [],
          year: "",
          language: "Telugu",
          castHints: ["Adivi Sesh"],
          confidence: 0.9,
          evidence: "G2 THUNDER",
        }),
      };
    });
    const mockAi: GeminiInteractionsClientLike = { interactions: { create: createSpy } };

    const res = await resolveSharedLinkServer({
      url: "https://www.youtube.com/watch?v=zE9yQVobnp4",
      userText: "", // bare link
      fetchImpl: mockFetch,
      aiClient: mockAi,
      bypassCache: true,
    });

    expect(res.ok).toBe(true);
    expect(createSpy).toHaveBeenCalledTimes(3); // extraction + alias (unsure) + vision cross-check
    expect(res.vision?.movie_title).toBe("Goodachari 2");
    expect(res.canonical?.tmdbId).toBe(811946);
    expect(tmdbQueries).toContain("Goodachari 2");
  });

  it("retries transient TMDB failures with backoff before giving up", async () => {
    process.env.TMDB_API_KEY = "test-tmdb-key";
    let tmdbCalls = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("api.themoviedb.org")) {
        tmdbCalls += 1;
        if (tmdbCalls <= 2) {
          return new Response("temporarily unavailable", { status: 503 });
        }
        return new Response(
          JSON.stringify({
            results: [{ id: 1618208, title: "George Krish", release_date: "2027-01-14" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const res = await searchTmdbMovieSuggestion("George Krish", undefined, mockFetch);
    expect(tmdbCalls).toBe(3);
    expect(res[0]?.tmdbId).toBe(1618208);
  });

  it("orders short acronym titles behind their expanded alternative for TMDB lookup", async () => {
    expect(orderTitlesForTmdb(["G2", "Goodachari 2"])).toEqual(["Goodachari 2", "G2"]);
    process.env.TMDB_API_KEY = "test-tmdb-key";
    const queries: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      const q = u.searchParams.get("query") || "";
      queries.push(q);
      if (q === "Goodachari 2") {
        return new Response(
          JSON.stringify({
            results: [
              { id: 811946, title: "Goodachari 2", original_language: "te", popularity: 2 },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          results: [{ id: 154600, title: "G-2", original_language: "en", popularity: 1 }],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const res = await resolveTmdbCanonicalForTitles(["G2", "Goodachari 2"], undefined, mockFetch);
    expect(queries[0]).toBe("Goodachari 2");
    expect(res.canonical?.tmdbId).toBe(811946);
    expect(res.canonical?.matchConfidence).toBeGreaterThan(0.9);
  });
});
