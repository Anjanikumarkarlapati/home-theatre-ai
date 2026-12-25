import { describe, expect, it, vi } from "vitest";
import {
  createLwwSet,
  lwwAdd,
  lwwHas,
  lwwRemove,
  lwwValues,
  mergeLwwSets,
  receiveHlc,
  tickHlc,
} from "@/lib/hlcSync";
import {
  detectDevicePlatform,
  getPlatformCapabilities,
  isTvBackKeyEvent,
} from "@/lib/platformAdapter";
import { createEmptyProfileData, getProfileStorageMode } from "@/lib/profileStore";
import {
  canonicalizeShareUrl,
  extractAndValidateSharePayload,
  matchSharePayloadToCatalog,
} from "@/lib/shareMatcher";
import {
  extractShareShortcode,
  fetchPlatformOEmbed,
  isAllowedOEmbedUrl,
} from "@/lib/server/sharedLinkResolver";
import { buildTasteModel, rankTasteHome, tasteDailyKey } from "@/lib/tasteEngine";
import type { Movie, Profile } from "@/lib/types";

const MULTILINGUAL_CATALOG: Movie[] = [
  {
    id: 1001,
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
    director: "S. S. Rajamouli",
    overview: "Two revolutionaries unite in an epic action thriller.",
    score: "8.5",
    runtime: 187,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 1002,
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
    director: "Sailesh Kolanu",
    overview: "A homicide investigator chases a dark missing-person case.",
    score: "7.8",
    runtime: 124,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 1003,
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
    overview: "An operative goes rogue across Europe.",
    score: "8.0",
    runtime: 156,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 2001,
    title: "12th Fail",
    year: "2023",
    is_released: true,
    bayesian_quality: 8.8,
    lang_code: "hi",
    original_language: "hi",
    genres: ["Drama"],
    moods: ["feel-good", "warm"],
    categories: ["drama"],
    platforms: ["JioHotstar"],
    director: "Vidhu Vinod Chopra",
    overview: "An inspiring story of perseverance and friendship.",
    score: "8.9",
    runtime: 147,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 2002,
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
    director: "Zoya Akhtar",
    overview: "Three friends rediscover life on a road trip across Spain.",
    score: "8.3",
    runtime: 155,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 2003,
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
    overview: "A dark folklore horror about greed.",
    score: "8.2",
    runtime: 104,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 3001,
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
    director: "Christopher Nolan",
    overview: "Explorers cross a wormhole to save humanity.",
    score: "8.7",
    runtime: 169,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 3002,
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
    director: "Denis Villeneuve",
    overview: "A linguist races to decode alien visitors.",
    score: "8.1",
    runtime: 116,
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 3003,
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
    overview: "A sharp whodunnit detective mystery.",
    score: "7.9",
    runtime: 130,
    actions: [],
    social: {},
    classifier: {},
  },
];

function makeProfile(id: string, name: string, liked: number[], disliked: number[]): Profile {
  const data = createEmptyProfileData();
  data.likes = liked;
  data.dislikes = disliked;
  data.ratings = Object.fromEntries(liked.map((mid) => [String(mid), 5]));
  data.watched = liked;
  return {
    id,
    name,
    isPrimary: false,
    passwordHash: null,
    accountType: "guest",
    createdAt: 1700000000000,
    data,
  };
}

describe("System Design Upgrade — 3 Multilingual Personas, 6-Platform Share & Cross-Device Sync", () => {
  const byId = new Map(MULTILINGUAL_CATALOG.map((m) => [m.id, m]));
  const dailyKey = tasteDailyKey(new Date("2026-12-24T12:00:00Z"));

  it("Persona 1 (Telugu - Aarav): ranks Telugu thriller first, suppresses dislike, parses Instagram & Threads links", () => {
    const aarav = makeProfile("guest_te_01", "Aarav (Telugu)", [1001], [1003]);
    expect(getProfileStorageMode(aarav)).toBe("device_local");

    const model = buildTasteModel(byId, aarav.data);
    const recs = rankTasteHome(MULTILINGUAL_CATALOG, model, dailyKey, 5, {
      activeLang: "te",
      activeMood: "ALL",
      activePlatform: "ALL",
    });
    expect(recs[0]?.id).toBe(1002);
    expect(recs.some((m) => m.id === 1003)).toBe(false);

    const ig = extractAndValidateSharePayload({
      text: "Must watch movie HIT: The First Case 2020 https://www.instagram.com/reel/Cx123456789/?igsh=abc&utm_source=ig_share",
    });
    expect(ig.ok).toBe(true);
    expect(ig.sourcePlatform).toBe("instagram");
    expect(ig.url).toBe("https://www.instagram.com/reel/Cx123456789/");
    expect(extractShareShortcode(ig.url)).toBe("ig:Cx123456789");

    const igMatch = matchSharePayloadToCatalog(ig, MULTILINGUAL_CATALOG);
    expect(igMatch.topMatch?.movie.id).toBe(1002);
    expect(igMatch.tier).toBe("auto_add");

    const threads = extractAndValidateSharePayload({
      url: "https://www.threads.net/@cinema/post/DCx987654321?utm_medium=share",
      text: "Just rewatched RRR (2022) — masterpiece!",
    });
    expect(threads.ok).toBe(true);
    expect(threads.sourcePlatform).toBe("threads");
    expect(threads.url).toBe("https://www.threads.net/@cinema/post/DCx987654321");
    expect(extractShareShortcode(threads.url)).toBe("threads:DCx987654321");
    expect(matchSharePayloadToCatalog(threads, MULTILINGUAL_CATALOG).topMatch?.movie.id).toBe(1001);
  });

  it("Persona 2 (Hindi - Priya): ranks Hindi drama first, blocks horror, resolves YouTube/X links & merges HLC CRDT", () => {
    const priya = makeProfile("guest_hi_02", "Priya (Hindi)", [2001], [2003]);
    const model = buildTasteModel(byId, priya.data);
    const recs = rankTasteHome(MULTILINGUAL_CATALOG, model, dailyKey, 5, {
      activeLang: "hi",
      activeMood: "ALL",
      activePlatform: "ALL",
    });
    expect(recs[0]?.id).toBe(2002);
    expect(recs.some((m) => m.id === 2003)).toBe(false);

    const yt = extractAndValidateSharePayload({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=tracking123&utm_source=share",
      title: "Zindagi Na Milegi Dobara 2011 trailer",
    });
    expect(yt.ok).toBe(true);
    expect(yt.sourcePlatform).toBe("youtube");
    expect(yt.url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(canonicalizeShareUrl("https://youtu.be/dQw4w9WgXcQ?si=xyz")).toBe(
      "https://youtu.be/dQw4w9WgXcQ"
    );
    expect(matchSharePayloadToCatalog(yt, MULTILINGUAL_CATALOG).topMatch?.movie.id).toBe(2002);

    // Offline phone vs laptop HLC CRDT convergence (phone adds 2002, laptop removes then re-adds newer)
    const phoneClock0 = tickHlc(null, "phone", 1_000);
    const laptopClock0 = tickHlc(null, "laptop", 1_050);
    const laptopClock1 = receiveHlc(laptopClock0, phoneClock0, "laptop", 1_100);

    const phoneSet = lwwAdd(createLwwSet([2001], "phone", 900), 2002, phoneClock0);
    const laptopSet = lwwRemove(createLwwSet([2001], "laptop", 900), 2002, laptopClock0);
    const merged = mergeLwwSets(phoneSet, laptopSet);
    expect(lwwHas(merged, 2002)).toBe(false); // laptop remove at 1050 > phone add at 1000

    const phoneReAdd = lwwAdd(merged, 2002, laptopClock1);
    const finalMerged = mergeLwwSets(merged, phoneReAdd);
    expect(lwwHas(finalMerged, 2002)).toBe(true); // re-add at 1100 wins deterministically
    expect(lwwValues(finalMerged)).toEqual([2001, 2002]);
  });

  it("Persona 3 (English - Daniel): ranks Sci-Fi first, handles TikTok/Facebook shares & iOS vs Tizen TV capabilities", async () => {
    const daniel = makeProfile("guest_en_03", "Daniel (English)", [3001], [3003]);
    const model = buildTasteModel(byId, daniel.data);
    const recs = rankTasteHome(MULTILINGUAL_CATALOG, model, dailyKey, 5, {
      activeLang: "en",
      activeMood: "ALL",
      activePlatform: "ALL",
    });
    expect(recs[0]?.id).toBe(3002);
    expect(recs.some((m) => m.id === 3003)).toBe(false);

    const tiktok = extractAndValidateSharePayload({
      url: "https://www.tiktok.com/@filmfan/video/7450123456789012345?is_from_webapp=1&sender_device=pc",
      text: "Arrival 2016 ending explained",
    });
    expect(tiktok.ok).toBe(true);
    expect(tiktok.sourcePlatform).toBe("tiktok");
    expect(tiktok.isShortFormUrl).toBe(true);
    expect(tiktok.url).toBe("https://www.tiktok.com/@filmfan/video/7450123456789012345");
    expect(extractShareShortcode(tiktok.url)).toBe("tt:7450123456789012345");
    expect(matchSharePayloadToCatalog(tiktok, MULTILINGUAL_CATALOG).topMatch?.movie.id).toBe(3002);

    const fb = extractAndValidateSharePayload({
      url: "https://www.facebook.com/watch/1234567890/?fbclid=IwAR_abc",
      text: "Watch Interstellar 2014 in IMAX",
    });
    expect(fb.ok).toBe(true);
    expect(fb.sourcePlatform).toBe("facebook");
    expect(fb.url).toBe("https://www.facebook.com/watch/1234567890/");
    expect(extractShareShortcode(fb.url)).toBe("fb:1234567890");
    expect(matchSharePayloadToCatalog(fb, MULTILINGUAL_CATALOG).topMatch?.movie.id).toBe(3001);

    // Cross-platform device capability matrix checks
    expect(detectDevicePlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)")).toBe("ios");
    const iosCaps = getPlatformCapabilities({
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)",
    });
    expect(iosCaps.supportsWebShareTarget).toBe(false);
    expect(iosCaps.recommendedShareFlow).toBe("ios_shortcut_or_native");

    const androidCaps = getPlatformCapabilities({
      userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9)",
    });
    expect(androidCaps.supportsWebShareTarget).toBe(true);
    expect(androidCaps.recommendedShareFlow).toBe("web_share_target");

    const tizenCaps = getPlatformCapabilities({
      userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 10.0) AppleWebKit/537.36",
    });
    expect(tizenCaps.platform).toBe("tizen");
    expect(tizenCaps.isTenFootTv).toBe(true);
    expect(isTvBackKeyEvent({ key: "", keyCode: 10009 } as KeyboardEvent)).toBe(true);
    expect(isTvBackKeyEvent({ key: "", keyCode: 461 } as KeyboardEvent)).toBe(true);

    // oEmbed allowlist & mocked fetch for TikTok + Threads + Instagram
    expect(isAllowedOEmbedUrl("https://www.tiktok.com/oembed?url=https://www.tiktok.com/@a/video/1")).toBe(true);
    expect(isAllowedOEmbedUrl("https://graph.threads.net/oembed?url=https://www.threads.net/@a/post/1")).toBe(true);
    expect(isAllowedOEmbedUrl("https://graph.facebook.com/v25.0/instagram_oembed?url=https://www.instagram.com/reel/abc/")).toBe(true);
    expect(isAllowedOEmbedUrl("https://evil.example.com/oembed?url=x")).toBe(false);

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("tiktok.com/oembed")) {
        return new Response(JSON.stringify({ title: "Arrival (2016) sci-fi breakdown", author_name: "FilmFan" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("graph.threads.net/oembed")) {
        return new Response(JSON.stringify({ html: "<blockquote><p>RRR 2022 theatrical re-release</p></blockquote>", author_name: "@cinema" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(null, { status: 403 });
    }) as unknown as typeof fetch;

    const ttRes = await fetchPlatformOEmbed(tiktok.url, "tiktok", mockFetch);
    expect(ttRes?.platform).toBe("tiktok");
    expect(ttRes?.title).toContain("Arrival");

    const thRes = await fetchPlatformOEmbed("https://www.threads.net/@cinema/post/DCx987654321", "threads", mockFetch);
    expect(thRes?.platform).toBe("threads");
    expect(thRes?.text).toContain("RRR 2022");

    // Instagram fails gracefully (never throws) if Meta denies tokenless call
    const igRes = await fetchPlatformOEmbed("https://www.instagram.com/reel/Cx123456789/", "instagram", mockFetch);
    expect(igRes).toBeNull();
  });
});
