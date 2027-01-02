"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { exportProfileJson, importProfileJson } from "@/lib/profileStore";
import {
  buildLocalExportNlgSummary,
  buildLocalImportNlgSummary,
  buildPlainGuideNlg,
  convertNluNotesToHistoryEntries,
  decodeTransferCode,
  detectTransferInputKind,
  encodeTransferCode,
  exportProfileCsv,
  MAX_TRANSFER_FILE_BYTES,
  MAX_TRANSFER_PASTE_CHARS,
  parseStructuredOttText,
  smartMergeOttHistoryEntries,
  smartMergeProfileData,
  type PlainGuideNlgResponse,
  type SmartMergeStats,
  type TransferGuideTopic,
  type TransferNlgSummary,
} from "@/lib/ottTransferEngine";
import {
  fetchPlainGuideNlg,
  fetchTransferNlgRecap,
  parseOttNotesWithHybridNlu,
} from "@/lib/ottTransferNlpClient";
import type { Movie, Profile, ProfileData } from "@/lib/types";

export interface FastTransferWorkspaceProps {
  profile: Profile;
  allMovies: Movie[];
  onUpdateProfile: (next: Profile) => void;
  onOpenAdvancedHub?: () => void;
}

function triggerFileDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function writeClipboardText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function formatProviderLabel(rawFormat?: string): string {
  switch (rawFormat) {
    case "netflix_csv":
    case "netflix_viewing_activity_csv":
    case "netflix_ratings_csv":
    case "netflix_mylist_csv":
      return "Netflix";
    case "prime_video_csv":
    case "prime_video_json":
      return "Prime Video";
    case "jiohotstar_json":
      return "JioHotstar";
    case "apple_tv_csv":
    case "apple_tv_json":
      return "Apple TV+";
    case "imdb_csv":
      return "IMDb";
    case "letterboxd_csv":
      return "Letterboxd / CSV";
    case "trakt_json":
      return "Trakt";
    case "companion_json":
      return "OTT Companion";
    default:
      return "OTT History";
  }
}

export function FastTransferWorkspace({
  profile,
  allMovies,
  onUpdateProfile,
  onOpenAdvancedHub,
}: FastTransferWorkspaceProps) {
  const [pasteInput, setPasteInput] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [busyMode, setBusyMode] = useState<null | "export_code" | "import_nlu" | "import_file">(
    null
  );
  const [copiedCodeChars, setCopiedCodeChars] = useState<number | null>(null);
  const [manualCodeFallback, setManualCodeFallback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [undoSnapshot, setUndoSnapshot] = useState<ProfileData | null>(null);
  const [lastStats, setLastStats] = useState<SmartMergeStats | null>(null);
  const [recap, setRecap] = useState<TransferNlgSummary | null>(null);
  const [recapRefining, setRecapRefining] = useState(false);
  const [showUnmatched, setShowUnmatched] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [activeGuideTopic, setActiveGuideTopic] = useState<TransferGuideTopic>("move_devices");
  const [guideQuestion, setGuideQuestion] = useState("");
  const [guideAnswer, setGuideAnswer] = useState<PlainGuideNlgResponse>(() =>
    buildPlainGuideNlg("move_devices")
  );
  const [guideRefining, setGuideRefining] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const pasteInputRef = useRef<HTMLTextAreaElement>(null);
  const requestSeqRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const guideSeqRef = useRef(0);
  const guideAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
      guideAbortRef.current?.abort();
    };
  }, []);

  const libraryCounts = useMemo(
    () => ({
      watched: (profile.data.watched || []).length,
      ratings: Object.keys(profile.data.ratings || {}).length,
      watchlist: (profile.data.watchlist || []).length,
    }),
    [profile.data.watched, profile.data.ratings, profile.data.watchlist]
  );

  const hasLibraryData =
    libraryCounts.watched > 0 || libraryCounts.ratings > 0 || libraryCounts.watchlist > 0;

  const detectedPasteHint = useMemo(() => {
    const kind = detectTransferInputKind(pasteInput);
    if (kind === "transfer_code") return "Detected CineQ Transfer Code";
    if (kind === "cineq_json") return "Detected CineQ JSON Backup";
    if (kind === "ott_structured") return "Detected OTT Export (CSV / JSON)";
    if (kind === "natural_notes") return "Natural-Language NLU Mode Ready";
    return null;
  }, [pasteInput]);

  const startAsyncNlgRefinement = (
    kind: "import" | "export",
    statsPayload: Partial<SmartMergeStats> & { method?: string; detailMetric?: string }
  ) => {
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    const seq = ++requestSeqRef.current;
    setRecapRefining(true);
    void fetchTransferNlgRecap(kind, statsPayload, { signal: controller.signal })
      .then((refined) => {
        if (requestSeqRef.current !== seq) return;
        if (refined) setRecap(refined);
      })
      .finally(() => {
        if (requestSeqRef.current === seq) setRecapRefining(false);
      });
  };

  const askPlainGuide = (topic: TransferGuideTopic, customQuery?: string) => {
    guideAbortRef.current?.abort();
    const controller = new AbortController();
    guideAbortRef.current = controller;
    const seq = ++guideSeqRef.current;

    const trimmedQuery = (customQuery || "").trim().slice(0, 240);
    setActiveGuideTopic(topic);
    setGuideOpen(true);
    setGuideAnswer(buildPlainGuideNlg(topic, trimmedQuery));
    setGuideRefining(true);

    void fetchPlainGuideNlg(topic, trimmedQuery, { signal: controller.signal })
      .then((nextAnswer) => {
        if (guideSeqRef.current !== seq) return;
        setGuideAnswer(nextAnswer);
      })
      .finally(() => {
        if (guideSeqRef.current === seq) setGuideRefining(false);
      });
  };

  const todaySlug = () => new Date().toISOString().slice(0, 10);

  const handleCopyTransferCode = async () => {
    setErrorMsg(null);
    setManualCodeFallback(null);
    setBusyMode("export_code");
    try {
      const code = await encodeTransferCode(profile);
      const copied = await writeClipboardText(code);
      const metric = `${code.length.toLocaleString()} chars`;
      if (copied) {
        setCopiedCodeChars(code.length);
        window.setTimeout(() => setCopiedCodeChars(null), 2600);
      } else {
        setManualCodeFallback(code);
      }
      setUndoSnapshot(null);
      setLastStats(null);
      const localRecap = buildLocalExportNlgSummary(profile, allMovies, "code", metric);
      setRecap(localRecap);
      startAsyncNlgRefinement("export", {
        method: "transfer_code",
        detailMetric: metric,
        totalWatched: libraryCounts.watched,
        totalRatings: libraryCounts.ratings,
        totalWatchlist: libraryCounts.watchlist,
      });
    } catch {
      setErrorMsg("Could not generate transfer code right now.");
    } finally {
      setBusyMode(null);
    }
  };

  const handleDownloadJson = () => {
    setErrorMsg(null);
    setManualCodeFallback(null);
    const json = exportProfileJson(profile);
    const safeId = profile.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "profile";
    triggerFileDownload(json, `cineq-backup-${safeId}-${todaySlug()}.json`, "application/json");
    const kb = `${Math.max(1, Math.round(json.length / 1024))} KB`;
    setUndoSnapshot(null);
    setLastStats(null);
    setRecap(buildLocalExportNlgSummary(profile, allMovies, "json", kb));
    startAsyncNlgRefinement("export", {
      method: "json_backup",
      detailMetric: kb,
      totalWatched: libraryCounts.watched,
      totalRatings: libraryCounts.ratings,
      totalWatchlist: libraryCounts.watchlist,
    });
  };

  const handleDownloadCsv = () => {
    setErrorMsg(null);
    setManualCodeFallback(null);
    const { csv, rowCount } = exportProfileCsv(profile, allMovies);
    const safeId = profile.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "profile";
    triggerFileDownload(csv, `cineq-library-${safeId}-${todaySlug()}.csv`, "text/csv;charset=utf-8");
    const metric = `${rowCount} ${rowCount === 1 ? "row" : "rows"}`;
    setUndoSnapshot(null);
    setLastStats(null);
    setRecap(buildLocalExportNlgSummary(profile, allMovies, "csv", metric));
    startAsyncNlgRefinement("export", {
      method: "excel_letterboxd_csv",
      detailMetric: metric,
      totalWatched: libraryCounts.watched,
      totalRatings: libraryCounts.ratings,
      totalWatchlist: libraryCounts.watchlist,
    });
  };

  const commitMergeResult = (
    mergedProfile: Profile,
    snapshot: ProfileData,
    stats: SmartMergeStats
  ) => {
    onUpdateProfile(mergedProfile);
    setUndoSnapshot(snapshot);
    setLastStats(stats);
    setShowUnmatched(false);
    const localSummary = buildLocalImportNlgSummary(stats);
    setRecap(localSummary);
    startAsyncNlgRefinement("import", stats);
  };

  const processRawImportText = async (raw: string, sourceHint?: string) => {
    setErrorMsg(null);
    setManualCodeFallback(null);
    const trimmed = raw.trim();
    if (!trimmed) {
      setErrorMsg("Paste a transfer code, OTT export, or plain-English watch notes first.");
      return;
    }
    if (trimmed.length > MAX_TRANSFER_PASTE_CHARS) {
      setErrorMsg("Pasted text is too large. Upload it as a file instead (up to 5 MB).");
      return;
    }

    const kind = detectTransferInputKind(trimmed);

    // 1. Compact Transfer Code (`CINEQ1:` / `CINEQ0:`)
    if (kind === "transfer_code") {
      const decoded = await decodeTransferCode(trimmed);
      if (!decoded) {
        setErrorMsg("That transfer code looks incomplete or corrupted. Copy the full CINEQ1: code and try again.");
        return;
      }
      const label = decoded.sourceName
        ? `Transfer Code (${decoded.sourceName})`
        : "CineQ Transfer Code";
      const outcome = smartMergeProfileData(profile, decoded.data, allMovies, label);
      commitMergeResult(outcome.mergedProfile, outcome.undoSnapshot, outcome.stats);
      setPasteInput("");
      return;
    }

    // 2. CineQ Profile Backup JSON
    if (kind === "cineq_json") {
      const parsed = importProfileJson(trimmed);
      if (!parsed) {
        setErrorMsg("Could not read that CineQ JSON backup. Check that the JSON is complete.");
        return;
      }
      const outcome = smartMergeProfileData(
        profile,
        parsed,
        allMovies,
        sourceHint || "CineQ JSON Backup"
      );
      commitMergeResult(outcome.mergedProfile, outcome.undoSnapshot, outcome.stats);
      setPasteInput("");
      return;
    }

    // 3. Structured OTT CSV / JSON (Netflix, Prime, JioHotstar, Apple TV+, IMDb, Letterboxd, Trakt, CineQ CSV)
    if (kind === "ott_structured") {
      const entries = parseStructuredOttText(trimmed);
      if (entries.length === 0) {
        setErrorMsg("No movie rows were recognized in that OTT export.");
        return;
      }
      const label = sourceHint || formatProviderLabel(entries[0]?.sourceFormat);
      const { outcome } = smartMergeOttHistoryEntries(profile, entries, allMovies, label);
      if (outcome.stats.matchedCount === 0) {
        setErrorMsg(
          `Parsed ${entries.length} entries from ${label}, but none matched CineQ's movie catalog.`
        );
        return;
      }
      commitMergeResult(outcome.mergedProfile, outcome.undoSnapshot, outcome.stats);
      setPasteInput("");
      return;
    }

    // 4. Natural-Language Watch Notes -> Hybrid NLU (Gemini server + instant local floor)
    setBusyMode("import_nlu");
    try {
      const nluRes = await parseOttNotesWithHybridNlu(trimmed);
      const historyEntries = convertNluNotesToHistoryEntries(nluRes.entries);
      if (historyEntries.length === 0) {
        setErrorMsg(
          'Could not find movie titles in your notes. Try something like: "Watched Kalki 2898 AD 5/5 on Prime, add Lucky Baskhar to my list".'
        );
        return;
      }
      const nluLabel =
        nluRes.source === "local" ? "Watch Notes (NLU)" : "Watch Notes (AI NLU)";
      const { outcome } = smartMergeOttHistoryEntries(profile, historyEntries, allMovies, nluLabel);
      if (outcome.stats.matchedCount === 0) {
        setErrorMsg(
          `Extracted ${historyEntries.length} ${historyEntries.length === 1 ? "title" : "titles"} (${historyEntries
            .slice(0, 3)
            .map((e) => e.title)
            .join(", ")}), but none matched the catalog yet.`
        );
        return;
      }
      commitMergeResult(outcome.mergedProfile, outcome.undoSnapshot, outcome.stats);
      setPasteInput("");
    } finally {
      setBusyMode(null);
    }
  };

  const processFilesBatch = async (fileList: File[]) => {
    const files = fileList.slice(0, 6);
    if (files.length === 0) return;
    setErrorMsg(null);
    setManualCodeFallback(null);
    setBusyMode("import_file");

    try {
      for (const f of files) {
        if (f.size > MAX_TRANSFER_FILE_BYTES) {
          setErrorMsg(`${f.name} exceeds the 5 MB limit.`);
          return;
        }
      }

      // Atomic batch: snapshot once before merging all files so 1-click Undo reverts the entire drop
      let workingProfile = profile;
      const originalSnapshot = structuredClone
        ? structuredClone(profile.data)
        : (JSON.parse(JSON.stringify(profile.data)) as ProfileData);

      let totalMatched = 0;
      let addedWatched = 0;
      let addedRatings = 0;
      let updatedRatings = 0;
      let addedWatchlist = 0;
      let addedLikes = 0;
      let addedDislikes = 0;
      let addedAbandoned = 0;
      const matchedTitles: string[] = [];
      const unmatchedTitles: string[] = [];
      const formatsSeen = new Set<string>();
      let lastOutcomeStats: SmartMergeStats | null = null;

      for (const file of files) {
        const text = await file.text();
        const kind = detectTransferInputKind(text);
        if (kind === "transfer_code") {
          const decoded = await decodeTransferCode(text);
          if (decoded) {
            const out = smartMergeProfileData(workingProfile, decoded.data, allMovies, file.name);
            workingProfile = out.mergedProfile;
            lastOutcomeStats = out.stats;
            formatsSeen.add("Transfer Code");
            totalMatched += out.stats.matchedCount;
            addedWatched += out.stats.addedWatched;
            addedRatings += out.stats.addedRatings;
            updatedRatings += out.stats.updatedRatings;
            addedWatchlist += out.stats.addedWatchlist;
            addedLikes += out.stats.addedLikes;
            addedDislikes += out.stats.addedDislikes;
            addedAbandoned += out.stats.addedAbandoned;
            for (const t of out.stats.matchedTitles) {
              if (!matchedTitles.includes(t) && matchedTitles.length < 8) matchedTitles.push(t);
            }
          }
          continue;
        }
        if (kind === "cineq_json") {
          const parsed = importProfileJson(text);
          if (parsed) {
            const out = smartMergeProfileData(
              workingProfile,
              parsed,
              allMovies,
              "CineQ JSON Backup"
            );
            workingProfile = out.mergedProfile;
            lastOutcomeStats = out.stats;
            formatsSeen.add("CineQ JSON");
            totalMatched += out.stats.matchedCount;
            addedWatched += out.stats.addedWatched;
            addedRatings += out.stats.addedRatings;
            updatedRatings += out.stats.updatedRatings;
            addedWatchlist += out.stats.addedWatchlist;
            addedLikes += out.stats.addedLikes;
            addedDislikes += out.stats.addedDislikes;
            addedAbandoned += out.stats.addedAbandoned;
            for (const t of out.stats.matchedTitles) {
              if (!matchedTitles.includes(t) && matchedTitles.length < 8) matchedTitles.push(t);
            }
          }
          continue;
        }
        if (kind === "ott_structured") {
          const entries = parseStructuredOttText(text);
          if (entries.length > 0) {
            const label = formatProviderLabel(entries[0]?.sourceFormat);
            const { outcome } = smartMergeOttHistoryEntries(
              workingProfile,
              entries,
              allMovies,
              label
            );
            workingProfile = outcome.mergedProfile;
            lastOutcomeStats = outcome.stats;
            formatsSeen.add(label);
            totalMatched += outcome.stats.matchedCount;
            addedWatched += outcome.stats.addedWatched;
            addedRatings += outcome.stats.addedRatings;
            addedWatchlist += outcome.stats.addedWatchlist;
            addedLikes += outcome.stats.addedLikes;
            addedDislikes += outcome.stats.addedDislikes;
            addedAbandoned += outcome.stats.addedAbandoned;
            for (const t of outcome.stats.matchedTitles) {
              if (!matchedTitles.includes(t) && matchedTitles.length < 8) matchedTitles.push(t);
            }
            for (const u of outcome.stats.unmatchedTitles) {
              if (!unmatchedTitles.includes(u) && unmatchedTitles.length < 20) {
                unmatchedTitles.push(u);
              }
            }
          }
          continue;
        }
        if (kind === "natural_notes") {
          const nluRes = await parseOttNotesWithHybridNlu(text);
          const entries = convertNluNotesToHistoryEntries(nluRes.entries);
          if (entries.length > 0) {
            const { outcome } = smartMergeOttHistoryEntries(
              workingProfile,
              entries,
              allMovies,
              "Watch Notes (NLU)"
            );
            workingProfile = outcome.mergedProfile;
            lastOutcomeStats = outcome.stats;
            formatsSeen.add("Watch Notes (NLU)");
            totalMatched += outcome.stats.matchedCount;
            addedWatched += outcome.stats.addedWatched;
            addedRatings += outcome.stats.addedRatings;
            addedWatchlist += outcome.stats.addedWatchlist;
            addedLikes += outcome.stats.addedLikes;
            addedDislikes += outcome.stats.addedDislikes;
            addedAbandoned += outcome.stats.addedAbandoned;
            for (const t of outcome.stats.matchedTitles) {
              if (!matchedTitles.includes(t) && matchedTitles.length < 8) matchedTitles.push(t);
            }
            for (const u of outcome.stats.unmatchedTitles) {
              if (!unmatchedTitles.includes(u) && unmatchedTitles.length < 20) {
                unmatchedTitles.push(u);
              }
            }
          }
        }
      }

      if (!lastOutcomeStats || (totalMatched === 0 && formatsSeen.size === 0)) {
        setErrorMsg(
          "No CineQ backup or OTT watch history was found in the selected file(s). Try JSON, CSV, or plain-text watch notes."
        );
        return;
      }

      const combinedStats: SmartMergeStats = {
        ...lastOutcomeStats,
        detectedFormat: Array.from(formatsSeen).join(" + ") || files[0].name,
        matchedCount: totalMatched,
        addedWatched,
        addedRatings,
        updatedRatings,
        addedWatchlist,
        addedLikes,
        addedDislikes,
        addedAbandoned,
        preservedExisting: Object.keys(originalSnapshot.ratings || {}).length,
        matchedTitles,
        unmatchedTitles,
      };

      commitMergeResult(workingProfile, originalSnapshot, combinedStats);
    } catch {
      setErrorMsg("Could not read one or more dropped files. Please try again.");
    } finally {
      setBusyMode(null);
    }
  };

  const handlePasteFromClipboard = async () => {
    setErrorMsg(null);
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== "function") {
        pasteInputRef.current?.focus();
        setErrorMsg("Press Ctrl+V / Cmd+V in the box below to paste your code or notes.");
        return;
      }
      const clip = await navigator.clipboard.readText();
      if (!clip.trim()) {
        pasteInputRef.current?.focus();
        setErrorMsg("Clipboard is empty. Copy a CINEQ1: transfer code or OTT notes first.");
        return;
      }
      setPasteInput(clip);
      await processRawImportText(clip);
    } catch {
      pasteInputRef.current?.focus();
      setErrorMsg("Clipboard access was blocked. Paste directly into the box below and tap Smart Merge.");
    }
  };

  const handleUndoImport = () => {
    if (!undoSnapshot) return;
    activeAbortRef.current?.abort();
    requestSeqRef.current += 1;
    onUpdateProfile({
      ...profile,
      data: undoSnapshot,
    });
    setUndoSnapshot(null);
    setLastStats(null);
    setRecapRefining(false);
    setRecap({
      headline: "Import Undone · Library Restored",
      summary: "Restored your exact pre-import ratings, watchlist, and watched history.",
      tasteNote: "Your profile is back to its previous state with zero changes kept.",
      source: "local",
    });
  };

  const isBusy = busyMode !== null;

  return (
    <section
      id="ht-fast-transfer-workspace"
      aria-label="Fast Export and Import"
      className="space-y-4"
    >
      {/* Library Snapshot Header (zero-pill tabular metadata) */}
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-white/[0.08] pb-3">
        <div>
          <h3 className="text-sm font-semibold tracking-tight text-white">
            Fast OTT Export &amp; Smart Import
          </h3>
          <p className="mt-0.5 text-xs text-[#9CA3AF]">
            {hasLibraryData
              ? "Copy your movies to another device or merge OTT files and everyday notes — existing ratings always stay safe."
              : "Drop an OTT watch file or type movies you watched to build your personalized recommendations."}
          </p>
        </div>
        <div
          className="font-mono text-xs tabular-nums text-[#D4D4D8]"
          aria-label="Current library counts"
        >
          <span>{libraryCounts.watched} Watched</span>
          <span className="mx-1.5 text-white/25">·</span>
          <span>{libraryCounts.ratings} Rated</span>
          <span className="mx-1.5 text-white/25">·</span>
          <span>{libraryCounts.watchlist} List</span>
        </div>
      </div>

      {/* Main 2-Zone Layout: Quick Export + Universal Drop & Smart Paste */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
        {/* Zone 1: Quick Export */}
        <div className="flex flex-col justify-between rounded-2xl border border-white/[0.08] bg-[#131317] p-4 md:col-span-5">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#E6B84C]">
              Quick Export
            </p>
            <p className="mt-1 text-xs text-[#9CA3AF]">
              Portable, password-free snapshots for another device, Excel, or Letterboxd.
            </p>
            <div className="mt-3.5 space-y-2">
              <button
                type="button"
                id="ht-export-transfer-code-btn"
                disabled={isBusy}
                onClick={() => void handleCopyTransferCode()}
                className="flex min-h-[48px] w-full items-center justify-between rounded-xl bg-[#E6B84C] px-4 text-left text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E6B84C] disabled:opacity-50"
              >
                <span>
                  {copiedCodeChars !== null
                    ? "Transfer Code Copied"
                    : busyMode === "export_code"
                      ? "Encoding…"
                      : "Copy Transfer Code"}
                </span>
                <span className="font-mono text-[11px] tabular-nums opacity-80">
                  {copiedCodeChars !== null ? `${copiedCodeChars} chars` : "CINEQ1"}
                </span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  id="ht-export-json-btn"
                  disabled={isBusy}
                  onClick={handleDownloadJson}
                  className="min-h-[44px] rounded-xl border border-white/[0.1] bg-[#1B1B22] px-3 text-xs font-semibold text-white transition-colors hover:bg-white/[0.1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E6B84C] disabled:opacity-50"
                >
                  Download JSON
                </button>
                <button
                  type="button"
                  id="ht-export-csv-btn"
                  disabled={isBusy}
                  onClick={handleDownloadCsv}
                  className="min-h-[44px] rounded-xl border border-white/[0.1] bg-[#1B1B22] px-3 text-xs font-semibold text-white transition-colors hover:bg-white/[0.1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E6B84C] disabled:opacity-50"
                >
                  Download CSV
                </button>
              </div>
            </div>

            {manualCodeFallback && (
              <div className="mt-3 space-y-1.5">
                <label
                  htmlFor="ht-manual-transfer-code"
                  className="block text-[11px] text-[#D97706]"
                >
                  Clipboard blocked — select &amp; copy your transfer code:
                </label>
                <textarea
                  id="ht-manual-transfer-code"
                  readOnly
                  rows={2}
                  value={manualCodeFallback}
                  onFocus={(e) => e.currentTarget.select()}
                  className="w-full rounded-xl border border-white/15 bg-[#09090B] p-2.5 font-mono text-[11px] text-white"
                />
              </div>
            )}
          </div>

          <p className="mt-4 text-[11px] leading-relaxed text-[#71717A]">
            CSV exports <span className="font-mono text-[#A1A1AA]">Name, Year, Rating, Date, Status, OTT</span> for Excel &amp; Letterboxd.
          </p>
        </div>

        {/* Zone 2: Universal Drop & Smart Paste Import */}
        <div className="rounded-2xl border border-white/[0.08] bg-[#131317] p-4 md:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#E6B84C]">
              Universal Smart Import
            </p>
            <span className="text-[11px] text-[#9CA3AF]">Smart Merge · Keeps Existing</span>
          </div>

          {/* Drag-and-Drop Multi-File Target */}
          <div
            role="button"
            tabIndex={0}
            aria-label="Drop or select CineQ JSON, CSV, or OTT export files"
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              setDragActive(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              const dropped = Array.from(e.dataTransfer?.files || []);
              if (dropped.length > 0) void processFilesBatch(dropped);
            }}
            className={`mt-3 flex min-h-[78px] cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-3 py-3 text-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E6B84C] ${
              dragActive
                ? "border-[#E6B84C] bg-[#E6B84C]/10"
                : "border-white/20 bg-[#09090B]/60 hover:border-[#E6B84C]/60"
            }`}
          >
            <span className="text-xs font-semibold text-white">
              {busyMode === "import_file"
                ? "Merging files…"
                : dragActive
                  ? "Drop files to Smart Merge"
                  : "Drop OTT / Backup files here or tap to browse"}
            </span>
            <span className="mt-1 text-[11px] text-[#9CA3AF]">
              CineQ JSON · CSV · Netflix · Prime · JioHotstar · Apple TV+ · IMDb · Letterboxd · Trakt
            </span>
            <input
              ref={fileInputRef}
              id="ht-fast-transfer-file-input"
              type="file"
              multiple
              accept=".json,.csv,.txt"
              onChange={(e) => {
                const picked = Array.from(e.target.files || []);
                e.target.value = "";
                if (picked.length > 0) void processFilesBatch(picked);
              }}
              className="hidden"
            />
          </div>

          {/* Smart Paste Box (Transfer Code, Raw Export, or Natural-Language NLU Notes) */}
          <div className="mt-3">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="ht-fast-transfer-paste-input"
                className="text-[11px] font-medium text-[#D4D4D8]"
              >
                Or paste a Transfer Code, CSV/JSON, or plain-English notes
              </label>
              {detectedPasteHint && (
                <span className="font-mono text-[11px] text-[#E6B84C]">{detectedPasteHint}</span>
              )}
            </div>
            <textarea
              ref={pasteInputRef}
              id="ht-fast-transfer-paste-input"
              rows={3}
              value={pasteInput}
              onChange={(e) => {
                setPasteInput(e.target.value);
                setErrorMsg(null);
              }}
              placeholder='Example: "Watched Kalki 2898 AD 5/5 on Prime, loved Manjummel Boys on JioHotstar, add Lucky Baskhar to my list" — or paste CINEQ1: code'
              className="mt-1.5 w-full rounded-xl border border-white/[0.12] bg-[#09090B] p-3 text-xs leading-relaxed text-white placeholder:text-[#71717A] focus:border-[#E6B84C]/70 focus:outline-none"
            />
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                id="ht-smart-merge-btn"
                disabled={isBusy || !pasteInput.trim()}
                onClick={() => void processRawImportText(pasteInput)}
                className="min-h-[44px] flex-1 rounded-xl bg-[#E6B84C] px-4 text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E6B84C] disabled:opacity-45"
              >
                {busyMode === "import_nlu" ? "Understanding Notes…" : "Smart Merge"}
              </button>
              <button
                type="button"
                id="ht-paste-clipboard-btn"
                disabled={isBusy}
                onClick={() => void handlePasteFromClipboard()}
                className="min-h-[44px] rounded-xl border border-white/[0.12] bg-[#1B1B22] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E6B84C] disabled:opacity-45"
              >
                Paste &amp; Import
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Inline Error Banner (never clears pasted text) */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-[#DC2626]/40 bg-[#DC2626]/10 px-4 py-3 text-xs text-[#FCA5A5]"
        >
          {errorMsg}
        </div>
      )}

      {/* NLU Loading Shimmer */}
      {busyMode === "import_nlu" && (
        <div
          aria-live="polite"
          className="rounded-2xl border border-[#E6B84C]/25 bg-[#131317] p-4"
        >
          <div className="h-3.5 w-44 animate-pulse rounded bg-white/10" />
          <div className="mt-2.5 h-3 w-full animate-pulse rounded bg-white/[0.06]" />
          <div className="mt-1.5 h-3 w-3/4 animate-pulse rounded bg-white/[0.06]" />
        </div>
      )}

      {/* NLG Merge Summary & Taste Recap Banner + 1-Click Undo */}
      {recap && busyMode !== "import_nlu" && (
        <div
          id="ht-transfer-nlg-banner"
          role="status"
          aria-live="polite"
          className="rounded-2xl border border-[#16A34A]/35 bg-[#131317] p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <p className="text-xs font-semibold text-[#4ADE80]">{recap.headline}</p>
                {recapRefining && (
                  <span className="font-mono text-[11px] text-[#9CA3AF]">Polishing recap…</span>
                )}
              </div>
              <p className="text-xs leading-relaxed text-white">{recap.summary}</p>
              {recap.tasteNote && (
                <p className="text-xs leading-relaxed text-[#A1A1AA]">{recap.tasteNote}</p>
              )}
            </div>
            {undoSnapshot && (
              <button
                type="button"
                id="ht-undo-import-btn"
                onClick={handleUndoImport}
                className="min-h-[44px] shrink-0 rounded-xl border border-white/20 bg-[#1B1B22] px-4 text-xs font-semibold text-white transition-colors hover:border-[#E6B84C] hover:text-[#E6B84C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E6B84C]"
              >
                Undo Import
              </button>
            )}
          </div>

          {lastStats && (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/[0.08] pt-2.5 font-mono text-[11px] tabular-nums text-[#D4D4D8]">
              <span>+{lastStats.addedWatched} Watched</span>
              <span className="text-white/20">·</span>
              <span>+{lastStats.addedRatings + lastStats.updatedRatings} Rated</span>
              <span className="text-white/20">·</span>
              <span>+{lastStats.addedWatchlist} List</span>
              <span className="text-white/20">·</span>
              <span>+{lastStats.addedLikes} Liked</span>
              {lastStats.addedDislikes > 0 && (
                <>
                  <span className="text-white/20">·</span>
                  <span>+{lastStats.addedDislikes} Disliked</span>
                </>
              )}
              <span className="text-white/20">·</span>
              <span className="text-[#9CA3AF]">{lastStats.preservedExisting} Preserved</span>
            </div>
          )}

          {lastStats && lastStats.unmatchedTitles.length > 0 && (
            <div className="mt-2.5 border-t border-white/[0.08] pt-2">
              <button
                type="button"
                onClick={() => setShowUnmatched((v) => !v)}
                className="text-xs font-medium text-[#F59E0B] hover:underline"
              >
                {showUnmatched ? "Hide" : "Show"} {lastStats.unmatchedTitles.length} unmatched{" "}
                {lastStats.unmatchedTitles.length === 1 ? "title" : "titles"}
              </button>
              {showUnmatched && (
                <p className="mt-1 text-xs text-[#A1A1AA]">
                  {lastStats.unmatchedTitles.join(" · ")}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Plain-English NLG Simple Guide for Procedures & Rules */}
      <div
        id="ht-simple-guide-card"
        className="rounded-2xl border border-white/[0.08] bg-[#131317] px-4 py-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-white">
              Simple Guide: Steps &amp; Rules in Plain English
            </p>
            <p className="text-[11px] text-[#9CA3AF]">
              Quick, jargon-free answers on moving devices, Smart Merge rules, OTT files, and privacy.
            </p>
          </div>
          <button
            type="button"
            id="ht-toggle-simple-guide-btn"
            aria-expanded={guideOpen}
            onClick={() => setGuideOpen((open) => !open)}
            className="min-h-[44px] shrink-0 rounded-xl border border-white/15 bg-[#1B1B22] px-3.5 text-xs font-semibold text-[#E6B84C] transition-colors hover:bg-white/[0.1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E6B84C]"
          >
            {guideOpen ? "Hide Guide" : "Explain Simply"}
          </button>
        </div>

        {guideOpen && (
          <div className="mt-3.5 space-y-3 border-t border-white/[0.08] pt-3.5">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(
                [
                  { topic: "move_devices", label: "Move to another phone or TV" },
                  { topic: "merge_rules", label: "Will this erase my ratings?" },
                  { topic: "ott_exports", label: "Get Netflix / Prime / Hotstar files" },
                  { topic: "privacy_safety", label: "Are my passwords safe?" },
                ] as Array<{ topic: TransferGuideTopic; label: string }>
              ).map((item) => {
                const selected = activeGuideTopic === item.topic;
                return (
                  <button
                    key={item.topic}
                    type="button"
                    onClick={() => askPlainGuide(item.topic)}
                    className={`min-h-[44px] rounded-xl border px-3 py-2 text-left text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E6B84C] ${
                      selected
                        ? "border-[#E6B84C]/70 bg-[#E6B84C]/12 text-white"
                        : "border-white/[0.1] bg-[#09090B]/70 text-[#D4D4D8] hover:border-white/25 hover:text-white"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (guideQuestion.trim()) {
                  askPlainGuide("custom", guideQuestion);
                }
              }}
              className="flex flex-wrap gap-2"
            >
              <label htmlFor="ht-guide-question-input" className="sr-only">
                Ask about any step or rule in plain English
              </label>
              <input
                id="ht-guide-question-input"
                type="text"
                maxLength={240}
                value={guideQuestion}
                onChange={(e) => setGuideQuestion(e.target.value)}
                placeholder="Ask any question (e.g. How does Undo work? Can I open this in Excel?)"
                className="min-h-[44px] min-w-[200px] flex-1 rounded-xl border border-white/[0.12] bg-[#09090B] px-3 text-xs text-white placeholder:text-[#71717A] focus:border-[#E6B84C]/70 focus:outline-none"
              />
              <button
                type="submit"
                id="ht-guide-ask-btn"
                disabled={!guideQuestion.trim()}
                className="min-h-[44px] shrink-0 rounded-xl bg-[#E6B84C] px-4 text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E6B84C] disabled:opacity-45"
              >
                Ask
              </button>
            </form>

            <div
              id="ht-simple-guide-answer"
              role="region"
              aria-live="polite"
              className="rounded-xl border border-white/[0.08] bg-[#09090B]/85 p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[#E6B84C]">{guideAnswer.title}</p>
                {guideRefining && (
                  <span className="font-mono text-[11px] text-[#9CA3AF]">Updating…</span>
                )}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-white">{guideAnswer.summary}</p>
              <ol className="mt-2.5 space-y-1.5 pl-4 text-xs leading-relaxed text-[#D4D4D8] list-decimal">
                {guideAnswer.steps.map((step, idx) => (
                  <li key={`${idx}-${step.slice(0, 16)}`}>{step}</li>
                ))}
              </ol>
              {guideAnswer.ruleTip && (
                <p className="mt-2.5 border-t border-white/[0.08] pt-2 text-[11px] leading-relaxed text-[#A1A1AA]">
                  {guideAnswer.ruleTip}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Progressive Disclosure for Live Trackers & Companion Helper */}
      {onOpenAdvancedHub && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#131317] px-4 py-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-white">
              Trakt, Letterboxd Diary &amp; OTT Browser Helper
            </p>
            <p className="text-[11px] text-[#9CA3AF]">
              Link live movie trackers or copy the read-only helper for OTT apps.
            </p>
          </div>
          <button
            type="button"
            id="ht-open-ott-import-hub-btn"
            onClick={onOpenAdvancedHub}
            className="min-h-[44px] shrink-0 rounded-xl border border-white/15 bg-[#1B1B22] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-white/[0.12]"
          >
            Open Live Connectors
          </button>
        </div>
      )}
    </section>
  );
}
