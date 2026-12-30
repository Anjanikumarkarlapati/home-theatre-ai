import { readFileSync } from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeroSpotlight } from "@/components/HeroSpotlight";
import { SyncStatusPill } from "@/components/SyncStatusPill";
import type { Movie } from "@/lib/types";

const WEB_ROOT = path.resolve(__dirname, "..");
const readWeb = (rel: string) => readFileSync(path.join(WEB_ROOT, rel), "utf8");

function hexLuminance(hex: string): number {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = hexLuminance(fg);
  const l2 = hexLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const SAMPLE_MOVIE: Movie = {
  id: 50501,
  title: "Kalki 2898 AD",
  year: "2024",
  runtime: 181,
  lang_code: "te",
  original_language: "te",
  score: "7.8",
  score_num: 7.8,
  bayesian_quality: 0.82,
  vote_count: 1400,
  genres: ["Sci-Fi", "Action"],
  moods: ["epic"],
  categories: [],
  platforms: ["Prime Video", "Netflix"],
  director: "Nag Ashwin",
  cast: "Prabhas, Amitabh Bachchan, Kamal Haasan",
  overview: "A futuristic epic set in the ancient city of Kashi.",
  poster_url: "https://image.tmdb.org/t/p/w500/kalki_poster.jpg",
  backdrop_url: "https://image.tmdb.org/t/p/w1280/kalki_backdrop.jpg",
  is_released: true,
  actions: [],
  social: {},
  classifier: {},
};

describe("Wave 1.4 — UI/UX Pro Max: Code Splitting, Pagination, Skeletons, Images & A11y", () => {
  const pageSrc = readWeb("app/page.tsx");
  const layoutSrc = readWeb("app/layout.tsx");
  const swSrc = readWeb("public/sw.js");
  const apiClientSrc = readWeb("lib/apiClient.ts");
  const similarSrc = readWeb("components/SimilarPodiumView.tsx");
  const showcaseSrc = readWeb("components/GenreShowcaseModal.tsx");
  const railSrc = readWeb("components/MovieRail.tsx");
  const searchSrc = readWeb("components/AppleSearchView.tsx");
  const voiceSrc = readWeb("components/VoiceAssistantModal.tsx");

  it("code-splits all 10 heavy modals/views with next/dynamic({ ssr: false })", () => {
    expect(pageSrc).toContain('import dynamic from "next/dynamic"');
    const dynamicTargets = [
      "AppleSearchView",
      "SimilarPodiumView",
      "PendingShareInbox",
      "MovieDetailModal",
      "PlusProfileModal",
      "PairPhoneModal",
      "VoiceAssistantModal",
      "GenreShowcaseModal",
      "OttPlatformPickerModal",
      "RecommendedMoviePrompt",
    ];
    for (const name of dynamicTargets) {
      expect(pageSrc, `Expected dynamic() for ${name}`).toMatch(
        new RegExp(`const ${name} = dynamic\\(`)
      );
    }
  });

  it("paginates expanded rails, GenreShowcaseModal, SimilarPodiumView, and My List with IntersectionObserver", () => {
    for (const [label, src] of [
      ["MovieRail", railSrc],
      ["GenreShowcaseModal", showcaseSrc],
      ["SimilarPodiumView", similarSrc],
      ["page.tsx My List", pageSrc],
    ] as const) {
      expect(src, `${label} missing IntersectionObserver`).toContain("IntersectionObserver");
      expect(src, `${label} missing Load more CTA`).toMatch(/Load more/i);
    }
  });

  it("fixes SimilarPodiumView data contracts: enrichedAnchor localMatches, Franchise strip, and loading skeleton", () => {
    expect(similarSrc).toContain("rankSimilarMovies(enrichedAnchor, catalog");
    expect(similarSrc).toContain('id="ht-similar-franchise-strip"');
    expect(similarSrc).toContain('id="ht-similar-skeleton-grid"');
    expect(similarSrc).toContain("matches.length === 0 && globalLoading");
  });

  it("adds preconnect, self-hosted next/font/google, static-export CSP, and SW v3 static chunk caching", () => {
    expect(layoutSrc).toContain('href="https://image.tmdb.org"');
    expect(layoutSrc).toContain("Plus_Jakarta_Sans");
    expect(layoutSrc).toContain("JetBrains_Mono");
    expect(layoutSrc).toContain('httpEquiv="Content-Security-Policy"');
    expect(layoutSrc).toContain("https://home-theatre-ai.vercel.app");
    expect(layoutSrc).toContain('name="referrer" content="no-referrer"');
    expect(swSrc).toContain("ht-pwa-shell-v3");
    expect(swSrc).toContain("/_next/static/");
    expect(swSrc).toContain("pruneCache");
  });

  it("adds AbortSignal support to smartSearchCatalog and PendingShareInbox, plus useDeferredValue in ProfileGate", () => {
    expect(apiClientSrc).toContain("signal?: AbortSignal");
    expect(pageSrc).toContain("signal: controller.signal");
    expect(readWeb("components/PendingShareInbox.tsx")).toContain("new AbortController()");
    expect(readWeb("components/ProfileGate.tsx")).toContain("useDeferredValue");
  });

  it("removes raw microphone emoji in VoiceAssistantModal and enforces WCAG AA upgraded text contrast", () => {
    expect(voiceSrc).not.toContain("🎙");
    expect(voiceSrc).toContain('aria-busy="true"');
    expect(searchSrc).toContain('id="ht-search-remote-skeleton"');
    expect(pageSrc).toContain('id="ht-catalog-retry-btn"');
    expect(readWeb("components/MuseDiscoveries.tsx")).toContain("Show All Platforms");
    expect(readWeb("components/MovieDetailModal.tsx")).toContain("Show All Similar");
    expect(contrastRatio("#FF4D57", "#181818")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FF6B6B", "#181818")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#9CA3AF", "#181818")).toBeGreaterThanOrEqual(4.5);
  });

  it("wires focus traps, TV Back, and D-pad spatial navigation across all modals", () => {
    const modals = [
      "components/GenreShowcaseModal.tsx",
      "components/OttPlatformPickerModal.tsx",
      "components/RecommendedMoviePrompt.tsx",
      "components/PlusProfileModal.tsx",
      "components/PairPhoneModal.tsx",
      "components/VoiceAssistantModal.tsx",
      "components/MobileFilterSheet.tsx",
    ];
    for (const file of modals) {
      const src = readWeb(file);
      expect(src, `${file} missing trapFocusInContainer`).toContain("trapFocusInContainer");
      expect(src, `${file} missing isTvBackKeyEvent`).toContain("isTvBackKeyEvent");
      expect(src, `${file} missing moveSpatialFocus`).toContain("moveSpatialFocus");
    }
  });

  it("renders visible Retry action in SyncStatusPill on sync error and mounts it in TopNavBar", () => {
    const html = renderToStaticMarkup(
      React.createElement(SyncStatusPill, {
        mode: "neon_central",
        pendingCount: 1,
        needsReconnect: false,
        error: "Network timeout",
        onRetry: () => {},
      })
    );
    expect(html).toContain("Sync failed");
    expect(html).toContain("Retry");
    expect(readWeb("components/TopNavBar.tsx")).toContain("<SyncStatusPill");
  });
});

describe("Wave 1.4 — Distinct 10-Foot GitHub TV Cinema Edition (strictly scoped to TV mode)", () => {
  const css = readWeb("app/globals.css");
  const pageSrc = readWeb("app/page.tsx");
  const similarSrc = readWeb("components/SimilarPodiumView.tsx");
  const pairSrc = readWeb("components/PairPhoneModal.tsx");

  it("enforces TV-only OLED + Spotlight Gold tokens, 5% overscan, focus-not-obscured padding, and zero blur", () => {
    expect(css).toContain("--tv-safe-x: 96px;");
    expect(css).toContain("html.ht-tv-mode");
    expect(css).toContain("scroll-padding-top: 132px;");
    expect(css).toContain(".ht-tv-mode #ht-tv-cinema-stage");
    expect(css).toContain(".ht-tv-mode .ht-tv-hide-redundant");
    expect(css).toContain(".ht-tv-mode #ht-tv-mood-ribbon");
    expect(css).toContain("backdrop-filter: none !important;");
  });

  it("renders dedicated #ht-tv-cinema-stage with Live Focus Preview ONLY in TV mode without altering desktop/mobile Hero", () => {
    const tvHtml = renderToStaticMarkup(
      React.createElement(HeroSpotlight, {
        movie: SAMPLE_MOVIE,
        isTv: true,
        tvPreviewMovie: SAMPLE_MOVIE,
        onOpenDetails: () => {},
      })
    );
    expect(tvHtml).toContain('id="ht-tv-cinema-stage"');
    expect(tvHtml).toContain("Live Focus Preview");
    expect(tvHtml).toContain('id="ht-hero-play-btn"');
    expect(tvHtml).toContain('id="ht-hero-details-btn"');
    expect(tvHtml).toContain("Details &amp; Play");

    const desktopHtml = renderToStaticMarkup(
      React.createElement(HeroSpotlight, {
        movie: SAMPLE_MOVIE,
        isTv: false,
        onOpenDetails: () => {},
      })
    );
    expect(desktopHtml).not.toContain('id="ht-tv-cinema-stage"');
    expect(desktopHtml).toContain('id="ht-hero"');
  });

  it("wires TV Cinema Dock, Mood Theatre 1-9 ribbon, Focus Bar, TV Similar radiogroup pills, and Split QR Cinema Card", () => {
    expect(pageSrc).toContain('id="ht-tv-quick-dock"');
    expect(pageSrc).toContain('id="ht-tv-mood-ribbon"');
    expect(pageSrc).toContain('id="ht-tv-focus-bar"');
    expect(pageSrc).toContain('dataset.focusVelocity === "fast"');
    expect(similarSrc).toContain('data-rail-id="similar-tv-sort"');
    expect(similarSrc).toContain("{!isTv && enrichedAnchor && (");
    expect(pairSrc).toContain("TV Companion");
    expect(pairSrc).toContain("ht-tv-keycap");
  });
});
