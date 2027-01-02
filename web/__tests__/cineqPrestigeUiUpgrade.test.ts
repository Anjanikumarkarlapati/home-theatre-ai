import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeroSpotlight } from "@/components/HeroSpotlight";
import { MovieDetailModal } from "@/components/MovieDetailModal";
import { PairPhoneModal } from "@/components/PairPhoneModal";
import { UnifiedFilterBar, ZeroMatchEmptyState } from "@/components/UnifiedFilterBar";
import { CineqButton } from "@/components/ui/CineqButton";
import { CineqChip } from "@/components/ui/CineqChip";
import {
  computeMovieMoodFitPct,
  DEVICE_LAYOUT_CONFIG,
  formatPairingCode,
  getMoodPresetByKey,
  LANGUAGE_FILTERS,
  matchesMoodPreset,
  MOOD_PRESETS,
  OTT_PROVIDERS,
  PRODUCT_HIGHLIGHTS,
  VOICE_AND_PAIRING_CONFIG,
} from "@/lib/cineqConfig";
import type { Movie } from "@/lib/types";

const SAMPLE_MOVIE: Movie = {
  id: 90101,
  title: "Evaru",
  year: "2019",
  is_released: true,
  bayesian_quality: 8.1,
  lang_code: "te",
  original_language: "te",
  genres: ["Thriller", "Mystery", "Crime"],
  moods: ["gripping", "twisty"],
  categories: ["Thriller"],
  platforms: ["Prime Video", "Aha"],
  score: "8.1",
  score_num: 8.1,
  runtime: 118,
  overview: "A corrupt cop investigates a high-profile murder packed with twists.",
  why: "Razor-sharp late-night thriller with an unforgettable twist ending.",
  director: "Venkat Ramji",
  cast: "Adivi Sesh, Regina Cassandra, Naveen Chandra",
  poster_url: "https://image.tmdb.org/t/p/w500/sample.jpg",
  backdrop_url: "https://image.tmdb.org/t/p/w1280/sample-backdrop.jpg",
  keywords: ["twist", "investigation", "murder"],
  actions: [
    {
      platform: "Prime Video",
      launch_url: "https://www.primevideo.com/detail/evaru",
      access: "flatrate",
      is_direct: true,
    },
    {
      platform: "Aha",
      launch_url: "https://www.aha.video/movie/evaru",
      access: "flatrate",
      is_direct: true,
    },
  ],
  social: { buzz_score: 0.84 },
  classifier: { confidence: 0.91 },
};

describe("CineQ IMAX Prestige Centralized Config & UI Primitives", () => {
  it("exposes single-source-of-truth config for OTTs, 1-4 Mood presets, languages, pairing & layout", () => {
    expect(OTT_PROVIDERS.map((o) => o.name)).toEqual([
      "Sun NXT",
      "Prime Video",
      "Aha",
      "JioHotstar",
      "Netflix",
      "ZEE5",
    ]);
    expect(MOOD_PRESETS.map((m) => m.shortcutKey)).toEqual([1, 2, 3, 4]);
    expect(getMoodPresetByKey(1)?.label).toBe("Late Night Thriller");
    expect(getMoodPresetByKey(4)?.label).toBe("Weekend Mass Action");
    expect(getMoodPresetByKey(9)).toBeNull();
    expect(LANGUAGE_FILTERS.map((l) => l.id)).toEqual(["all", "te", "hi", "ta", "ml", "en"]);
    expect(VOICE_AND_PAIRING_CONFIG.pairingCodeLength).toBe(6);
    expect(VOICE_AND_PAIRING_CONFIG.qrRefreshIntervalSec).toBe(60);
    expect(formatPairingCode("482917")).toBe("482 · 917");
    expect(PRODUCT_HIGHLIGHTS).toHaveLength(4);
    expect(DEVICE_LAYOUT_CONFIG.gridColumns).toEqual({
      phone: 2,
      tablet: 3,
      laptop: 4,
      tv: 5,
    });
    expect(matchesMoodPreset(SAMPLE_MOVIE, MOOD_PRESETS[0])).toBe(true);
    expect(computeMovieMoodFitPct(SAMPLE_MOVIE, "late-night-thriller")).toBeGreaterThanOrEqual(85);
  });

  it("renders unified CineqButton states (default, loading, confirmed) and CineqChip with 1-4 keycap", () => {
    const primaryBtn = renderToStaticMarkup(
      React.createElement(CineqButton, { variant: "primary" }, "Watch on Prime Video")
    );
    expect(primaryBtn).toContain("bg-[#E6B84C]");
    expect(primaryBtn).toContain("text-[#09090B]");

    const loadingBtn = renderToStaticMarkup(
      React.createElement(
        CineqButton,
        { variant: "primary", loading: true, loadingLabel: "Launching Prime Video…" },
        "Watch on Prime Video"
      )
    );
    expect(loadingBtn).toContain("aria-busy=\"true\"");
    expect(loadingBtn).toContain("Launching Prime Video…");

    const confirmedBtn = renderToStaticMarkup(
      React.createElement(CineqButton, { variant: "glass", confirmed: true }, "✓ In My List")
    );
    expect(confirmedBtn).toContain('data-button-state="confirmed"');

    const moodChip = renderToStaticMarkup(
      React.createElement(CineqChip, { active: true, shortcutKey: 1 }, "Late Night Thriller")
    );
    expect(moodChip).toContain('aria-pressed="true"');
    expect(moodChip).toContain("<kbd");
    expect(moodChip).toContain("Late Night Thriller");
  });

  it("renders UnifiedFilterBar (1-4 moods, languages, OTTs, Rails/Grid switcher) and ZeroMatchEmptyState", () => {
    const filterHtml = renderToStaticMarkup(
      React.createElement(UnifiedFilterBar, {
        activeLanguage: "te",
        onSelectLanguage: () => {},
        activePlatform: "Prime Video",
        onSelectPlatform: () => {},
        activeMoodId: "late-night-thriller",
        onSelectMood: () => {},
        viewMode: "auto",
        effectiveView: "grid",
        onChangeViewMode: () => {},
        matchCount: 14,
        totalCount: 1320,
        onResetAll: () => {},
      })
    );
    expect(filterHtml).toContain('id="ht-unified-filter-bar"');
    expect(filterHtml).toContain("Late Night Thriller");
    expect(filterHtml).toContain("Weekend Mass Action");
    expect(filterHtml).toContain('id="ht-view-mode-rails"');
    expect(filterHtml).toContain('id="ht-view-mode-grid"');
    expect(filterHtml).toContain('id="ht-reset-filters-btn"');

    const emptyHtml = renderToStaticMarkup(
      React.createElement(ZeroMatchEmptyState, {
        activeLanguageLabel: "Tamil",
        activePlatform: "Aha",
        activeMoodLabel: "Mind-Bending Sci-Fi",
        onReset: () => {},
      })
    );
    expect(emptyHtml).toContain('id="ht-zero-match-empty-state"');
    expect(emptyHtml).toContain("Reset All Filters");
  });

  it("renders upgraded Split HeroSpotlight, Glassmorphic MovieDetailModal, and QR/Code PairPhoneModal", () => {
    const heroHtml = renderToStaticMarkup(
      React.createElement(HeroSpotlight, {
        movie: SAMPLE_MOVIE,
        slides: [SAMPLE_MOVIE],
        preferredPlatform: "Prime Video",
        onOpenDetails: () => {},
      })
    );
    expect(heroHtml).toContain('id="ht-hero"');
    expect(heroHtml).toContain('id="ht-hero-play-btn"');
    expect(heroHtml).toContain('id="ht-hero-trailer-btn"');
    expect(heroHtml).toContain("Play Trailer");

    const modalHtml = renderToStaticMarkup(
      React.createElement(MovieDetailModal, {
        movie: SAMPLE_MOVIE,
        allMovies: [SAMPLE_MOVIE],
        preferredPlatform: "Prime Video",
        activeMoodPresetId: "late-night-thriller",
        userRating: 5,
        isWatched: false,
        isWatchlisted: true,
        isDisliked: false,
        onClose: () => {},
        onRate: () => {},
        onToggleWatched: () => {},
        onToggleWatchlist: () => {},
        onToggleDislike: () => {},
        onOpenMovie: () => {},
        onExploreSimilar: () => {},
      })
    );
    expect(modalHtml).toContain("Why CineQ AI Picked This");
    expect(modalHtml).toContain("Mood Fit");
    expect(modalHtml).toContain("4K · Dolby 5.1");
    expect(modalHtml).toContain('id="ht-modal-trailer-btn"');
    expect(modalHtml).toContain('id="ht-modal-ott-selector"');
    expect(modalHtml).toContain('id="ht-modal-cast-crew-grid"');
    expect(modalHtml).toContain("✓ In My List");

    const pairHtml = renderToStaticMarkup(
      React.createElement(PairPhoneModal, {
        open: true,
        isTv: true,
        mode: "google-login",
        onClose: () => {},
      })
    );
    expect(pairHtml).toContain('id="ht-pair-view-qr"');
    expect(pairHtml).toContain('id="ht-pair-view-code"');
    expect(pairHtml).toContain("Use Phone / TV Code");
  });

  it("removes Choose page, ProductHighlightsStrip, and UnifiedFilterBar from HomePage and wires Surprise Me to rankNextWatchCandidates", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const pageSrc = fs.readFileSync(path.resolve(__dirname, "../app/page.tsx"), "utf-8");
    expect(pageSrc).not.toContain("<ProductHighlightsStrip");
    expect(pageSrc).not.toContain("<UnifiedFilterBar");
    expect(pageSrc).not.toContain("<ChooseMovieStage");
    expect(pageSrc).not.toContain('id="ht-home-choose-btn"');
    expect(pageSrc).toContain("rankNextWatchCandidates");
    expect(pageSrc).toContain('id="ht-list-surprise-btn"');
    expect(fs.existsSync(path.resolve(__dirname, "../app/choose/page.tsx"))).toBe(false);
  });
});
