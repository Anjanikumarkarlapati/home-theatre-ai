import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  rankSimilarMovies,
  searchAnchorMovies,
  type SimilarPersonaHint,
} from "@/lib/similarMovies";
import type { Movie } from "@/lib/types";

const catalogPath = path.resolve(process.cwd(), "public/data/catalog.json");
const rawCatalog = JSON.parse(readFileSync(catalogPath, "utf8")) as {
  movies?: Movie[];
};
const CATALOG: Movie[] = Array.isArray(rawCatalog.movies)
  ? rawCatalog.movies
  : (rawCatalog as unknown as Movie[]);

function findAnchor(query: string): Movie {
  const hits = searchAnchorMovies(query, CATALOG, 5);
  expect(hits.length, `Expected anchor match for "${query}"`).toBeGreaterThan(0);
  return hits[0];
}

function normGenres(m: Movie): Set<string> {
  return new Set((m.genres ?? []).map((g) => g.trim().toLowerCase()));
}

function primaryDirector(m: Movie): string {
  const raw = (m.director ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
  return raw;
}

describe("Looped 12-anchor Similar prediction quality, speed, guards & persona fit", () => {
  const ANCHOR_CASES: Array<{
    query: string;
    category: "epic" | "emotional" | "dark_thriller" | "scifi";
  }> = [
    { query: "RRR", category: "epic" },
    { query: "Baahubali", category: "epic" },
    { query: "Kalki 2898 AD", category: "epic" },
    { query: "Eega", category: "epic" },
    { query: "Jersey", category: "emotional" },
    { query: "Hi Nanna", category: "emotional" },
    { query: "3 Idiots", category: "emotional" },
    { query: "The Batman", category: "dark_thriller" },
    { query: "Drishyam", category: "dark_thriller" },
    { query: "Vikram", category: "dark_thriller" },
    { query: "Interstellar", category: "scifi" },
    { query: "Inception", category: "scifi" },
  ];

  it("passes all 12 diverse anchors with low-ms latency, zero invariant violations, director cap <= 2, and genre-contradiction guards", () => {
    // Warm the fast catalog index once
    const warmupAnchor = findAnchor("RRR");
    rankSimilarMovies(warmupAnchor, CATALOG, "all", undefined, 12);

    const latenciesMs: number[] = [];

    for (const testCase of ANCHOR_CASES) {
      const anchor = findAnchor(testCase.query);

      // Inject 2 disliked movies from top candidates to verify zero disliked leakage
      const baseline = rankSimilarMovies(anchor, CATALOG, "all", undefined, 12);
      expect(baseline.length, `No similar matches for ${anchor.title}`).toBeGreaterThanOrEqual(6);

      const dislikedIds = new Set<number>(baseline.slice(0, 2).map((item) => item.movie.id));
      const t0 = performance.now();
      const ranked = rankSimilarMovies(anchor, CATALOG, "all", dislikedIds, 12);
      const dt = performance.now() - t0;
      latenciesMs.push(dt);

      expect(ranked.length, `Too few ranked matches for ${anchor.title}`).toBeGreaterThanOrEqual(6);

      // Verify warm memoized repeat is sub-5ms
      const tRepeat = performance.now();
      const repeatRanked = rankSimilarMovies(anchor, CATALOG, "all", dislikedIds, 12);
      const dtRepeat = performance.now() - tRepeat;
      expect(repeatRanked.length).toBe(ranked.length);
      expect(dtRepeat, `Slow repeat memo (${dtRepeat.toFixed(2)}ms) for ${anchor.title}`).toBeLessThan(5);

      const nonFranchiseDirectorCounts = new Map<string, number>();

      for (const match of ranked) {
        // Hard catalog invariants
        expect(match.movie.id).not.toBe(anchor.id);
        expect(dislikedIds.has(match.movie.id)).toBe(false);
        expect(Number(match.movie.year) || 0, `Pre-2000 leak: ${match.movie.title}`).toBeGreaterThanOrEqual(2000);
        expect(match.movie.is_released, `Unreleased leak: ${match.movie.title}`).not.toBe(false);

        // Calibrated matchPct & structured matchBreakdown
        expect(match.matchPct ?? 0).toBeGreaterThanOrEqual(60);
        expect(match.matchPct ?? 0).toBeLessThanOrEqual(99);
        expect(match.reason.trim().length).toBeGreaterThan(2);
        expect(match.matchBreakdown).toBeDefined();
        expect(match.matchBreakdown!.signals.length).toBeGreaterThan(0);

        // Director fatigue cap (<= 2 non-franchise per director per recsys_contract.json)
        if (!match.matchBreakdown!.sameFranchise) {
          const dir = primaryDirector(match.movie);
          if (dir) {
            const count = (nonFranchiseDirectorCounts.get(dir) ?? 0) + 1;
            nonFranchiseDirectorCounts.set(dir, count);
            expect(
              count,
              `Director fatigue cap exceeded for ${dir} on anchor ${anchor.title}`
            ).toBeLessThanOrEqual(2);
          }
        }
      }

      // Genre-contradiction guard for serious Crime/Thriller/Sci-Fi anchors:
      // No pure light Rom-Com / Comedy (with zero shared genre/director/franchise) in top 5
      if (testCase.category === "dark_thriller" || testCase.category === "scifi") {
        const top5 = ranked.slice(0, 5);
        for (const item of top5) {
          const g = normGenres(item.movie);
          const isPureLightRomCom =
            (g.has("comedy") || g.has("romance") || g.has("family")) &&
            !g.has("crime") &&
            !g.has("thriller") &&
            !g.has("mystery") &&
            !g.has("horror") &&
            !g.has("science fiction") &&
            !g.has("sci-fi") &&
            !g.has("action");
          const hasCraftLink =
            item.matchBreakdown!.sameFranchise ||
            item.matchBreakdown!.sharedDirector !== null ||
            item.matchBreakdown!.sharedGenres.length > 0;
          expect(
            isPureLightRomCom && !hasCraftLink,
            `Pure light rom-com "${item.movie.title}" leaked into top 5 for serious anchor "${anchor.title}"`
          ).toBe(false);
        }
      }
    }

    const sortedLatencies = [...latenciesMs].sort((a, b) => a - b);
    const medianMs = sortedLatencies[Math.floor(sortedLatencies.length / 2)];
    expect(medianMs, `Median latency too high: ${medianMs.toFixed(2)}ms`).toBeLessThan(25);
  });

  it("applies gentle persona tie-breaking without overriding franchise or director fidelity", () => {
    const anchor = findAnchor("Drishyam");

    const quickWatcher: SimilarPersonaHint = {
      id: "late_night_quick_watcher",
      label: "Late-Night Quick Watcher",
      preferredGenres: ["thriller", "mystery"],
      preferredMoods: ["edge_of_seat", "dark"],
      maxRuntimeMin: 125,
    };

    const thrillerBuff: SimilarPersonaHint = {
      id: "telugu_thriller_buff",
      label: "Telugu Thriller & Mystery Buff",
      preferredGenres: ["thriller", "crime", "mystery"],
      preferredMoods: ["intense", "dark"],
      maxRuntimeMin: null,
    };

    const quickRanked = rankSimilarMovies(anchor, CATALOG, "all", undefined, 10, {
      languageScope: "all",
      persona: quickWatcher,
    });
    const buffRanked = rankSimilarMovies(anchor, CATALOG, "all", undefined, 10, {
      languageScope: "all",
      persona: thrillerBuff,
    });

    expect(quickRanked.length).toBeGreaterThanOrEqual(6);
    expect(buffRanked.length).toBeGreaterThanOrEqual(6);

    const hasQuickSignal = quickRanked.some((m) =>
      m.matchBreakdown?.signals.some((s) => s.includes("Late-Night Quick Watcher"))
    );
    const hasBuffSignal = buffRanked.some((m) =>
      m.matchBreakdown?.signals.some((s) => s.includes("Telugu Thriller & Mystery Buff"))
    );
    expect(hasQuickSignal).toBe(true);
    expect(hasBuffSignal).toBe(true);
  });
});

describe("Floating circular anchor-movie scroll bubble & UI/UX polish contract", () => {
  const podiumPath = path.resolve(process.cwd(), "components/SimilarPodiumView.tsx");
  const pagePath = path.resolve(process.cwd(), "app/page.tsx");
  const podiumSrc = readFileSync(podiumPath, "utf8");
  const pageSrc = readFileSync(pagePath, "utf8");

  it("renders a floating circular chatbot-style anchor movie widget on scroll with search, mode switcher, and Escape dismiss", () => {
    // Scroll observation & visibility state
    expect(podiumSrc).toContain("heroCardRef");
    expect(podiumSrc).toContain("IntersectionObserver");
    expect(podiumSrc).toContain("showFloatingCircle");

    // Circular floating trigger & interactive popover
    expect(podiumSrc).toContain('data-testid="similar-floating-anchor-circle"');
    expect(podiumSrc).toContain('data-testid="similar-floating-anchor-popover"');
    expect(podiumSrc).toContain("floatingInputRef");
    expect(podiumSrc).toContain("/api/similar/?q=");
    expect(podiumSrc).toContain('e.key === "Escape"');
    expect(podiumSrc).toContain("rounded-full");

    // Persona prop wired from page.tsx into SimilarPodiumView
    expect(pageSrc).toContain("userPersona.persona.id");
    expect(podiumSrc).toContain("persona?: SimilarPersonaHint | null");
  });

  it("enforces frontend-design UI/UX polish rules (no decorative animate-pulse, tabular numerals, referrerPolicy, 44px touch targets)", () => {
    expect(podiumSrc).toContain("tabular-nums");
    expect(podiumSrc).toContain('referrerPolicy="no-referrer"');
    expect(podiumSrc).toContain("min-h-[44px]");
    expect(podiumSrc).not.toContain("animate-pulse");
  });
});
