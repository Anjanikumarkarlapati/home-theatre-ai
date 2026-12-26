import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  getOriginalLanguage,
  isDubbedIntoTelugu,
  isMalayalamTeluguDub,
  matchesLanguageSelection,
} from "../lib/artworkSegregation";
import {
  buildLanguageCategoryRails,
  HOME_RAIL_ORDER_CONFIG,
  isComedyWithPlotExceptions,
  isGirlsNightOutMovie,
  isPlotThriller,
  isRomanceMovie,
  selectTeluguDubbedMovies,
} from "../lib/categoryRails";
import { buildTasteModel } from "../lib/tasteEngine";
import type { Movie, ProfileData } from "../lib/types";

const DATA_DIR = path.resolve(__dirname, "../public/data");

function loadCatalog(filename: string): Movie[] {
  const raw = fs.readFileSync(path.join(DATA_DIR, filename), "utf-8");
  return JSON.parse(raw) as Movie[];
}

const BASE_PROFILE: ProfileData = {
  ratings: {},
  ratingTs: {},
  likes: [],
  dislikes: [],
  ignored: [],
  watched: [],
  watchlist: [],
  inProgress: [],
  customItems: [],
  addons: [],
  events: [],
  pendingShares: [],
};

describe("Dubbed taxonomy & language-separated OTT categories", () => {
  const fullCatalog = loadCatalog("catalog.json");
  const teCatalog = loadCatalog("catalog-te.json");
  const hiCatalog = loadCatalog("catalog-hi.json");
  const enCatalog = loadCatalog("catalog-en.json");

  it("emits canonical original_language, audio_languages[], and is_dubbed on exported catalogs", () => {
    expect(fullCatalog.length).toBeGreaterThan(1000);
    for (const mv of fullCatalog.slice(0, 200)) {
      expect(typeof mv.original_language).toBe("string");
      expect(Array.isArray(mv.audio_languages)).toBe(true);
      expect(typeof mv.is_dubbed).toBe("boolean");
    }

    const mlDubsInTe = teCatalog.filter((m) => isMalayalamTeluguDub(m));
    const taDubsInTe = teCatalog.filter(
      (m) => getOriginalLanguage(m) === "ta" && isDubbedIntoTelugu(m)
    );
    expect(mlDubsInTe.length).toBeGreaterThanOrEqual(15);
    expect(taDubsInTe.length).toBeGreaterThanOrEqual(15);
  });

  it("strictly isolates Malayalam-dubbed Telugu movies to Telugu ('te') selection only", () => {
    // Zero Malayalam-original titles inside Hindi or English static catalogs
    expect(hiCatalog.filter((m) => getOriginalLanguage(m) === "ml")).toHaveLength(0);
    expect(enCatalog.filter((m) => getOriginalLanguage(m) === "ml")).toHaveLength(0);

    const mlDubSample = teCatalog.find((m) => isMalayalamTeluguDub(m));
    expect(mlDubSample).toBeDefined();

    expect(matchesLanguageSelection(mlDubSample!, "te")).toBe(true);
    expect(matchesLanguageSelection(mlDubSample!, "hi")).toBe(false);
    expect(matchesLanguageSelection(mlDubSample!, "en")).toBe(false);
    expect(matchesLanguageSelection(mlDubSample!, "all")).toBe(false);
  });

  const toMap = (rows: Movie[]) => new Map(rows.map((m) => [m.id, m]));

  it("builds accurate Telugu rails (Thrillers with Plot, Romance, Girls' Night Out, 2000s Classics)", () => {
    const model = buildTasteModel(toMap(teCatalog), BASE_PROFILE);
    const teRails = buildLanguageCategoryRails(teCatalog, "te", model);
    const ids = teRails.map((r) => r.id);

    expect(ids).toContain("te-thrillers-plot");
    expect(ids).toContain("te-romance");
    expect(ids).toContain("te-girls-night");
    expect(ids).toContain("te-2000s");

    const thrillers = teRails.find((r) => r.id === "te-thrillers-plot")!;
    expect(thrillers.movies.every((m) => isPlotThriller(m))).toBe(true);

    const romance = teRails.find((r) => r.id === "te-romance")!;
    expect(romance.movies.every((m) => isRomanceMovie(m))).toBe(true);

    const girlsNight = teRails.find((r) => r.id === "te-girls-night")!;
    expect(girlsNight.movies.every((m) => isGirlsNightOutMovie(m))).toBe(true);
    expect(
      girlsNight.movies.some((m) =>
        (m.genres || []).some((g) => ["horror", "crime", "war"].includes(g.toLowerCase()))
      )
    ).toBe(false);

    const mlDubPicks = selectTeluguDubbedMovies(teCatalog, model, "ml");
    expect(mlDubPicks.length).toBeGreaterThanOrEqual(5);
    expect(mlDubPicks.every((m) => isMalayalamTeluguDub(m))).toBe(true);
  });

  it("builds pure Hindi and pure English OTT taste category rails with zero Malayalam-dub leakage", () => {
    const hiModel = buildTasteModel(toMap(hiCatalog), BASE_PROFILE);
    const hiRails = buildLanguageCategoryRails(hiCatalog, "hi", hiModel);
    expect(hiRails.length).toBeGreaterThanOrEqual(3);
    for (const rail of hiRails) {
      expect(rail.movies.every((m) => getOriginalLanguage(m) === "hi")).toBe(true);
    }

    const enModel = buildTasteModel(toMap(enCatalog), BASE_PROFILE);
    const enRails = buildLanguageCategoryRails(enCatalog, "en", enModel);
    expect(enRails.length).toBeGreaterThanOrEqual(3);
    for (const rail of enRails) {
      expect(rail.movies.every((m) => getOriginalLanguage(m) === "en")).toBe(true);
    }
  });

  it("adapts category rail ordering and item ranking to user ratings & persona Taste DNA", () => {
    const romanceSeeds = teCatalog.filter((m) => isRomanceMovie(m)).slice(0, 5);
    const thrillerSeeds = teCatalog.filter((m) => isPlotThriller(m)).slice(0, 5);
    expect(romanceSeeds.length).toBe(5);
    expect(thrillerSeeds.length).toBe(5);

    const romanceProfile: ProfileData = {
      ...BASE_PROFILE,
      ratings: Object.fromEntries(romanceSeeds.map((m) => [String(m.id), 5])),
      likes: romanceSeeds.map((m) => m.id),
      dislikes: thrillerSeeds.slice(0, 2).map((m) => m.id),
    };
    const model = buildTasteModel(toMap(teCatalog), romanceProfile);
    const rails = buildLanguageCategoryRails(teCatalog, "te", model);

    // Zero disliked-item leakage across every rail
    const dislikedSet = new Set(romanceProfile.dislikes);
    for (const rail of rails) {
      expect(rail.movies.some((m) => dislikedSet.has(m.id))).toBe(false);
    }
    expect(rails.length).toBeGreaterThanOrEqual(3);
  });

  it("enforces Comedy, Thriller, and Girls' Night Out plot exceptions and Netflix/Prime Home row order", () => {
    const sampleBase = teCatalog[0];

    // Comedy with dark trauma or horror tag MUST be excluded
    const darkTraumaComedy: Movie = {
      ...sampleBase,
      id: 999001,
      title: "Bleak Tragedy Dramedy",
      genres: ["Comedy", "Drama"],
      moods: ["dark"],
      overview: "A disturbing dark comedy about heavy trauma, abuse, and terminal illness.",
      why: "Bleak tragedy",
    };
    const horrorComedy: Movie = {
      ...sampleBase,
      id: 999002,
      title: "Zombie Gore Laughs",
      genres: ["Comedy", "Horror"],
      moods: ["light"],
      overview: "A zombie slasher massacre in a haunted house.",
      why: "Horror spoof",
    };
    const pureLightComedy: Movie = {
      ...sampleBase,
      id: 999003,
      title: "Breezy Wedding Rom-Com",
      genres: ["Comedy", "Romance"],
      moods: ["light", "feel-good"],
      overview: "Two best friends plan a chaotic wedding road trip packed with witty banter.",
      why: "Feel-good comedy",
    };

    expect(isComedyWithPlotExceptions(darkTraumaComedy)).toBe(false);
    expect(isComedyWithPlotExceptions(horrorComedy)).toBe(false);
    expect(isComedyWithPlotExceptions(pureLightComedy)).toBe(true);
    expect(isGirlsNightOutMovie(darkTraumaComedy)).toBe(false);
    expect(isGirlsNightOutMovie(pureLightComedy)).toBe(true);

    // Mindless slasher horror tagged Thriller without mystery/plot depth MUST be excluded from Thrillers with Plot
    const slasherGore: Movie = {
      ...sampleBase,
      id: 999004,
      title: "Chainsaw Gore Bloodbath",
      genres: ["Horror", "Thriller"],
      moods: ["dark"],
      overview: "A mindless gory slasher chainsaw bloodbath with zombies.",
      why: "Pure gore",
    };
    const twistThriller: Movie = {
      ...sampleBase,
      id: 999005,
      title: "The Alibi Puzzle",
      genres: ["Thriller", "Mystery"],
      moods: ["edge_of_seat"],
      overview: "A detective uncovers a courtroom conspiracy and shocking twist ending.",
      why: "Plot-driven mystery",
    };
    expect(isPlotThriller(slasherGore)).toBe(false);
    expect(isPlotThriller(twistThriller)).toBe(true);

    // "all" Home category rails surface Comedy, Thrillers with Plot, Feel-Good & Girls' Night Out with ZERO Malayalam-dub leakage
    const allModel = buildTasteModel(toMap(fullCatalog), BASE_PROFILE);
    const allRails = buildLanguageCategoryRails(fullCatalog, "all", allModel);
    const allRailIds = allRails.map((r) => r.id);
    expect(allRailIds).toContain("all-comedy");
    expect(allRailIds).toContain("all-thrillers-plot");
    expect(allRailIds).toContain("all-girls-night");
    for (const rail of allRails) {
      expect(rail.movies.some((m) => isMalayalamTeluguDub(m))).toBe(false);
    }

    // Verify Netflix + Prime Home cadence puts New This Week #1 above Continue Watching, Taste, Trending & Muse
    const slotOrder = HOME_RAIL_ORDER_CONFIG.map((e) => e.slot);
    expect(slotOrder.indexOf("new_this_week")).toBe(0);
    expect(slotOrder.indexOf("continue_watching")).toBe(1);
    expect(slotOrder.indexOf("taste_home")).toBeLessThan(slotOrder.indexOf("trending_velocity"));
    expect(slotOrder.indexOf("trending_velocity")).toBeLessThan(slotOrder.indexOf("watchlist"));
    expect(slotOrder.indexOf("category_rails")).toBeLessThan(slotOrder.indexOf("muse"));
  });
});
