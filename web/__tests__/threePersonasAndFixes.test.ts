import { describe, expect, it, vi } from "vitest";
import { HOME_RAIL_ORDER_CONFIG, isBedtimeMovie } from "@/lib/categoryRails";
import { buildPersonaSummary } from "@/lib/decisionClient";
import { createEmptyProfileData, getProfileStorageMode } from "@/lib/profileStore";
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
    genres: ["Thriller", "Crime", "Mystery"],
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
    { name: "Telugu Guest (Aarav)", lang: "te" as const, liked: [101], disliked: [102], id: "guest_te_01" },
    { name: "Hindi Guest (Priya)", lang: "hi" as const, liked: [201], disliked: [202], id: "guest_hi_02" },
    { name: "English Guest (Daniel)", lang: "en" as const, liked: [301], disliked: [302], id: "guest_en_03" },
  ];

  it("keeps all 3 language guest personas strictly device-local with zero central DB calls", async () => {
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

  it("adapts recommendations per persona language and excludes disliked movies", () => {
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
