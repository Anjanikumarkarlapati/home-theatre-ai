import { describe, expect, it, vi } from "vitest";
import { HOME_RAIL_ORDER_CONFIG, isBedtimeMovie } from "@/lib/categoryRails";
import { buildPersonaSummary } from "@/lib/decisionClient";
import { createEmptyProfileData, getProfileStorageMode } from "@/lib/profileStore";
import { createRateLimiter, getClientIp } from "@/lib/server/rateLimit";
import { extractAndValidateSharePayload } from "@/lib/shareMatcher";
import { searchMoviesWithNearby } from "@/lib/smartSearch";
import { flushSyncQueue } from "@/lib/syncQueue";
import { buildTasteModel, rankTasteHome, tasteDailyKey } from "@/lib/tasteEngine";
import type { Movie, Profile } from "@/lib/types";

const SAMPLE_CATALOG: Movie[] = [
  {
    id: 101,
    title: "Hi Nanna",
    year: "2023",
    is_released: true,
    bayesian_quality: 8.1,
    lang_code: "te",
    original_language: "te",
    genres: ["Drama", "Family", "Romance"],
    moods: ["warm", "feel-good", "romance"],
    categories: ["family"],
    platforms: ["Netflix"],
    overview: "A loving father and his daughter navigate heartfelt family secrets.",
    score: "8.2",
    runtime: 150,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 102,
    title: "HIT: The First Case",
    year: "2020",
    is_released: true,
    bayesian_quality: 7.7,
    lang_code: "te",
    original_language: "te",
    genres: ["Action", "Thriller", "Crime"],
    moods: ["intense", "thriller"],
    categories: ["thriller"],
    platforms: ["Prime Video"],
    overview: "A sharp detective investigates a mysterious disappearance with twist endings.",
    score: "7.8",
    runtime: 124,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 103,
    title: "RRR",
    year: "2022",
    is_released: true,
    bayesian_quality: 8.4,
    lang_code: "te",
    original_language: "te",
    genres: ["Action", "Thriller", "Drama"],
    moods: ["intense", "thriller"],
    categories: ["action"],
    platforms: ["Netflix"],
    overview: "Two revolutionaries fight against colonial oppression with high-octane action.",
    score: "8.5",
    runtime: 187,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 104,
    title: "Agent",
    year: "2023",
    is_released: true,
    bayesian_quality: 7.9,
    lang_code: "te",
    original_language: "te",
    genres: ["Action", "Thriller"],
    moods: ["intense", "thriller"],
    categories: ["action"],
    platforms: ["SonyLIV"],
    overview: "An undercover operative goes rogue on a high-stakes mission.",
    score: "8.0",
    runtime: 156,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 201,
    title: "12th Fail",
    year: "2023",
    is_released: true,
    bayesian_quality: 8.8,
    lang_code: "hi",
    original_language: "hi",
    genres: ["Drama"],
    moods: ["feel-good", "warm", "nostalgic"],
    categories: ["drama"],
    platforms: ["JioHotstar"],
    overview: "An inspiring story of perseverance and friendship.",
    score: "8.9",
    runtime: 147,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 202,
    title: "Tumbbad",
    year: "2018",
    is_released: true,
    bayesian_quality: 8.1,
    lang_code: "hi",
    original_language: "hi",
    genres: ["Horror", "Fantasy"],
    moods: ["dark", "gritty"],
    categories: ["horror"],
    platforms: ["Prime Video"],
    overview: "A chilling dark folklore horror tale.",
    score: "8.2",
    runtime: 104,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 203,
    title: "Zindagi Na Milegi Dobara",
    year: "2011",
    is_released: true,
    bayesian_quality: 8.2,
    lang_code: "hi",
    original_language: "hi",
    genres: ["Drama", "Family"],
    moods: ["feel-good", "warm", "light"],
    categories: ["drama"],
    platforms: ["Netflix"],
    overview: "Three friends take a heartfelt road trip across Spain.",
    score: "8.3",
    runtime: 155,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 301,
    title: "Chef",
    year: "2014",
    is_released: true,
    bayesian_quality: 7.2,
    lang_code: "en",
    original_language: "en",
    genres: ["Comedy", "Drama", "Family"],
    moods: ["feel-good", "light", "warm"],
    categories: ["comedy"],
    platforms: ["Prime Video"],
    overview: "A chef starts a food truck road trip with his son full of comfort and laughter.",
    score: "7.3",
    runtime: 114,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 302,
    title: "Knives Out",
    year: "2019",
    is_released: true,
    bayesian_quality: 7.8,
    lang_code: "en",
    original_language: "en",
    genres: ["Mystery", "Crime", "Comedy"],
    moods: ["thriller", "light"],
    categories: ["mystery"],
    platforms: ["Netflix"],
    overview: "A detective unravels a clever murder mystery with twists.",
    score: "7.9",
    runtime: 130,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 303,
    title: "Interstellar",
    year: "2014",
    is_released: true,
    bayesian_quality: 8.6,
    lang_code: "en",
    original_language: "en",
    genres: ["Sci-Fi", "Mystery", "Drama"],
    moods: ["intense", "thriller"],
    categories: ["scifi"],
    platforms: ["Prime Video"],
    overview: "Explorers travel through a wormhole to ensure humanity's survival.",
    score: "8.7",
    runtime: 169,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 304,
    title: "Arrival",
    year: "2016",
    is_released: true,
    bayesian_quality: 8.0,
    lang_code: "en",
    original_language: "en",
    genres: ["Sci-Fi", "Mystery"],
    moods: ["intense", "thriller"],
    categories: ["scifi"],
    platforms: ["Netflix"],
    overview: "A linguist races to decode alien communications before global conflict erupts.",
    score: "8.1",
    runtime: 116,
    actions: [],
    social: {},
    classifier: {},
  },
];

function makeGuestPersona(id: string, name: string, liked: number[], disliked: number[]): Profile {
  const data = createEmptyProfileData();
  data.likes = liked;
  data.dislikes = disliked;
  data.ratings = Object.fromEntries(liked.map((mid) => [String(mid), 5]));
  data.watched = liked;
  data.events = liked.map((mid, idx) => ({
    client_event_id: `ev-${id}-${mid}-${idx}`,
    type: "rate",
    item_id: mid,
    value: 5,
    ts: Date.now(),
    synced: false,
  }));
  return {
    id,
    name,
    isPrimary: false,
    passwordHash: null,
    accountType: "guest",
    createdAt: Date.now(),
    data,
  };
}

describe("3-Persona Guest Isolation & Core Fixes", () => {
  const personas = [
    {
      name: "Telugu Action/Thriller Guest (Aarav)",
      lang: "te" as const,
      genres: ["Action", "Thriller"],
      liked: [103],
      expectedTopId: 102,
      disliked: [104],
      id: "guest_te_01",
    },
    {
      name: "Hindi Feel-Good/Drama Guest (Priya)",
      lang: "hi" as const,
      genres: ["Drama"],
      liked: [201],
      expectedTopId: 203,
      disliked: [202],
      id: "guest_hi_02",
    },
    {
      name: "English Sci-Fi/Mystery Guest (Daniel)",
      lang: "en" as const,
      genres: ["Sci-Fi", "Mystery"],
      liked: [303],
      expectedTopId: 304,
      disliked: [302],
      id: "guest_en_03",
    },
  ];

  it("keeps all 3 language+genre guest personas strictly device-local with zero central DB calls", async () => {
    const sendEvents = vi.fn(async () => ({ acked_ids: [] }));
    const sendImpressions = vi.fn(async () => ({ acked_ids: [] }));

    for (const p of personas) {
      const profile = makeGuestPersona(p.id, p.name, p.liked, p.disliked);
      expect(getProfileStorageMode(profile)).toBe("device_local");

      const res = await flushSyncQueue({
        optInEnabled: true,
        storageMode: getProfileStorageMode(profile),
        events: profile.data.events,
        impressions: [],
        transport: { sendEvents, sendImpressions },
      });

      expect(res.attempted).toBe(false);
      expect(sendEvents).not.toHaveBeenCalled();
      expect(sendImpressions).not.toHaveBeenCalled();
    }
  });

  it("ranks matching language+genre movies first and strictly suppresses disliked movies per persona", () => {
    const byId = new Map(SAMPLE_CATALOG.map((m) => [m.id, m]));
    const dailyKey = tasteDailyKey(new Date("2026-12-24T12:00:00Z"));

    for (const p of personas) {
      const profile = makeGuestPersona(p.id, p.name, p.liked, p.disliked);
      const model = buildTasteModel(byId, profile.data);
      const recs = rankTasteHome(SAMPLE_CATALOG, model, dailyKey, 10, {
        activeLang: p.lang,
        activeMood: "ALL",
        activePlatform: "ALL",
      });
      expect(recs.length).toBeGreaterThan(0);
      expect(recs[0]?.id).toBe(p.expectedTopId);
      expect(recs[0]?.original_language).toBe(p.lang);
      const topGenres = recs[0]?.genres ?? [];
      expect(p.genres.some((g) => topGenres.includes(g))).toBe(true);

      const recIds = new Set(recs.map((m) => m.id));
      for (const badId of p.disliked) {
        expect(recIds.has(badId)).toBe(false);
      }

      const summary = buildPersonaSummary(model, {
        preferredLang: p.lang,
        dislikedGenres: ["Horror"],
        dislikedTitles: [byId.get(p.disliked[0])!.title],
      });
      expect(summary).toContain(`Preferred Language: ${p.lang}`);
      expect(summary).toContain("Avoid Genres: Horror");
    }
  });

  it("enforces shared per-IP rate limiting and header precedence cleanly", () => {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2 });
    expect(limiter.check("203.0.113.10")).toEqual({ allowed: true, retryAfterSec: 0 });
    expect(limiter.check("203.0.113.10")).toEqual({ allowed: true, retryAfterSec: 0 });

    const blocked = limiter.check("203.0.113.10");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);

    // Separate IP remains allowed
    expect(limiter.check("203.0.113.11")).toEqual({ allowed: true, retryAfterSec: 0 });

    limiter.clear();
    expect(limiter.check("203.0.113.10")).toEqual({ allowed: true, retryAfterSec: 0 });

    const prevVercel = process.env.VERCEL;
    const prevTrustProxy = process.env.HT_TRUST_PROXY;
    try {
      // Fail-closed off Vercel without HT_TRUST_PROXY=true (prevents header spoofing)
      delete process.env.VERCEL;
      delete process.env.HT_TRUST_PROXY;
      expect(
        getClientIp(
          new Headers({
            "x-vercel-forwarded-for": "198.51.100.1, 10.0.0.1",
            "x-real-ip": "198.51.100.2",
            "x-forwarded-for": "198.51.100.3",
          })
        )
      ).toBe("local");

      // On Vercel, x-vercel-forwarded-for is trusted first
      process.env.VERCEL = "1";
      expect(
        getClientIp(
          new Headers({
            "x-vercel-forwarded-for": "198.51.100.1, 10.0.0.1",
            "x-real-ip": "198.51.100.2",
            "x-forwarded-for": "198.51.100.3",
          })
        )
      ).toBe("198.51.100.1");

      // Behind a trusted reverse proxy (HT_TRUST_PROXY=true), use rightmost trusted XFF hop or x-real-ip
      delete process.env.VERCEL;
      process.env.HT_TRUST_PROXY = "true";
      expect(
        getClientIp(
          new Headers({
            "x-real-ip": "198.51.100.2",
          })
        )
      ).toBe("198.51.100.2");
      expect(
        getClientIp(new Headers({ "x-forwarded-for": "198.51.100.3, 198.51.100.4" }))
      ).toBe("198.51.100.4");
      expect(getClientIp(new Headers())).toBe("local");
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevTrustProxy === undefined) delete process.env.HT_TRUST_PROXY;
      else process.env.HT_TRUST_PROXY = prevTrustProxy;
    }
  });

  it("supports search across all 3 personas and validates Instagram reel share payloads", () => {
    expect(searchMoviesWithNearby(SAMPLE_CATALOG, "Hi Nanna", { activeLang: "te" }).directMatches[0]?.movie.id).toBe(101);
    expect(searchMoviesWithNearby(SAMPLE_CATALOG, "12th Fail", { activeLang: "hi" }).directMatches[0]?.movie.id).toBe(201);
    expect(searchMoviesWithNearby(SAMPLE_CATALOG, "Chef", { activeLang: "en" }).directMatches[0]?.movie.id).toBe(301);

    const share = extractAndValidateSharePayload({
      text: "Must watch movie https://www.instagram.com/reel/Cx123456789/",
    });
    expect(share.ok).toBe(true);
    expect(share.sourceHost).toContain("instagram");
  });

  it("uses unified Dubbed Movies label and curates Bedtime movies without horror/gore", () => {
    const dubbedSlot = HOME_RAIL_ORDER_CONFIG.find((e) => e.slot === "telugu_dubbed");
    expect(dubbedSlot?.label).toBe("Dubbed Movies");

    expect(isBedtimeMovie(SAMPLE_CATALOG.find((m) => m.id === 101)!)).toBe(true);
    expect(isBedtimeMovie(SAMPLE_CATALOG.find((m) => m.id === 301)!)).toBe(true);
    expect(isBedtimeMovie(SAMPLE_CATALOG.find((m) => m.id === 202)!)).toBe(false);
  });
});
