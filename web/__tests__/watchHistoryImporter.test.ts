import { describe, expect, it } from "vitest";
import {
  applyImportedHistoryToProfile,
  parseMultiPlatformWatchHistory,
} from "@/lib/watchHistoryImporter";
import { createDefaultPrimaryProfile } from "@/lib/profileStore";
import type { Movie } from "@/lib/types";

const SAMPLE_CATALOG: Movie[] = [
  {
    id: 579974,
    title: "RRR",
    year: "2022",
    is_released: true,
    score: "8.0",
    bayesian_quality: 0.8,
    lang_code: "te",
    genres: ["Action", "Drama"],
    moods: ["epic"],
    categories: ["action"],
    platforms: ["Netflix"],
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 604480,
    title: "Jersey",
    year: "2019",
    is_released: true,
    score: "8.4",
    bayesian_quality: 0.84,
    lang_code: "te",
    genres: ["Drama", "Sports"],
    moods: ["emotional"],
    categories: ["drama"],
    platforms: ["ZEE5"],
    actions: [],
    social: {},
    classifier: {},
  },
  {
    id: 800345,
    title: "Ante Sundaraniki",
    year: "2022",
    is_released: true,
    score: "7.8",
    bayesian_quality: 0.78,
    lang_code: "te",
    genres: ["Comedy", "Romance"],
    moods: ["feel-good"],
    categories: ["comedy"],
    platforms: ["Netflix"],
    actions: [],
    social: {},
    classifier: {},
  },
];

describe("watchHistoryImporter", () => {
  it("parses NetflixViewingHistory.csv and strips TV series episodes", () => {
    const csv = [
      "Title,Date",
      '"Stranger Things: Season 4: Chapter One",12/01/2025',
      '"RRR",12/02/2025',
      '"Dark: Season 1: Secrets",12/03/2025',
      '"Ante Sundaraniki",12/04/2025',
    ].join("\n");

    const parsed = parseMultiPlatformWatchHistory(csv, "auto");
    expect(parsed.map((p) => p.title)).toEqual(["RRR", "Ante Sundaraniki"]);
    expect(parsed.every((p) => p.sourceFormat === "netflix_csv")).toBe(true);
  });

  it("parses IMDb CSV ratings into liked (>=4★) and disliked (<=2★) signals and applies them to a profile", () => {
    const imdbCsv = [
      "Const,Your Rating,Date Rated,Title,Title Type,Year",
      'tt8178634,10,2025-05-01,"RRR",movie,2022',
      'tt8948790,3,2025-05-02,"Jersey",movie,2019',
      'tt0944947,9,2025-05-03,"Game of Thrones",tvSeries,2011',
    ].join("\n");

    const parsed = parseMultiPlatformWatchHistory(imdbCsv, "auto");
    expect(parsed).toHaveLength(2);
    expect(parsed[0].signal).toBe("liked");
    expect(parsed[0].stars).toBe(5);
    expect(parsed[1].signal).toBe("disliked");
    expect(parsed[1].stars).toBe(2);

    const profile = createDefaultPrimaryProfile();
    const receipt = applyImportedHistoryToProfile(profile, parsed, SAMPLE_CATALOG);
    expect(receipt.matchedCount).toBe(2);
    expect(receipt.profile.data.likes).toContain(579974);
    expect(receipt.profile.data.dislikes).toContain(604480);
    expect(receipt.profile.data.ratings["579974"]).toBe(5);
    expect(receipt.profile.data.ratings["604480"]).toBe(2);
  });
});
