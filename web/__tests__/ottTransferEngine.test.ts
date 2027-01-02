import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FastTransferWorkspace } from "@/components/FastTransferWorkspace";
import { PlusProfileModal } from "@/components/PlusProfileModal";
import {
  buildLocalExportNlgSummary,
  buildLocalImportNlgSummary,
  buildPlainGuideNlg,
  convertNluNotesToHistoryEntries,
  decodeTransferCode,
  detectTransferInputKind,
  encodeTransferCode,
  exportProfileCsv,
  MAX_TRANSFER_CODE_CHARS,
  parseNaturalOttNotesLocal,
  sanitizeCsvCell,
  smartMergeOttHistoryEntries,
  smartMergeProfileData,
  TRANSFER_CODE_GZIP_PREFIX,
  TRANSFER_CODE_PLAIN_PREFIX,
} from "@/lib/ottTransferEngine";
import { parseMultiPlatformWatchHistory } from "@/lib/watchHistoryImporter";
import type { Movie, Profile } from "@/lib/types";

function makeMovie(
  partial: Pick<Movie, "id" | "title" | "year" | "lang_code" | "genres" | "platforms">
): Movie {
  return {
    is_released: true,
    score: "8.0",
    bayesian_quality: 7.8,
    moods: ["Intense"],
    categories: ["Popular"],
    actions: [],
    social: {},
    classifier: {},
    ...partial,
  };
}

const SAMPLE_CATALOG: Movie[] = [
  makeMovie({
    id: 101,
    title: "Kalki 2898 AD",
    year: "2024",
    lang_code: "te",
    genres: ["Sci-Fi", "Action"],
    platforms: ["Prime Video", "Netflix"],
  }),
  makeMovie({
    id: 102,
    title: "Manjummel Boys",
    year: "2024",
    lang_code: "ml",
    genres: ["Thriller", "Survival"],
    platforms: ["JioHotstar"],
  }),
  makeMovie({
    id: 103,
    title: "Lucky Baskhar",
    year: "2024",
    lang_code: "te",
    genres: ["Crime", "Thriller"],
    platforms: ["Netflix"],
  }),
  makeMovie({
    id: 104,
    title: "Liger",
    year: "2022",
    lang_code: "te",
    genres: ["Action"],
    platforms: ["JioHotstar"],
  }),
  makeMovie({
    id: 105,
    title: "Hi Nanna",
    year: "2023",
    lang_code: "te",
    genres: ["Drama", "Romance"],
    platforms: ["Netflix"],
  }),
];

function makeProfile(overrides?: Partial<Profile["data"]>): Profile {
  return {
    id: "primary",
    name: "Anjani",
    isPrimary: true,
    createdAt: 1700000000000,
    passwordHash: "pbkdf2_sha256$100000$SUPER_SECRET_SALT$SUPER_SECRET_HASH",
    data: {
      ratings: { "105": 5 },
      ratingTs: { "105": 1700000000000 },
      likes: [105],
      dislikes: [],
      ignored: [],
      watched: [105],
      watchlist: [101],
      inProgress: [],
      abandoned: [],
      ottImportMeta: {},
      customItems: [],
      addons: [],
      events: [],
      pendingShares: [],
      ...overrides,
    },
  };
}

describe("Fast OTT Export & Import Engine (Transfer Codes, CSV, Smart Merge, NLU, NLG)", () => {
  it("encodes & decodes compact transfer codes while stripping secrets", async () => {
    const src = makeProfile({
      ratings: { "101": 5, "105": 4 },
      ratingTs: { "101": 1710000000000, "105": 1700000000000 },
      watched: [101, 105],
      watchlist: [103],
      likes: [101],
      dislikes: [104],
    });

    const code = await encodeTransferCode(src);
    expect(
      code.startsWith(TRANSFER_CODE_GZIP_PREFIX) || code.startsWith(TRANSFER_CODE_PLAIN_PREFIX)
    ).toBe(true);
    expect(code).not.toContain("SUPER_SECRET");
    expect(code).not.toContain("pbkdf2");

    // Works even with line breaks injected by chat/email apps
    const wrapped = `${code.slice(0, 20)}\n  ${code.slice(20)}`;
    const decoded = await decodeTransferCode(wrapped);
    expect(decoded).not.toBeNull();
    expect(decoded!.sourceName).toBe("Anjani");
    expect(decoded!.data.ratings).toEqual({ "101": 5, "105": 4 });
    expect(decoded!.data.watched).toEqual([101, 105]);
    expect(decoded!.data.watchlist).toEqual([103]);
    expect(decoded!.data.dislikes).toEqual([104]);

    // Corrupted codes return null safely
    expect(await decodeTransferCode("CINEQ1:!!!corrupted!!!")).toBeNull();
    expect(await decodeTransferCode("NOT_A_CODE")).toBeNull();
  });

  it("exports Excel & Letterboxd round-trip CSV with formula-injection neutralization", () => {
    expect(sanitizeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(sanitizeCsvCell("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");
    expect(sanitizeCsvCell("-1+2")).toBe("'-1+2");
    expect(sanitizeCsvCell("@HYPERLINK(1)")).toBe("'@HYPERLINK(1)");

    const profile = makeProfile({
      ratings: { "101": 5, "104": 1 },
      ratingTs: { "101": 1715000000000, "104": 1714000000000 },
      watched: [101, 104],
      likes: [101],
      dislikes: [104],
      watchlist: [103],
    });

    const { csv, rowCount } = exportProfileCsv(profile, SAMPLE_CATALOG);
    expect(rowCount).toBe(3);
    expect(csv.split("\r\n")[0]).toBe("Name,Year,Rating,Date,Status,OTT,TmdbId");
    expect(csv).toContain("Kalki 2898 AD,2024,5,");
    expect(csv).toContain(",Liked,Prime Video,101");
    expect(csv).toContain("Lucky Baskhar,2024,,,Watchlist,Netflix,103");
    expect(csv).toContain("Liger,2022,1,");

    // Round-trip re-import via parseMultiPlatformWatchHistory preserves exact TMDB IDs & signals
    const reparsed = parseMultiPlatformWatchHistory(csv, "auto");
    expect(reparsed).toHaveLength(3);
    const kalki = reparsed.find((e) => e.tmdbId === 101);
    const lucky = reparsed.find((e) => e.tmdbId === 103);
    const liger = reparsed.find((e) => e.tmdbId === 104);
    expect(kalki?.signal).toBe("liked");
    expect(kalki?.stars).toBe(5);
    expect(lucky?.signal).toBe("watchlist");
    expect(liger?.signal).toBe("disliked");
    expect(liger?.stars).toBe(1);
  });

  it("performs non-destructive Smart Merge preserving existing data and provides isolated Undo snapshot", () => {
    const existing = makeProfile({
      ratings: { "105": 5 },
      ratingTs: { "105": 1720000000000 },
      watched: [105],
      watchlist: [101, 103],
      likes: [105],
    });

    const outcome = smartMergeProfileData(
      existing,
      {
        ratings: { "105": 2, "101": 5 }, // 105 has older timestamp so existing 5★ must be preserved!
        ratingTs: { "105": 1700000000000, "101": 1725000000000 },
        watched: [101], // 101 watched should clear 101 from watchlist
        watchlist: [102],
        likes: [101],
      },
      SAMPLE_CATALOG,
      "CineQ Transfer Code"
    );

    expect(outcome.mergedProfile.data.ratings["105"]).toBe(5);
    expect(outcome.mergedProfile.data.ratings["101"]).toBe(5);
    expect(outcome.mergedProfile.data.watched).toContain(105);
    expect(outcome.mergedProfile.data.watched).toContain(101);
    expect(outcome.mergedProfile.data.watchlist).not.toContain(101);
    expect(outcome.mergedProfile.data.watchlist).toContain(103);
    expect(outcome.mergedProfile.data.watchlist).toContain(102);
    expect(outcome.stats.addedWatched).toBe(1);
    expect(outcome.stats.addedRatings).toBe(1);
    expect(outcome.stats.addedWatchlist).toBe(1);

    // Undo snapshot stays strictly isolated from merged changes
    expect(outcome.undoSnapshot.ratings).toEqual({ "105": 5 });
    expect(outcome.undoSnapshot.watchlist).toEqual([101, 103]);
    expect(outcome.undoSnapshot.watched).toEqual([105]);
  });

  it("auto-detects transfer codes, CineQ JSON, OTT CSV, and natural-language watch notes", () => {
    expect(detectTransferInputKind("CINEQ1:abc123_-")).toBe("transfer_code");
    expect(
      detectTransferInputKind(JSON.stringify({ schema: "home-theatre-ai-profile-v2", data: {} }))
    ).toBe("cineq_json");
    expect(detectTransferInputKind("Name,Year,Rating,Date\nRRR,2022,5,2024-01-01")).toBe(
      "ott_structured"
    );
    expect(
      detectTransferInputKind(
        "Watched Kalki 2898 AD 5/5 on Prime, loved Manjummel Boys on JioHotstar, add Lucky Baskhar to my list"
      )
    ).toBe("natural_notes");
  });

  it("parses casual natural-language OTT notes via local NLU and builds grounded NLG recaps", () => {
    const rawNote =
      "Watched Kalki 2898 AD 5/5 on Prime, loved Manjummel Boys on JioHotstar, add Lucky Baskhar to my list, hated Liger";
    const parsedNotes = parseNaturalOttNotesLocal(rawNote);
    expect(parsedNotes.length).toBe(4);

    const kalki = parsedNotes.find((n) => n.title.toLowerCase().includes("kalki"));
    const manjummel = parsedNotes.find((n) => n.title.toLowerCase().includes("manjummel"));
    const lucky = parsedNotes.find((n) => n.title.toLowerCase().includes("lucky baskhar"));
    const liger = parsedNotes.find((n) => n.title.toLowerCase().includes("liger"));

    expect(kalki?.rating).toBe(5);
    expect(kalki?.ottPlatform).toBe("prime");
    expect(manjummel?.action).toBe("liked");
    expect(manjummel?.ottPlatform).toBe("jiohotstar");
    expect(lucky?.action).toBe("watchlist");
    expect(liger?.action).toBe("disliked");

    const baseProfile = makeProfile();
    const entries = convertNluNotesToHistoryEntries(parsedNotes);
    const { outcome } = smartMergeOttHistoryEntries(
      baseProfile,
      entries,
      SAMPLE_CATALOG,
      "Watch Notes (NLU)"
    );

    expect(outcome.stats.matchedCount).toBe(4);
    expect(outcome.mergedProfile.data.ratings["101"]).toBe(5);
    expect(outcome.mergedProfile.data.likes).toContain(102);
    expect(outcome.mergedProfile.data.watchlist).toContain(103);
    expect(outcome.mergedProfile.data.dislikes).toContain(104);
    // Existing rating on Hi Nanna (105) stays intact
    expect(outcome.mergedProfile.data.ratings["105"]).toBe(5);

    const importNlg = buildLocalImportNlgSummary(outcome.stats);
    expect(importNlg.headline).toContain("Watch Notes (NLU)");
    expect(importNlg.summary).toContain("existing ratings intact");
    expect(importNlg.tasteNote.length).toBeGreaterThan(20);

    const exportNlg = buildLocalExportNlgSummary(
      outcome.mergedProfile,
      SAMPLE_CATALOG,
      "code",
      "180 chars"
    );
    expect(exportNlg.headline).toContain("Transfer Code Copied");
    expect(exportNlg.summary).toContain("zero passwords or tokens");
  });

  it("renders FastTransferWorkspace and PlusProfileModal library tab cleanly", () => {
    const profile = makeProfile();
    const html = renderToStaticMarkup(
      React.createElement(FastTransferWorkspace, {
        profile,
        allMovies: SAMPLE_CATALOG,
        onUpdateProfile: () => {},
        onOpenAdvancedHub: () => {},
      })
    );
    expect(html).toContain("ht-export-transfer-code-btn");
    expect(html).toContain("ht-export-json-btn");
    expect(html).toContain("ht-export-csv-btn");
    expect(html).toContain("ht-fast-transfer-file-input");
    expect(html).toContain("ht-fast-transfer-paste-input");
    expect(html).toContain("ht-smart-merge-btn");
    expect(html).toContain("ht-paste-clipboard-btn");
    expect(html).toContain("ht-open-ott-import-hub-btn");
    expect(html).toContain("ht-simple-guide-card");
    expect(html).toContain("ht-toggle-simple-guide-btn");

    const modalHtml = renderToStaticMarkup(
      React.createElement(PlusProfileModal, {
        open: true,
        initialTab: "library",
        profile,
        allMovies: SAMPLE_CATALOG,
        onClose: () => {},
        onUpdateProfile: () => {},
        onLockSwitch: () => {},
      })
    );
    expect(modalHtml).toContain("ht-fast-transfer-workspace");
    expect(modalHtml).toContain("Add Custom Movie Manually");
  });

  it("enforces transfer code size limits, strips prototype-pollution keys, and bounds NLU clauses", async () => {
    // Oversized transfer code rejected immediately
    const oversized = `${TRANSFER_CODE_PLAIN_PREFIX}${"A".repeat(MAX_TRANSFER_CODE_CHARS + 32)}`;
    expect(await decodeTransferCode(oversized)).toBeNull();

    // Prototype pollution keys inside decoded payload are ignored cleanly
    const rawJson = JSON.stringify({
      v: 1,
      r: JSON.parse('{"101": 5, "__proto__": 5, "constructor": 4, "prototype": 3}'),
      w: [101],
    });
    const plainCode = `${TRANSFER_CODE_PLAIN_PREFIX}${Buffer.from(rawJson, "utf8").toString("base64url")}`;
    const decoded = await decodeTransferCode(plainCode);
    expect(decoded).not.toBeNull();
    expect(decoded!.data.ratings).toEqual({ "101": 5 });
    expect(Object.prototype.hasOwnProperty.call(decoded!.data.ratings, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(decoded!.data.ratings, "constructor")).toBe(false);

    // Linear-time clause cap prevents runaway NLU parsing on huge repetitive notes
    const manyClauses = Array.from({ length: 220 }, (_, i) => `Watched Movie ${i + 1} 4/5`).join("\n");
    const parsedMany = parseNaturalOttNotesLocal(manyClauses);
    expect(parsedMany.length).toBeGreaterThan(0);
    expect(parsedMany.length).toBeLessThanOrEqual(150);
  });

  it("generates clear, jargon-free plain-English NLG guides for procedures and rules", () => {
    const topics = ["move_devices", "merge_rules", "ott_exports", "privacy_safety", "csv_excel"] as const;
    for (const topic of topics) {
      const guide = buildPlainGuideNlg(topic);
      expect(guide.title.length).toBeGreaterThan(8);
      expect(guide.summary.length).toBeGreaterThan(20);
      expect(guide.steps.length).toBeGreaterThanOrEqual(3);
      expect(guide.ruleTip.startsWith("Rule:")).toBe(true);
      const combined = `${guide.title} ${guide.summary} ${guide.steps.join(" ")} ${guide.ruleTip}`;
      expect(combined).not.toMatch(/\b(PBKDF2|CWE|JSONB|gzip|base64|SSRF|regex)\b/i);
    }

    // Custom everyday questions route to the right plain-English rules
    const undoGuide = buildPlainGuideNlg("custom", "Will importing erase my ratings or can I undo?");
    expect(undoGuide.title.toLowerCase()).toContain("smart merge");
    expect(undoGuide.steps.some((s) => s.includes("Undo Import"))).toBe(true);

    const privacyGuide = buildPlainGuideNlg("custom", "Is my password included when I copy the code?");
    expect(privacyGuide.title.toLowerCase()).toContain("privacy");

    const excelGuide = buildPlainGuideNlg("custom", "How do I open my movies in Excel?");
    expect(excelGuide.title.toLowerCase()).toContain("excel");
  });
});
