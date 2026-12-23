import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildMovieDerivedIndex,
  formatDubbedLabel,
  isMalayalamTeluguDub,
  isTamilTeluguDub,
  resolveMovieArtwork,
  sanitizeImageUrl,
  selectTmdbImageWidth,
} from "@/lib/artworkSegregation";
import {
  createDefaultPrimaryProfile,
  createGuestProfile,
  createProfile,
  isGuestProfile,
  resetProfileData,
} from "@/lib/profileStore";
import { parseSearchIntent, searchMoviesWithNearby } from "@/lib/smartSearch";
import {
  findHorizontalRailSibling,
  isTvBackKeyEvent,
} from "@/lib/spatialNav";
import {
  DEFAULT_UI_PREFERENCES,
  normalizeUiPreferences,
} from "@/lib/uiPreferences";
import type { CatalogMeta, Movie } from "@/lib/types";

const DATA_DIR = path.resolve(process.cwd(), "public/data");

describe("Exported Malayalam & Tamil Telugu-dubbed catalog invariants", () => {
  it("exports Malayalam & Tamil Telugu-dubbed IDs and Underrated South Gems in meta.json and catalog-dubs.json", () => {
    const meta = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, "meta.json"), "utf8")
    ) as CatalogMeta;
    const dubs = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, "catalog-dubs.json"), "utf8")
    ) as Movie[];

    expect(Array.isArray(meta.telugu_dubbed_ml)).toBe(true);
    expect(Array.isArray(meta.telugu_dubbed_ta)).toBe(true);
    expect(Array.isArray(meta.underrated_gems)).toBe(true);
    expect((meta.telugu_dubbed_ml || []).length).toBeGreaterThanOrEqual(20);
    expect((meta.telugu_dubbed_ta || []).length).toBeGreaterThanOrEqual(20);
    expect((meta.underrated_gems || []).length).toBeGreaterThanOrEqual(20);
    expect(dubs.length).toBeGreaterThanOrEqual(40);

    const seenIds = new Set<number>();
    for (const mv of dubs) {
      expect(seenIds.has(mv.id)).toBe(false);
      seenIds.add(mv.id);
      expect(Number(mv.year)).toBeGreaterThanOrEqual(2000);
      expect(mv.is_released).toBe(true);
    }

    const mlCount = dubs.filter(isMalayalamTeluguDub).length;
    const taCount = dubs.filter(isTamilTeluguDub).length;
    expect(mlCount).toBeGreaterThanOrEqual(20);
    expect(taCount).toBeGreaterThanOrEqual(20);
  });

  it("matches Malayalam and Tamil dubbed queries in smartSearch", () => {
    const dubs = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, "catalog-dubs.json"), "utf8")
    ) as Movie[];

    const intent = parseSearchIntent("malayalam thriller dubbed in telugu");
    expect(intent.langs).toContain("ml");
    expect(intent.langs).toContain("te");
    expect(intent.wantsDubbed).toBe(true);

    const res = searchMoviesWithNearby(dubs, "malayalam thriller dubbed in telugu", {
      directLimit: 10,
    });
    expect(res.directMatches.length).toBeGreaterThan(0);
    expect(res.directMatches.some((m) => m.movie.lang_code === "ml")).toBe(true);

    const taRes = searchMoviesWithNearby(dubs, "tamil action dubbed", {
      directLimit: 10,
    });
    expect(taRes.directMatches.length).toBeGreaterThan(0);
    expect(taRes.directMatches.some((m) => m.movie.lang_code === "ta")).toBe(true);
  });
});

describe("5-Tier Apple TV Artwork Segregation & Pre-Computed Index", () => {
  const sampleMovie: Movie = {
    id: 999001,
    title: "Premalu",
    year: "2024",
    lang_code: "ml",
    language: "Malayalam",
    is_dub: true,
    dub_lang: "te",
    score: "8.1",
    score_num: 8.1,
    bayesian_quality: 0.84,
    vote_count: 22000,
    genres: ["Comedy", "Romance"],
    moods: ["light", "feel-good"],
    categories: ["telugu_dubbed"],
    platforms: ["Aha", "JioHotstar"],
    poster_url: "https://image.tmdb.org/t/p/w500/sample_poster.jpg",
    backdrop_url: "https://image.tmdb.org/t/p/w1280/sample_backdrop.jpg",
    is_released: true,
    actions: [],
    social: {},
    classifier: {},
  };

  it("enforces HTTPS image allowlist and rejects javascript:/http: URLs", () => {
    expect(sanitizeImageUrl("https://image.tmdb.org/t/p/w500/abc.jpg")).toBe(
      "https://image.tmdb.org/t/p/w500/abc.jpg"
    );
    expect(sanitizeImageUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeImageUrl("http://insecure.example.com/a.jpg")).toBeNull();
  });

  it("selects resolution-appropriate TMDB image widths per tier", () => {
    expect(selectTmdbImageWidth(sampleMovie.backdrop_url, "hero_backdrop", false)).toContain("/w1280/");
    expect(selectTmdbImageWidth(sampleMovie.backdrop_url, "hero_backdrop", true)).toContain("/w780/");
    expect(selectTmdbImageWidth(sampleMovie.poster_url, "theatrical_poster", true)).toContain("/w342/");
    expect(selectTmdbImageWidth(sampleMovie.poster_url, "still_frame", false)).toContain("/w780/");
  });

  it("uses ambient pillarbox fallback when a 16:9 still frame lacks a backdrop", () => {
    const noBackdrop: Movie = { ...sampleMovie, backdrop_url: "" };
    const art = resolveMovieArtwork(noBackdrop, "still_frame");
    expect(art.needsPillarbox).toBe(true);
    expect(art.aspectClass).toBe("aspect-video");
    expect(art.src).toContain("sample_poster.jpg");
  });

  it("formats dubbed labels cleanly and builds pre-computed derived index", () => {
    expect(formatDubbedLabel(sampleMovie)).toBe("Malayalam · Telugu Dub");
    const index = buildMovieDerivedIndex([sampleMovie]);
    const entry = index.get(sampleMovie.id);
    expect(entry).toBeDefined();
    expect(entry?.availableInIndia).toBe(true);
    expect(entry?.dubLabel).toBe("Malayalam · Telugu Dub");
  });
});

describe("Smart TV Spatial Navigation & Multi-Vendor Back Keys", () => {
  it("recognizes Tizen Return (10009), webOS Back (461), Android TV Back (4/GoBack), and Escape", () => {
    expect(isTvBackKeyEvent({ key: "Escape", keyCode: 27 })).toBe(true);
    expect(isTvBackKeyEvent({ key: "GoBack", keyCode: 0 })).toBe(true);
    expect(isTvBackKeyEvent({ key: "BrowserBack", keyCode: 0 })).toBe(true);
    expect(isTvBackKeyEvent({ key: "Unidentified", keyCode: 10009 })).toBe(true);
    expect(isTvBackKeyEvent({ key: "Unidentified", keyCode: 461 })).toBe(true);
    expect(isTvBackKeyEvent({ key: "Unidentified", keyCode: 4 })).toBe(true);
    expect(isTvBackKeyEvent({ key: "Enter", keyCode: 13 })).toBe(false);
  });

  it("moves O(1) horizontally across rail siblings without scanning the full DOM", () => {
    if (typeof document === "undefined") return;
    const rail = document.createElement("div");
    rail.setAttribute("data-rail-id", "test-rail");
    const btn1 = document.createElement("button");
    btn1.setAttribute("data-rail-item", "true");
    const btn2 = document.createElement("button");
    btn2.setAttribute("data-rail-item", "true");
    const btn3 = document.createElement("button");
    btn3.setAttribute("data-rail-item", "true");
    rail.append(btn1, btn2, btn3);
    document.body.appendChild(rail);

    expect(findHorizontalRailSibling(btn1, "right")).toBe(btn2);
    expect(findHorizontalRailSibling(btn2, "right")).toBe(btn3);
    expect(findHorizontalRailSibling(btn3, "right")).toBeNull();
    expect(findHorizontalRailSibling(btn2, "left")).toBe(btn1);
    expect(findHorizontalRailSibling(btn1, "left")).toBeNull();

    rail.remove();
  });
});

describe("Apple TV UI Preferences & Guest vs Account Settings Boundaries", () => {
  it("normalizes partial/invalid UI preferences safely", () => {
    const normalized = normalizeUiPreferences({
      navLayout: "drawer",
      continueWatchingArt: "poster",
      textScale: "large",
      reduceTransparency: true,
      reduceMotion: true,
      autoMinimizeBar: false,
      autoPlayHero: false,
      pinnedOtts: ["Netflix", "Aha"],
    });
    expect(normalized.navLayout).toBe("drawer");
    expect(normalized.continueWatchingArt).toBe("poster");
    expect(normalized.textScale).toBe("large");
    expect(normalized.reduceTransparency).toBe(true);
    expect(normalized.pinnedOtts).toEqual(["Netflix", "Aha"]);

    const fallback = normalizeUiPreferences({
      navLayout: "invalid" as unknown as typeof DEFAULT_UI_PREFERENCES.navLayout,
    });
    expect(fallback.navLayout).toBe(DEFAULT_UI_PREFERENCES.navLayout);
  });

  it("classifies unlocked Anjani & Guest profiles as Guest, while Google & password-locked profiles get full Account settings", () => {
    const defaultAnjani = createDefaultPrimaryProfile();
    expect(isGuestProfile(defaultAnjani)).toBe(true);

    const guest = createGuestProfile("Visitor");
    expect(isGuestProfile(guest)).toBe(true);

    const lockedHousehold = createProfile("Anjani", "pbkdf2_sha256$120000$salt$hash");
    expect(isGuestProfile(lockedHousehold)).toBe(false);

    const googleProfile = {
      ...createDefaultPrimaryProfile(),
      id: "google-usr-99",
      name: "Anjani Kumar",
      accountType: "google" as const,
      email: "anjani@example.com",
    };
    expect(isGuestProfile(googleProfile)).toBe(false);

    const dirtyGuest = {
      ...guest,
      data: { ...guest.data, ratings: { "101": 5 }, watchlist: [101] },
    };
    const reset = resetProfileData(dirtyGuest);
    expect(reset.data.ratings).toEqual({});
    expect(reset.data.watchlist).toEqual([]);
  });
});
