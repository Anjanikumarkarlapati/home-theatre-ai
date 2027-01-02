import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const WEB_ROOT = resolve(__dirname, "..");

// Minimal stateful React hook harness so we can test useGeminiVoiceMic end-to-end without @testing-library/react
const hookState = {
  slots: [] as unknown[],
  cursor: 0,
  cleanups: [] as Array<() => void>,
  reset() {
    this.slots = [];
    this.cursor = 0;
    this.cleanups = [];
  },
  beginRender() {
    this.cursor = 0;
  },
};

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = hookState.cursor++;
      if (!(idx in hookState.slots)) {
        hookState.slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (val: T | ((prev: T) => T)) => {
        hookState.slots[idx] =
          typeof val === "function"
            ? (val as (prev: T) => T)(hookState.slots[idx] as T)
            : val;
      };
      return [hookState.slots[idx] as T, setState] as const;
    },
    useRef: <T,>(initial: T) => {
      const idx = hookState.cursor++;
      if (!(idx in hookState.slots)) {
        hookState.slots[idx] = { current: initial };
      }
      return hookState.slots[idx] as { current: T };
    },
    useCallback: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
    useEffect: (effect: () => void | (() => void)) => {
      const idx = hookState.cursor++;
      if (!(idx in hookState.slots)) {
        hookState.slots[idx] = true;
        const cleanup = effect();
        if (typeof cleanup === "function") hookState.cleanups.push(cleanup);
      }
    },
  };
});

import {
  DEFAULT_VERCEL_API_URL,
  getWebApiBase,
  getWebApiUrl,
  isCrossOriginWebApi,
} from "@/lib/apiClient";
import {
  applyWatchlistCrdtOp,
  createLwwSet,
  lwwHas,
  lwwValues,
  mergeRatingsWithHlc,
  mergeWatchlistCrdtStates,
} from "@/lib/hlcSync";
import { isFallbackEligibleVoiceError, NlpApiError } from "@/lib/nlpClient";
import {
  appendShareHistoryEntry,
  resolveShareViaPipeline,
} from "@/lib/shareMatcher";
import { useGeminiVoiceMic } from "@/lib/useGeminiVoiceMic";
import type { Movie } from "@/lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2024",
    score: "8.1",
    lang_code: "te",
    original_language: "te",
    audio_languages: ["te"],
    is_dubbed: false,
    is_released: true,
    genres: ["Thriller"],
    moods: ["intense"],
    categories: ["thriller"],
    platforms: ["Netflix"],
    overview: "",
    director: "Chidambaram",
    cast: "Soubin Shahir",
    actions: [],
    social: {},
    classifier: {},
    bayesian_quality: 0.85,
    ...overrides,
  };
}

const SAMPLE_CATALOG: Movie[] = [
  makeMovie({ id: 1001, title: "Manjummel Boys", year: "2024", original_language: "ml" }),
  makeMovie({ id: 1002, title: "Premalu", year: "2024", original_language: "ml" }),
  makeMovie({ id: 1003, title: "RRR", year: "2022", original_language: "te" }),
  makeMovie({ id: 1004, title: "12th Fail", year: "2023", original_language: "hi" }),
  makeMovie({ id: 1005, title: "Interstellar", year: "2014", original_language: "en" }),
  makeMovie({ id: 1006, title: "Arrival", year: "2016", original_language: "en" }),
];

describe("Search box & form focus styling (no red AI-slop)", () => {
  const smartSearchBox = readFileSync(join(WEB_ROOT, "components/SmartSearchBox.tsx"), "utf8");
  const appleSearchView = readFileSync(join(WEB_ROOT, "components/AppleSearchView.tsx"), "utf8");
  const searchResultsStage = readFileSync(join(WEB_ROOT, "components/SearchResultsStage.tsx"), "utf8");
  const conciergeCard = readFileSync(join(WEB_ROOT, "components/ConciergeReplyCard.tsx"), "utf8");
  const pageTsx = readFileSync(join(WEB_ROOT, "app/page.tsx"), "utf8");
  const remoteTsx = readFileSync(join(WEB_ROOT, "app/remote/page.tsx"), "utf8");
  const globalsCss = readFileSync(join(WEB_ROOT, "app/globals.css"), "utf8");

  it("removes jarring #E50914 focus borders/rings and harsh voice-listening banners", () => {
    for (const [name, src] of [
      ["SmartSearchBox.tsx", smartSearchBox],
      ["AppleSearchView.tsx", appleSearchView],
      ["SearchResultsStage.tsx", searchResultsStage],
      ["ConciergeReplyCard.tsx", conciergeCard],
      ["app/page.tsx", pageTsx],
      ["app/remote/page.tsx", remoteTsx],
    ] as const) {
      expect(src, name).not.toMatch(/focus:border-\[#E50914\]/i);
      expect(src, name).not.toMatch(/ring-1 ring-\[#E50914\]/i);
      expect(src, name).not.toMatch(/focus-visible:ring-\[#E50914\]/i);
      expect(src, name).not.toMatch(/hover:border-\[#E50914\]/i);
      expect(src, name).not.toMatch(/border-\[#E50914\]\/45/i);
      expect(src, name).not.toMatch(/bg-\[#E50914\]\/12/i);
    }

    expect(smartSearchBox).toContain("focus:border-white/40");
    expect(appleSearchView).toMatch(/focus-within:border-(white\/40|\[#E6B84C\])/);
    expect(pageTsx).toContain("focus:border-white/40");
    expect(globalsCss).toContain("--color-focus-ring: #f5c518;");
    expect(globalsCss).toContain("rgba(245, 197, 24, 0.72)");
  });

  it("uses crypto.randomUUID (no Math.random) in remote/page.tsx and wires hlcSync + platformAdapter in page.tsx", () => {
    expect(remoteTsx).not.toContain("Math.random()");
    expect(remoteTsx).toContain("crypto.randomUUID");
    expect(remoteTsx).toContain("getRandomValues");
    expect(pageTsx).toContain("@/lib/hlcSync");
    expect(pageTsx).toContain("@/lib/platformAdapter");
    expect(pageTsx).toContain("resolveShareViaPipeline");
    expect(pageTsx).toContain("getWebApiUrl");
  });
});

describe("Cross-origin Vercel API base routing for GitHub Pages", () => {
  const origWindow = globalThis.window;
  const origVercelUrl = process.env.NEXT_PUBLIC_VERCEL_API_URL;

  afterEach(() => {
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
    if (origVercelUrl === undefined) {
      delete process.env.NEXT_PUBLIC_VERCEL_API_URL;
    } else {
      process.env.NEXT_PUBLIC_VERCEL_API_URL = origVercelUrl;
    }
  });

  it("routes github.io hosts to DEFAULT_VERCEL_API_URL or NEXT_PUBLIC_VERCEL_API_URL", () => {
    (globalThis as { window?: unknown }).window = {
      location: {
        hostname: "anjanikumarkarlapati.github.io",
        origin: "https://anjanikumarkarlapati.github.io",
      },
    };
    delete process.env.NEXT_PUBLIC_VERCEL_API_URL;
    expect(getWebApiBase()).toBe(DEFAULT_VERCEL_API_URL);
    expect(isCrossOriginWebApi()).toBe(true);
    expect(getWebApiUrl("/api/nlp/transcribe/")).toBe(
      `${DEFAULT_VERCEL_API_URL}/api/nlp/transcribe/`
    );

    process.env.NEXT_PUBLIC_VERCEL_API_URL = "https://home-theatre-preview.vercel.app/";
    expect(getWebApiUrl("/api/resolve-shared-link/")).toBe(
      "https://home-theatre-preview.vercel.app/api/resolve-shared-link/"
    );
  });

  it("keeps localhost and Vercel origins same-origin relative", () => {
    process.env.NEXT_PUBLIC_VERCEL_API_URL = "https://home-theatre-ai.vercel.app";
    (globalThis as { window?: unknown }).window = {
      location: { hostname: "localhost", origin: "http://localhost:3000" },
    };
    expect(getWebApiBase()).toBe("");
    expect(isCrossOriginWebApi()).toBe(false);
    expect(getWebApiUrl("/api/nlp/transcribe/")).toContain("/api/nlp/transcribe/");
  });
});

describe("useGeminiVoiceMic automatic fallback on 404 / 503", () => {
  const origWindow = globalThis.window;
  const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const origMediaRecorder = globalThis.MediaRecorder;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    hookState.reset();
  });

  afterEach(() => {
    for (const c of hookState.cleanups) c();
    (globalThis as { window?: unknown }).window = origWindow;
    if (origNavigatorDesc) {
      Object.defineProperty(globalThis, "navigator", origNavigatorDesc);
    }
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = origMediaRecorder;
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it("classifies 404, 429, 503, network, and empty transcript errors as fallback-eligible", () => {
    expect(isFallbackEligibleVoiceError(new NlpApiError("Not Found", 404))).toBe(true);
    expect(isFallbackEligibleVoiceError(new NlpApiError("Service Unavailable", 503))).toBe(true);
    expect(isFallbackEligibleVoiceError(new NlpApiError("Rate limited", 429))).toBe(true);
    expect(isFallbackEligibleVoiceError(new NlpApiError("Network", 0))).toBe(true);
    expect(isFallbackEligibleVoiceError(new NlpApiError("Bad Request", 400))).toBe(false);
    expect(isFallbackEligibleVoiceError(new Error("Failed to fetch"))).toBe(true);
  });

  it("falls back to browser SpeechRecognition with interimResults=true when /api/nlp/transcribe returns 404 or 503", async () => {
    for (const statusCode of [404, 503]) {
      hookState.reset();
      const speechInstances: Array<{
        lang: string;
        interimResults: boolean;
        onstart: (() => void) | null;
        onresult: ((ev: { results: ArrayLike<{ isFinal?: boolean; 0?: { transcript?: string } }> }) => void) | null;
        onend: (() => void) | null;
        start: ReturnType<typeof vi.fn>;
        stop: ReturnType<typeof vi.fn>;
        abort: ReturnType<typeof vi.fn>;
      }> = [];

      class FakeSpeechRecognition {
        lang = "";
        interimResults = false;
        continuous = false;
        maxAlternatives = 1;
        onstart: (() => void) | null = null;
        onresult: ((ev: { results: ArrayLike<{ isFinal?: boolean; 0?: { transcript?: string } }> }) => void) | null = null;
        onerror: ((ev: { error?: string }) => void) | null = null;
        onend: (() => void) | null = null;
        start = vi.fn(() => {
          this.onstart?.();
        });
        stop = vi.fn(() => {
          this.onend?.();
        });
        abort = vi.fn();
        constructor() {
          speechInstances.push(this);
        }
      }

      const stopTrack = vi.fn();
      let activeRecorder: FakeMediaRecorder | null = null;
      class FakeMediaRecorder {
        state: "inactive" | "recording" = "inactive";
        ondataavailable: ((ev: { data: Blob }) => void) | null = null;
        onstop: (() => Promise<void> | void) | null = null;
        static isTypeSupported = () => true;
        constructor() {
          activeRecorder = this;
        }
        start() {
          this.state = "recording";
        }
        stop() {
          this.state = "inactive";
          this.ondataavailable?.({ data: new Blob([new Uint8Array(600)], { type: "audio/webm" }) });
          void this.onstop?.();
        }
      }

      (globalThis as { window?: unknown }).window = {
        location: { hostname: "localhost", origin: "http://localhost:3000" },
        SpeechRecognition: FakeSpeechRecognition,
      };
      Object.defineProperty(globalThis, "navigator", {
        value: {
          mediaDevices: {
            getUserMedia: vi.fn().mockResolvedValue({
              getTracks: () => [{ stop: stopTrack, onended: null }],
              getAudioTracks: () => [{ stop: stopTrack, onended: null }],
            }),
          },
        },
        configurable: true,
      });
      (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeMediaRecorder;
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: `HTTP ${statusCode}` }), {
          status: statusCode,
          headers: { "Content-Type": "application/json" },
        })
      ) as typeof fetch;

      const onTranscript = vi.fn();
      const onInterimTranscript = vi.fn();
      const onFallback = vi.fn();
      const onError = vi.fn();

      const render = () => {
        hookState.beginRender();
        return useGeminiVoiceMic({
          languageHint: "te-in",
          autoStopOnSilence: false,
          fallbackToBrowserSpeech: true,
          onTranscript,
          onInterimTranscript,
          onFallback,
          onError,
        });
      };

      // 1) Start recording
      render().toggle();
      await Promise.resolve();
      await Promise.resolve();
      expect(activeRecorder).not.toBeNull();
      expect(activeRecorder!.state).toBe("recording");

      // 2) Stop recording -> hits /api/nlp/transcribe (404/503) -> falls back to browser SpeechRecognition
      render().toggle();
      await new Promise((r) => setTimeout(r, 25));

      expect(stopTrack).toHaveBeenCalled();
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
      expect(speechInstances).toHaveLength(1);
      expect(speechInstances[0].interimResults).toBe(true);
      expect(speechInstances[0].lang).toBe("te-IN");

      // 3) Interim + final speech result resolves cleanly
      speechInstances[0].onresult?.({
        results: [{ isFinal: false, 0: { transcript: "Manjummel" } }],
      });
      expect(onInterimTranscript).toHaveBeenCalledWith("Manjummel");

      speechInstances[0].onresult?.({
        results: [{ isFinal: true, 0: { transcript: "Manjummel Boys" } }],
      });
      expect(onTranscript).toHaveBeenCalledTimes(1);
      expect(onTranscript.mock.calls[0][0]).toBe("Manjummel Boys");
    }
  });
});

describe("Social link paste -> verify -> watchlist pipeline across 6 platforms", () => {
  const byId = new Map(SAMPLE_CATALOG.map((m) => [m.id, m]));

  it("verifies and resolves all 6 platforms and records deduplicated share history", async () => {
    const cases = [
      {
        text: "Must watch Manjummel Boys 2024 https://www.instagram.com/reel/AbCd123/?igsh=xyz",
        platform: "instagram",
        expectedMovieId: 1001,
      },
      {
        text: "Loved Premalu 2024 https://www.threads.net/@filmclub/post/DC123456",
        platform: "threads",
        expectedMovieId: 1002,
      },
      {
        text: "Watch RRR 2022 https://www.facebook.com/watch/987654321/?fbclid=abc",
        platform: "facebook",
        expectedMovieId: 1003,
      },
      {
        text: "12th Fail 2023 masterpiece movie https://x.com/cinephile/status/112233",
        platform: "x",
        expectedMovieId: 1004,
      },
      {
        text: "Interstellar 2014 trailer https://youtu.be/zSWdZVtXT7E?si=tracking",
        platform: "youtube",
        expectedMovieId: 1005,
      },
      {
        text: "Arrival 2016 ending explained https://www.tiktok.com/@cinema/video/7450000111222",
        platform: "tiktok",
        expectedMovieId: 1006,
      },
    ] as const;

    let history = [] as ReturnType<typeof appendShareHistoryEntry>;
    const fetchMock = vi.fn();

    for (const c of cases) {
      const res = await resolveShareViaPipeline({
        raw: { text: c.text },
        catalog: SAMPLE_CATALOG,
        moviesById: byId,
        resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
        matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
        isSignedIn: true,
        crossOrigin: true,
        fetchImpl: fetchMock as typeof fetch,
      });

      expect(res.ok).toBe(true);
      expect(res.validated?.sourcePlatform).toBe(c.platform);
      expect(res.resolution?.topMatch?.movie.id).toBe(c.expectedMovieId);
      expect(res.resolution?.tier).toBe("auto_add");

      history = appendShareHistoryEntry(history, {
        url: res.validated!.url,
        sourceHost: res.validated!.sourceHost,
        sourcePlatform: res.validated!.sourcePlatform,
        movieId: c.expectedMovieId,
        movieTitle: res.resolution!.topMatch!.movie.title,
        movieYear: String(res.resolution!.topMatch!.movie.year),
        confidence: res.resolution!.bestConfidence,
        addedAt: 1700000000000,
      });
    }

    expect(history).toHaveLength(6);
    // Re-adding same url + movieId deduplicates cleanly
    const dup = appendShareHistoryEntry(history, {
      url: history[0].url,
      sourceHost: history[0].sourceHost,
      sourcePlatform: history[0].sourcePlatform,
      movieId: history[0].movieId,
      movieTitle: history[0].movieTitle,
      movieYear: history[0].movieYear,
      confidence: history[0].confidence,
      addedAt: 1700000005000,
    });
    expect(dup).toHaveLength(6);
  });

  it("calls cross-origin resolver for bare links and falls back to Pending Share Inbox when server returns no match", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, mode: "pending", reason: "No movie signals found." }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    const res = await resolveShareViaPipeline({
      raw: { text: "https://www.instagram.com/reel/Opaque999/" },
      catalog: SAMPLE_CATALOG,
      moviesById: byId,
      resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
      matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
      isSignedIn: false,
      crossOrigin: true,
      fetchImpl: fetchMock as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://home-theatre-ai.vercel.app/api/resolve-shared-link/"
    );
    expect(fetchMock.mock.calls[0][1]?.credentials).toBe("omit");
    expect(res.ok).toBe(true);
    expect(res.resolution?.tier).toBe("pending");
    expect(res.serverResolvedReason).toBe("No movie signals found.");
  });
});

describe("hlcSync watchlist CRDT & LWW ratings merge helpers", () => {
  it("merges concurrent phone and laptop watchlist mutations deterministically", () => {
    const phone0 = { set: createLwwSet([1001], "phone", 1_000), clock: null };
    const laptop0 = { set: createLwwSet([1001], "laptop", 1_000), clock: null };

    const phone1 = applyWatchlistCrdtOp(phone0, 1002, true, "phone", 2_000);
    const laptop1 = applyWatchlistCrdtOp(laptop0, 1001, false, "laptop", 3_000);

    const merged = mergeWatchlistCrdtStates(phone1, laptop1, "phone", 4_000);
    expect(lwwHas(merged.set, 1001)).toBe(false);
    expect(lwwHas(merged.set, 1002)).toBe(true);
    expect(lwwValues(merged.set)).toEqual([1002]);

    const ratingsMerged = mergeRatingsWithHlc(
      { "1001": 4, "1002": 5 },
      { "1001": 100, "1002": 500 },
      { "1001": 2, "1003": 4 },
      { "1001": 300, "1003": 200 }
    );
    expect(ratingsMerged.ratings).toEqual({ "1001": 2, "1002": 5, "1003": 4 });
    expect(ratingsMerged.ratingTs).toEqual({ "1001": 300, "1002": 500, "1003": 200 });
  });
});
