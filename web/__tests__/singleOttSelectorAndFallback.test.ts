import { describe, expect, it } from "vitest";
import { resolveExternalFallbackAction } from "@/lib/ottPlatforms";
import type { Movie } from "@/lib/types";

function mv(lang: string, title = "Sample Film", year = "2024"): Movie {
  return {
    id: 999,
    title,
    year,
    is_released: true,
    score: "7.5",
    bayesian_quality: 0.75,
    lang_code: lang,
    original_language: lang,
    genres: ["Drama"],
    moods: ["drama"],
    categories: [],
    platforms: [],
    actions: [],
    social: {},
    classifier: {},
  };
}

describe("Task 3.3: Laptop/Phone-Only EN/HI External Fallback (yuppow.app)", () => {
  it("never shows external fallback on Smart TVs", () => {
    expect(
      resolveExternalFallbackAction({
        movie: mv("en", "Dune: Part Three", "2026"),
        availableInIndia: false,
        isTv: true,
      })
    ).toBeNull();
  });

  it("never shows external fallback for Telugu or South Indian languages", () => {
    for (const lang of ["te", "ta", "ml", "kn"]) {
      expect(
        resolveExternalFallbackAction({
          movie: mv(lang, "Regional Film"),
          availableInIndia: false,
          isTv: false,
          userLacksOttAccess: true,
        })
      ).toBeNull();
    }
  });

  it("disables yuppow.app fallback by default and enables it only with explicit NEXT_PUBLIC_ENABLE_YUPPOW_FALLBACK=1", () => {
    const prevFlag = process.env.NEXT_PUBLIC_ENABLE_YUPPOW_FALLBACK;
    delete process.env.NEXT_PUBLIC_ENABLE_YUPPOW_FALLBACK;
    try {
      expect(
        resolveExternalFallbackAction({
          movie: mv("en", "The Batman", "2022"),
          availableInIndia: false,
          isTv: false,
        })
      ).toBeNull();

      process.env.NEXT_PUBLIC_ENABLE_YUPPOW_FALLBACK = "1";
      const enFallback = resolveExternalFallbackAction({
        movie: mv("en", "The Batman", "2022"),
        availableInIndia: false,
        isTv: false,
      });
      expect(enFallback).not.toBeNull();
      expect(enFallback!.url).toContain("https://yuppow.app/");
      expect(enFallback!.url).toContain("The%20Batman");
      expect(enFallback!.url).toContain("lang=en");

      const hiNoSub = resolveExternalFallbackAction({
        movie: mv("hi", "Kill", "2024"),
        availableInIndia: true,
        isTv: false,
        userLacksOttAccess: true,
      });
      expect(hiNoSub).not.toBeNull();
      expect(hiNoSub!.url).toContain("https://yuppow.app/");
      expect(hiNoSub!.url).toContain("lang=hi");

      expect(
        resolveExternalFallbackAction({
          movie: mv("hi", "Kill", "2024"),
          availableInIndia: true,
          isTv: false,
          userLacksOttAccess: false,
        })
      ).toBeNull();
    } finally {
      if (prevFlag === undefined) delete process.env.NEXT_PUBLIC_ENABLE_YUPPOW_FALLBACK;
      else process.env.NEXT_PUBLIC_ENABLE_YUPPOW_FALLBACK = prevFlag;
    }
  });
});
