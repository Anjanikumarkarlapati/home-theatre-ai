import { describe, expect, it } from "vitest";
import {
  cleanHeadlineSegment,
  extractPrimaryTitleHeuristically,
  extractShareTitleHypotheses,
  selectBestTmdbSuggestion,
  sequelNumber,
} from "../lib/shareIntelligence";
import {
  extractAndValidateSharePayload,
  matchSharePayloadToCatalog,
} from "../lib/shareMatcher";
import type { Movie } from "../lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2026",
    score: "8.0",
    bayesian_quality: 0.8,
    lang_code: "te",
    original_language: "te",
    audio_languages: ["te"],
    is_dubbed: false,
    is_released: true,
    genres: ["Drama"],
    moods: [],
    categories: [],
    platforms: [],
    overview: "",
    director: "",
    cast: "",
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

const CATALOG: Movie[] = [
  makeMovie({ id: 1504630, title: "Mysaa", year: "2026" }),
  makeMovie({ id: 946025, title: "Kathal", year: "2023", lang_code: "hi", original_language: "hi" }),
  makeMovie({ id: 154913, title: "Anand", year: "2004" }),
  makeMovie({ id: 32740, title: "Krrish", year: "2006", lang_code: "hi", original_language: "hi" }),
  makeMovie({ id: 148884, title: "Shankar Dada M.B.B.S.", year: "2004" }),
  makeMovie({ id: 540189, title: "Goodachari", year: "2018" }),
  makeMovie({ id: 5003, title: "Drishyam", year: "2014" }),
  makeMovie({ id: 5004, title: "Drishyam 2", year: "2021" }),
];

describe("shareIntelligence — title standardization and hypotheses", () => {
  it("isolates the movie title from YouTube cast/crew noise", () => {
    const dada = extractShareTitleHypotheses(
      "Dada Trailer | NBK | Kajal Aggarwal | Manchu Manoj | Gopichandh Malineni | Thaman"
    );
    expect(dada.map((h) => h.title)).toContain("Dada");
    expect(dada.some((h) => /kajal/i.test(h.title))).toBe(false);
    expect(dada[0]?.source).toBe("headline");

    const king = extractShareTitleHypotheses(
      "KING | Official Telugu Trailer | Shah Rukh Khan | Siddharth Anand | In cinemas 24.12.26"
    );
    expect(king.map((h) => h.title)).toContain("KING");
    expect(king.some((h) => /anand/i.test(h.title))).toBe(false);

    const george = extractShareTitleHypotheses(
      "George Krish Official Teaser | Sharwa | Manasa Varanasi | Sreenu Vaitla | Anil Sunkara"
    );
    expect(george.map((h) => h.title)).toContain("George Krish");

    const mysaa = extractShareTitleHypotheses(
      "MYSAA Trailer (Telugu) | Rashmika | Rawindra Pulle | Jakes Bejoy | UnFormula Films"
    );
    expect(mysaa.map((h) => h.title)).toContain("MYSAA");

    const g2 = extractShareTitleHypotheses(
      "G2 THUNDER | Adivi Sesh | Emraan Hashmi | Wamiqa Gabbi | Vinay Sirigineedi | PMF, AAA & AK"
    );
    expect(g2.map((h) => h.title)).toContain("G2 THUNDER");
    expect(g2.map((h) => h.title)).toContain("G2");
  });

  it("cleans captions and handles hashtag / glued sequel aliases", () => {
    const caption = extractShareTitleHypotheses(
      "Must watch Manjumel Boys thriller on Hotstar"
    );
    expect(caption[0]?.title).toBe("Manjumel Boys");

    const hashtag = extractShareTitleHypotheses(
      "Loved this one #Goodachari2 #fyp #reelsinstagram"
    );
    expect(hashtag.map((h) => h.title)).toContain("Goodachari 2");

    expect(cleanHeadlineSegment("Dada Trailer (Telugu)")).toBe("Dada");
    expect(extractPrimaryTitleHeuristically("Dada Trailer | NBK | Kajal Aggarwal")).toBe("Dada");
  });

  it("detects sequel numbers without mistaking years for sequels", () => {
    expect(sequelNumber("Goodachari 2")).toBe(2);
    expect(sequelNumber("Drishyam 2")).toBe(2);
    expect(sequelNumber("Salaar: Part 1 - Ceasefire")).toBe(1);
    expect(sequelNumber("Baahubali 2: The Conclusion")).toBe(2);
    expect(sequelNumber("Kalki 2898 AD")).toBe(0);
    expect(sequelNumber("Drishyam")).toBe(0);
  });

  it("selects the canonical TMDB suggestion using sequel and year guards", () => {
    const suggestions = [
      { tmdbId: 1, title: "Goodachari", year: "2018", popularity: 20 },
      { tmdbId: 811946, title: "Goodachari 2", year: "", popularity: 12 },
    ];
    const picked = selectBestTmdbSuggestion(suggestions, "Goodachari 2", null);
    expect(picked?.suggestion.tmdbId).toBe(811946);

    const dada = selectBestTmdbSuggestion(
      [
        { tmdbId: 499225, title: "Dada", year: "1999", popularity: 3 },
        { tmdbId: 1494621, title: "Dada", year: "2026", popularity: 21 },
      ],
      "Dada",
      "2026"
    );
    expect(dada?.suggestion.tmdbId).toBe(1494621);
    expect(dada?.matchConfidence).toBeGreaterThan(0.9);
  });
});

describe("shareMatcher — regression for live Agent Reach mispredictions", () => {
  it("never returns Kathal/Anand/Krrish for noisy Dada, King, and George Krish titles", () => {
    const dada = matchSharePayloadToCatalog(
      extractAndValidateSharePayload({
        text: "Dada Trailer | NBK | Kajal Aggarwal | Manchu Manoj | Gopichandh Malineni | Thaman https://www.youtube.com/watch?v=xxscwO4JyFQ",
      }),
      CATALOG
    );
    expect(dada.tier).not.toBe("auto_add");
    expect(dada.candidates.some((c) => c.movie.title === "Kathal")).toBe(false);
    expect(dada.topMatch).toBeNull();

    const king = matchSharePayloadToCatalog(
      extractAndValidateSharePayload({
        text: "KING | Official Telugu Trailer | Shah Rukh Khan | Siddharth Anand | In cinemas 24.12.26 https://www.youtube.com/watch?v=4sqyWSNvxKs",
      }),
      CATALOG
    );
    expect(king.tier).not.toBe("auto_add");
    expect(king.candidates.some((c) => c.movie.title === "Anand")).toBe(false);

    const george = matchSharePayloadToCatalog(
      extractAndValidateSharePayload({
        text: "George Krish Official Teaser | Sharwa | Manasa Varanasi | Sreenu Vaitla | Anil Sunkara https://www.youtube.com/watch?v=HCosqvY9-pk",
      }),
      CATALOG
    );
    expect(george.tier).not.toBe("auto_add");
    expect(george.candidates.some((c) => c.movie.title === "Krrish")).toBe(false);
  });

  it("keeps the genuine catalog hit (Mysaa) as a high-confidence auto_add", () => {
    const mysaa = matchSharePayloadToCatalog(
      extractAndValidateSharePayload({
        text: "MYSAA Trailer (Telugu) | Rashmika | Rawindra Pulle | Jakes Bejoy | UnFormula Films https://www.youtube.com/watch?v=NacYvYkzUs0",
      }),
      CATALOG
    );
    expect(mysaa.tier).toBe("auto_add");
    expect(mysaa.topMatch?.movie.id).toBe(1504630);
    expect(mysaa.bestConfidence).toBeGreaterThanOrEqual(0.9);
    expect(mysaa.scoreStats?.margin).toBeGreaterThan(0.06);
  });

  it("uses LLM hints + TMDB verification to select a catalog movie, and stays safe when absent", () => {
    const payload = extractAndValidateSharePayload({
      text: "Dada Trailer | NBK | Kajal Aggarwal | Manchu Manoj | Gopichandh Malineni | Thaman https://www.youtube.com/watch?v=xxscwO4JyFQ",
    });
    const tmdbHints = [
      {
        tmdbId: 1494621,
        title: "Dada",
        year: "2026",
        matchConfidence: 0.96,
      },
    ];

    const withoutDada = matchSharePayloadToCatalog(payload, CATALOG, undefined, {
      hintTitles: ["Dada", "Dada 2026"],
      tmdbHints,
    });
    expect(withoutDada.candidates.some((c) => c.movie.title === "Kathal")).toBe(false);
    expect(withoutDada.tier).not.toBe("auto_add");

    const withDada = [
      ...CATALOG,
      makeMovie({ id: 1494621, title: "Dada", year: "2026" }),
    ];
    const matched = matchSharePayloadToCatalog(payload, withDada, undefined, {
      hintTitles: ["Dada"],
      tmdbHints,
    });
    expect(matched.tier).toBe("auto_add");
    expect(matched.topMatch?.movie.id).toBe(1494621);
  });

  it("ranks a user note AFTER the link headline so a wrong clue never leads TMDB resolution", () => {
    const hyps = extractShareTitleHypotheses(
      "MYSAA Trailer (Telugu) | Rashmika | Rawindra Pulle",
      undefined,
      undefined,
      "Dada"
    );
    const mysaaIdx = hyps.findIndex((h) => /mysaa/i.test(h.title));
    const dadaIdx = hyps.findIndex((h) => /dada/i.test(h.title));
    expect(mysaaIdx).toBeGreaterThanOrEqual(0);
    expect(dadaIdx).toBeGreaterThan(mysaaIdx);
    expect(hyps[dadaIdx]?.source).toBe("user_note");
    expect(hyps[dadaIdx]?.weight).toBeLessThan(0.9);
  });

  it("caps a note-only catalog match at confirm tier when link content exists", () => {
    const payload = extractAndValidateSharePayload({
      text: "Must watch this weekend! https://www.youtube.com/watch?v=NacYvYkzUs0",
    });
    const catalog = [
      ...CATALOG,
      makeMovie({ id: 1494621, title: "Dada", year: "2026" }),
    ];
    const res = matchSharePayloadToCatalog(payload, catalog, undefined, { userNote: "Dada" });
    // Link clue has content but does NOT corroborate "Dada" — note-only match must never auto-add.
    expect(res.topMatch?.movie.title).toBe("Dada");
    expect(res.tier).toBe("confirm");
    expect(res.bestConfidence).toBeLessThan(0.8);
  });

  it("keeps full confidence when the link content corroborates the user note", () => {
    const payload = extractAndValidateSharePayload({
      text: "Dada trailer is out! https://www.youtube.com/watch?v=xxscwO4JyFQ",
    });
    const withDada = [...CATALOG, makeMovie({ id: 1494621, title: "Dada", year: "2026" })];
    const res = matchSharePayloadToCatalog(payload, withDada, undefined, { userNote: "Dada" });
    expect(res.tier).toBe("auto_add");
    expect(res.topMatch?.movie.id).toBe(1494621);
  });

  it("blocks sequel mismatches (Goodachari 2 must not auto-add Goodachari)", () => {
    const payload = extractAndValidateSharePayload({
      text: "G2 THUNDER | Adivi Sesh | Emraan Hashmi | Wamiqa Gabbi | Vinay Sirigineedi https://www.youtube.com/watch?v=zE9yQVobnp4",
    });
    const res = matchSharePayloadToCatalog(payload, CATALOG, undefined, {
      hintTitles: ["Goodachari 2", "G2"],
    });
    expect(res.tier).not.toBe("auto_add");
    expect(res.topMatch?.movie.id).not.toBe(540189);
  });

  it("flags ambiguous same-title remakes via robust margin stats instead of auto-adding", () => {
    const payload = extractAndValidateSharePayload({
      text: "Dada movie review https://www.youtube.com/watch?v=abc12345",
    });
    const catalog = [
      makeMovie({ id: 1, title: "Dada", year: "2024", lang_code: "en", original_language: "en" }),
      makeMovie({ id: 2, title: "Dada", year: "2026", lang_code: "te", original_language: "te" }),
    ];
    const res = matchSharePayloadToCatalog(payload, catalog, undefined, {
      hintTitles: ["Dada"],
    });
    expect(res.scoreStats?.ambiguous).toBe(true);
    expect(res.tier).toBe("confirm");
    expect(res.bestConfidence).toBeLessThan(0.8);
  });
});
