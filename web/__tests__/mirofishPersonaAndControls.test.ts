import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  buildCatalogKnowledgeGraphSummary,
  inferUserPersona,
  MIROFISH_PERSONAS,
  runMiroFishSimulationLoop,
} from "../lib/mirofishPersonaEngine";
import { buildTasteModel } from "../lib/tasteEngine";
import {
  handleSmartBack,
  hasNativeVoiceSearch,
  normalizeTvKey,
  startNativeVoiceSearch,
} from "../lib/tvBridge";
import { findHorizontalRailSibling, isTvBackKeyEvent } from "../lib/spatialNav";
import type { CatalogMeta, Movie, ProfileData } from "../lib/types";

const DATA_DIR = path.resolve(__dirname, "../public/data");
const CATALOG: Movie[] = JSON.parse(
  fs.readFileSync(path.join(DATA_DIR, "catalog.json"), "utf8")
);
const META: CatalogMeta = JSON.parse(
  fs.readFileSync(path.join(DATA_DIR, "meta.json"), "utf8")
);

function emptyProfile(overrides: Partial<ProfileData> = {}): ProfileData {
  return {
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
    ...overrides,
  };
}

describe("MiroFish Persona Engine & Closed-Loop Convergence", () => {
  it("constructs a rich catalog knowledge graph from the real 1,350-title catalog", () => {
    const graph = buildCatalogKnowledgeGraphSummary(CATALOG);
    expect(graph.movieCount).toBeGreaterThanOrEqual(1300);
    expect(graph.directorNodes).toBeGreaterThan(200);
    expect(graph.actorNodes).toBeGreaterThan(500);
    expect(graph.genreNodes).toBeGreaterThanOrEqual(10);
    expect(graph.platformNodes).toBeGreaterThanOrEqual(5);
    expect(graph.teluguDubCount).toBeGreaterThanOrEqual(40);
  });

  it("converges across all 6 MiroFish personas over 3 iterative rounds with zero invariant violations", () => {
    const report = runMiroFishSimulationLoop(CATALOG, META, {
      rounds: 3,
      now: new Date("2026-12-28T21:30:00+05:30"),
    });

    expect(report.personaResults.length).toBe(MIROFISH_PERSONAS.length);
    expect(report.failedChecks).toEqual([]);
    expect(report.allPersonasConverged).toBe(true);
    expect(report.overallScore).toBeGreaterThanOrEqual(72);

    for (const res of report.personaResults) {
      expect(res.allInvariantsPassed).toBe(true);
      expect(res.surpriseNonRepeatRate).toBe(1);
      expect(res.predictedTopPicks.length).toBeGreaterThanOrEqual(3);
      for (const round of res.rounds) {
        expect(round.zeroDislikeLeakage).toBe(true);
        expect(round.year2000Compliant).toBe(true);
        expect(round.releasedCompliant).toBe(true);
        expect(round.weeknightStrictSub2h).toBe(true);
        expect(round.newThisWeekChronological).toBe(true);
        expect(round.surpriseRepeated).toBe(false);
        expect(round.voiceSearchHitCount).toBeGreaterThan(0);
      }
    }
  }, 15_000);

  it("infers distinct tailor-made user personas from live ratings, language, and device context", () => {
    const byId = new Map<number, Movie>(CATALOG.map((m) => [m.id, m]));

    // 1. Telugu Thriller Buff
    const thrillerIds = CATALOG.filter(
      (m) =>
        m.is_released !== false &&
        Number(m.year) >= 2000 &&
        (m.lang_code === "te" || m.language === "Telugu") &&
        (m.genres || []).some((g) => g.toLowerCase() === "thriller" || g.toLowerCase() === "mystery")
    )
      .slice(0, 4)
      .map((m) => m.id);
    const thrillerProfile = emptyProfile({
      ratings: Object.fromEntries(thrillerIds.map((id) => [String(id), 5])),
      likes: thrillerIds,
    });
    const thrillerModel = buildTasteModel(byId, thrillerProfile);
    const inferredThriller = inferUserPersona(thrillerProfile, thrillerModel, {
      activeLang: "te",
      isTv: false,
      now: new Date("2026-12-28T19:00:00+05:30"),
    });
    expect(inferredThriller.persona.id).toBe("telugu_thriller_buff");
    expect(inferredThriller.confidence).toBeGreaterThanOrEqual(65);
    expect(inferredThriller.personalizedGreeting).toContain("Thriller Tactician");

    // 2. Living-Room TV Elder (Hindi drama/family on TV)
    const hindiFamilyIds = CATALOG.filter(
      (m) =>
        m.is_released !== false &&
        Number(m.year) >= 2000 &&
        (m.lang_code === "hi" || m.language === "Hindi") &&
        (m.genres || []).some((g) => g.toLowerCase() === "drama" || g.toLowerCase() === "family")
    )
      .slice(0, 4)
      .map((m) => m.id);
    const elderProfile = emptyProfile({
      ratings: Object.fromEntries(hindiFamilyIds.map((id) => [String(id), 5])),
      likes: hindiFamilyIds,
    });
    const elderModel = buildTasteModel(byId, elderProfile);
    const inferredElder = inferUserPersona(elderProfile, elderModel, {
      activeLang: "hi",
      isTv: true,
      now: new Date("2026-12-28T18:30:00+05:30"),
    });
    expect(inferredElder.persona.id).toBe("tv_living_room_elder");
    expect(inferredElder.persona.quickSingleButtonAction).toBe("voice");

    // 3. Late-Night Weeknight Crisp-Watch Viewer (English Sci-Fi/Thriller at 23:00 on mobile)
    const sciFiIds = CATALOG.filter(
      (m) =>
        m.is_released !== false &&
        Number(m.year) >= 2000 &&
        (m.lang_code === "en" || m.language === "English") &&
        (m.genres || []).some((g) => g.toLowerCase() === "sci-fi" || g.toLowerCase() === "science fiction" || g.toLowerCase() === "thriller")
    )
      .slice(0, 4)
      .map((m) => m.id);
    const lateProfile = emptyProfile({
      ratings: Object.fromEntries(sciFiIds.map((id) => [String(id), 5])),
      likes: sciFiIds,
    });
    const lateModel = buildTasteModel(byId, lateProfile);
    const inferredLate = inferUserPersona(lateProfile, lateModel, {
      activeLang: "en",
      isTv: false,
      isMobile: true,
      now: new Date("2026-12-28T23:00:00+05:30"),
    });
    expect(inferredLate.persona.id).toBe("late_night_quick_watcher");
    expect(inferredLate.persona.quickSingleButtonAction).toBe("weeknight");
  });
});

describe("Single-Button, Mic/Voice & Smart TV Remote Controls", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("normalizes Android TV, Fire TV, Samsung Tizen, and LG webOS hardware keys accurately", () => {
    expect(normalizeTvKey("ArrowLeft", 21)).toEqual({ type: "left" });
    expect(normalizeTvKey("ArrowRight", 22)).toEqual({ type: "right" });
    expect(normalizeTvKey("ArrowUp", 19)).toEqual({ type: "up" });
    expect(normalizeTvKey("ArrowDown", 20)).toEqual({ type: "down" });

    // DPAD_CENTER & OK variants
    expect(normalizeTvKey("Unidentified", 23)).toEqual({ type: "confirm" });
    expect(normalizeTvKey("Enter", 66)).toEqual({ type: "confirm" });
    expect(normalizeTvKey("Select", 160)).toEqual({ type: "confirm" });

    // Multi-vendor Back keys
    expect(normalizeTvKey("GoBack", 4)).toEqual({ type: "back" });
    expect(normalizeTvKey("Back", 461)).toEqual({ type: "back" });
    expect(normalizeTvKey("XF86Back", 10009)).toEqual({ type: "back" });
    expect(isTvBackKeyEvent({ key: "Escape", keyCode: 27 })).toBe(true);
    expect(isTvBackKeyEvent({ key: "Unidentified", keyCode: 461 })).toBe(true);
    expect(isTvBackKeyEvent({ key: "Unidentified", keyCode: 10009 })).toBe(true);

    // Hardware Voice / Search mic key on TV remotes
    expect(normalizeTvKey("BrowserSearch", 84)).toEqual({ type: "voice" });
    expect(normalizeTvKey("Search", 84)).toEqual({ type: "voice" });
    expect(normalizeTvKey("MediaSearch", 0)).toEqual({ type: "voice" });

    // Number mood jump shortcuts 1-9
    expect(normalizeTvKey("3", 51)).toEqual({ type: "shortcut", digit: 3 });
  });

  it("executes 3-tier Smart Back priority (modal -> active filters -> scroll to top)", () => {
    let modalOpen = true;
    let filtersActive = true;
    let scrolled = true;
    const calls: string[] = [];

    const ctx = {
      hasOpenModal: () => modalOpen,
      closeModal: () => {
        modalOpen = false;
        calls.push("close_modal");
      },
      hasActiveFilter: () => filtersActive,
      resetFilters: () => {
        filtersActive = false;
        calls.push("reset_filters");
      },
      isScrolledDown: () => scrolled,
      scrollToTop: () => {
        scrolled = false;
        calls.push("scroll_top");
      },
    };

    expect(handleSmartBack(ctx)).toBe("modal");
    expect(handleSmartBack(ctx)).toBe("filters");
    expect(handleSmartBack(ctx)).toBe("top");
    expect(handleSmartBack(ctx)).toBe("noop");
    expect(calls).toEqual(["close_modal", "reset_filters", "scroll_top"]);
  });

  it("detects and invokes native Android TV voice search bridge when present", () => {
    vi.stubGlobal("window", {});
    expect(hasNativeVoiceSearch()).toBe(false);
    expect(startNativeVoiceSearch()).toBe(false);

    const startVoiceSearch = vi.fn();
    const hasVoiceSearch = vi.fn(() => true);
    vi.stubGlobal("window", { HTAndroidBridge: { hasVoiceSearch, startVoiceSearch } });

    expect(hasNativeVoiceSearch()).toBe(true);
    expect(startNativeVoiceSearch()).toBe(true);
    expect(hasVoiceSearch).toHaveBeenCalledTimes(1);
    expect(startVoiceSearch).toHaveBeenCalledTimes(1);
  });

  it("navigates numbered and boolean data-rail-item siblings in O(1) for TV D-pad Left/Right", () => {
    const makeItem = (attrs: Record<string, string>) => {
      const el = {
        attrs,
        closest: (sel: string) => (sel === "[data-rail-id]" ? rail : null),
        hasAttribute: (name: string) => name in attrs,
        getAttribute: (name: string) => attrs[name] ?? null,
      };
      return el as unknown as HTMLElement;
    };

    const items: HTMLElement[] = [];
    const rail = {
      querySelectorAll: (sel: string) => {
        expect(sel).toBe("[data-rail-item], [data-movie-id]");
        return items;
      },
    };

    const btn0 = makeItem({ "data-rail-item": "0" });
    const btn1 = makeItem({ "data-rail-item": "1" });
    const btn2 = makeItem({ "data-rail-item": "true" });
    items.push(btn0, btn1, btn2);

    expect(findHorizontalRailSibling(btn0, "right")).toBe(btn1);
    expect(findHorizontalRailSibling(btn1, "right")).toBe(btn2);
    expect(findHorizontalRailSibling(btn2, "left")).toBe(btn1);
    expect(findHorizontalRailSibling(btn0, "left")).toBeNull();
  });
});
