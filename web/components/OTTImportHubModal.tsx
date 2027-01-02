"use client";

import React, { useEffect, useMemo, useState } from "react";
import { getWebApiUrl, isCrossOriginWebApi } from "@/lib/apiClient";
import {
  buildLocalCompanionHelperScript,
  parseMultiPlatformWatchHistory,
  type CompanionPlatformKey,
  type ImportHistoryReceipt,
  type ParsedHistoryEntry,
} from "@/lib/watchHistoryImporter";
import {
  buildLocalImportNlgSummary,
  smartMergeOttHistoryEntries,
} from "@/lib/ottTransferEngine";
import type { Movie, Profile } from "@/lib/types";

interface OTTImportHubModalProps {
  open: boolean;
  profile: Profile;
  allMovies: Movie[];
  onClose: () => void;
  onApplyProfile: (next: Profile, receipt: ImportHistoryReceipt) => void;
}

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

const COMPANION_PLATFORMS: Array<{
  key: CompanionPlatformKey;
  label: string;
  urlHint: string;
}> = [
  { key: "netflix", label: "Netflix", urlHint: "netflix.com/browse/my-list or viewingactivity" },
  { key: "prime", label: "Prime Video", urlHint: "primevideo.com/mystuff or watch-history" },
  { key: "jiohotstar", label: "JioHotstar", urlHint: "hotstar.com/in/mypage" },
  { key: "appletv", label: "Apple TV+", urlHint: "tv.apple.com (Up Next / Watchlist)" },
];

export function OTTImportHubModal({
  open,
  profile,
  allMovies,
  onClose,
  onApplyProfile,
}: OTTImportHubModalProps) {
  const [tab, setTab] = useState<"exports" | "connected" | "companion">("exports");
  const [dragActive, setDragActive] = useState(false);
  const [previewEntries, setPreviewEntries] = useState<ParsedHistoryEntry[]>([]);
  const [previewSourceLabel, setPreviewSourceLabel] = useState<string>("");
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Connected trackers state
  const [letterboxdUser, setLetterboxdUser] = useState("");
  const [syncBusy, setSyncBusy] = useState(false);

  // Local companion helper state
  const [companionPlatform, setCompanionPlatform] = useState<CompanionPlatformKey>("netflix");
  const [companionPaste, setCompanionPaste] = useState("");
  const [copiedScript, setCopiedScript] = useState(false);

  useEffect(() => {
    if (!open) {
      setPreviewEntries([]);
      setPreviewSourceLabel("");
      setStatus(null);
      setCopiedScript(false);
    }
  }, [open]);

  // Listen for Trakt OAuth popup completion
  useEffect(() => {
    if (!open) return;
    const onMessage = (event: MessageEvent) => {
      const apiOrigin = (() => {
        try {
          const base = getWebApiUrl("/api/auth/trakt/callback");
          return base.startsWith("http") ? new URL(base).origin : window.location.origin;
        } catch {
          return window.location.origin;
        }
      })();
      if (event.origin !== window.location.origin && event.origin !== apiOrigin) return;
      const data = event.data as { type?: string; payload?: unknown; error?: string } | null;
      if (!data || typeof data !== "object") return;
      if (data.type === "TRAKT_SYNC_ERROR") {
        setSyncBusy(false);
        setStatus({ kind: "error", text: data.error || "Trakt sync failed." });
        return;
      }
      if (data.type === "TRAKT_SYNC_SUCCESS" && data.payload) {
        setSyncBusy(false);
        const parsed = parseMultiPlatformWatchHistory(JSON.stringify(data.payload), "trakt_json");
        if (parsed.length === 0) {
          setStatus({ kind: "error", text: "Connected Trakt, but no movie history/watchlist entries were found." });
          return;
        }
        setPreviewEntries(parsed);
        setPreviewSourceLabel("Trakt Live Sync");
        setStatus({ kind: "ok", text: `Fetched ${parsed.length} movies from Trakt. Review and apply below.` });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [open]);

  const previewBundle = useMemo(() => {
    if (previewEntries.length === 0) return null;
    const { outcome, receipt } = smartMergeOttHistoryEntries(
      profile,
      previewEntries,
      allMovies,
      previewSourceLabel || "OTT Export"
    );
    return {
      receipt,
      nlg: buildLocalImportNlgSummary(outcome.stats),
    };
  }, [previewEntries, profile, allMovies, previewSourceLabel]);

  const previewSummary = previewBundle?.receipt ?? null;

  const companionScript = useMemo(
    () => buildLocalCompanionHelperScript(companionPlatform),
    [companionPlatform]
  );

  if (!open) return null;

  const ingestFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setStatus(null);
    const collected: ParsedHistoryEntry[] = [];
    try {
      for (const file of files.slice(0, 6)) {
        if (file.size > MAX_IMPORT_BYTES) {
          setStatus({ kind: "error", text: `${file.name} exceeds 5 MB limit.` });
          return;
        }
        const text = await file.text();
        const entries = parseMultiPlatformWatchHistory(text, "auto");
        collected.push(...entries);
      }
      if (collected.length === 0) {
        setStatus({
          kind: "error",
          text: "No movie signals found. Try Netflix ViewingActivity/Ratings/MyList CSV, Prime Video, JioHotstar, Apple TV+, IMDb, Letterboxd, or Trakt JSON.",
        });
        return;
      }
      setPreviewEntries(collected);
      setPreviewSourceLabel(files.map((f) => f.name).join(", "));
      setStatus({
        kind: "ok",
        text: `Parsed ${collected.length} entries across ${files.length} file${files.length > 1 ? "s" : ""}. Review matches below.`,
      });
    } catch {
      setStatus({ kind: "error", text: "Could not read selected export file(s)." });
    }
  };

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    await ingestFiles(files);
    e.target.value = "";
  };

  const handleTraktConnect = async () => {
    setSyncBusy(true);
    setStatus(null);
    try {
      const res = await fetch(getWebApiUrl("/api/auth/trakt/url/"), {
        method: "GET",
        mode: isCrossOriginWebApi() ? "cors" : undefined,
        credentials: isCrossOriginWebApi() ? "include" : "same-origin",
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setStatus({
          kind: "error",
          text: data.error || "Trakt OAuth is not configured yet. You can still upload a Trakt JSON export.",
        });
        setSyncBusy(false);
        return;
      }
      const authPopup = window.open(data.url, "cineq_trakt_oauth", "width=560,height=700");
      if (!authPopup) {
        setStatus({
          kind: "error",
          text: "Popup was blocked by your browser. Allow popups for CineQ or drop a Trakt JSON export.",
        });
        setSyncBusy(false);
      }
    } catch {
      setStatus({ kind: "error", text: "Could not reach Trakt OAuth endpoint." });
      setSyncBusy(false);
    }
  };

  const handleLetterboxdSync = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = letterboxdUser.trim().replace(/^@+/, "");
    if (!clean) return;
    setSyncBusy(true);
    setStatus(null);
    try {
      const res = await fetch(
        getWebApiUrl(`/api/ott/letterboxd/?username=${encodeURIComponent(clean)}`),
        {
          method: "GET",
          mode: isCrossOriginWebApi() ? "cors" : undefined,
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        entries?: ParsedHistoryEntry[];
        error?: string;
      };
      if (!res.ok || !Array.isArray(data.entries)) {
        setStatus({ kind: "error", text: data.error || "Could not load Letterboxd diary." });
        return;
      }
      if (data.entries.length === 0) {
        setStatus({ kind: "error", text: `No public diary movies found for @${clean}.` });
        return;
      }
      setPreviewEntries(data.entries);
      setPreviewSourceLabel(`Letterboxd @${clean}`);
      setStatus({ kind: "ok", text: `Loaded ${data.entries.length} diary entries from @${clean}.` });
    } catch {
      setStatus({ kind: "error", text: "Could not reach Letterboxd sync service." });
    } finally {
      setSyncBusy(false);
    }
  };

  const handleParseCompanionPaste = () => {
    setStatus(null);
    const parsed = parseMultiPlatformWatchHistory(companionPaste, "auto");
    if (parsed.length === 0) {
      setStatus({
        kind: "error",
        text: "Could not parse pasted companion JSON or title lines. Run the helper script on your OTT tab and paste the copied output.",
      });
      return;
    }
    setPreviewEntries(parsed);
    setPreviewSourceLabel(`Companion Helper (${companionPlatform})`);
    setStatus({ kind: "ok", text: `Parsed ${parsed.length} titles from Companion payload.` });
  };

  const handleCopyHelperScript = async () => {
    try {
      await navigator.clipboard.writeText(companionScript);
      setCopiedScript(true);
      window.setTimeout(() => setCopiedScript(false), 2500);
    } catch {
      setCopiedScript(false);
    }
  };

  const handleConfirmApply = () => {
    if (!previewSummary) return;
    const nlgText = previewBundle?.nlg.summary;
    onApplyProfile(previewSummary.profile, previewSummary);
    setPreviewEntries([]);
    setPreviewSourceLabel("");
    setStatus({
      kind: "ok",
      text:
        nlgText ||
        `Applied ${previewSummary.matchedCount} matched movies (${previewSummary.addedLikes} liked, ${previewSummary.addedDislikes} disliked, ${previewSummary.addedWatchlist} watch later, ${previewSummary.addedAbandoned} dropped) to your True-Taste graph.`,
    });
  };

  const importHistoryMeta = Object.entries(profile.data.ottImportMeta || {});

  return (
    <div
      id="ht-ott-import-hub-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Import OTT Taste & History"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/85 p-0 sm:items-center sm:p-4"
    >
      <div className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border border-white/15 bg-[#161618] p-5 pb-[calc(20px+env(safe-area-inset-bottom))] text-white shadow-2xl sm:rounded-2xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[#F5C518]">
              Zero-Password Taste Extraction
            </p>
            <h2 className="mt-1 text-lg font-bold tracking-tight sm:text-xl">
              Import Your OTT Likes, Dislikes &amp; Watch Later
            </h2>
            <p className="mt-1 text-xs text-[#9CA3AF]">
              Bring real signals from Netflix, Prime Video, JioHotstar, Apple TV+, Trakt, and Letterboxd to defeat OTT hype bias. We never ask for OTT passwords.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close OTT import hub"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/18 bg-[#141414] text-lg text-white hover:bg-white/10"
          >
            ×
          </button>
        </div>

        {/* 3-Tab Switcher */}
        <div className="mt-4 grid grid-cols-3 gap-2">
          {(
            [
              { key: "exports", label: "Official Exports" },
              { key: "connected", label: "Trakt & Letterboxd" },
              { key: "companion", label: "Browser Helper" },
            ] as const
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => {
                setTab(t.key);
                setStatus(null);
              }}
              className={`min-h-[44px] rounded-xl px-2 text-xs font-semibold transition-colors ${
                tab === t.key
                  ? "bg-[#E6B84C] text-[#09090B]"
                  : "border border-white/12 bg-[#111113] text-[#B3B3B3] hover:text-white"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Tab 1: Official GDPR / Account Exports */}
        {tab === "exports" && (
          <div className="mt-4 space-y-3">
            <label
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
                if (dropped.length > 0) void ingestFiles(dropped);
              }}
              className={`flex min-h-[104px] w-full cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed p-4 text-center transition-colors ${
                dragActive
                  ? "border-[#E6B84C] bg-[#E6B84C]/10"
                  : "border-white/25 bg-[#111113] hover:border-[#F5C518]/60"
              }`}
            >
              <span className="text-sm font-semibold text-white">
                {dragActive
                  ? "Drop OTT Export Files Here"
                  : "Drop or Select Export Files (CSV, JSON, or TXT — multi-select)"}
              </span>
              <span className="mt-1 text-xs text-[#9CA3AF]">
                Netflix (ViewingActivity.csv, Ratings.csv, MyList.csv) · Prime Video · JioHotstar · Apple TV+ · IMDb · Letterboxd · Trakt
              </span>
              <input
                id="ht-ott-export-file-input"
                type="file"
                multiple
                accept=".csv,.json,.txt"
                onChange={handleFilesSelected}
                className="hidden"
              />
            </label>

            <div className="grid grid-cols-1 gap-2 text-xs text-[#B3B3B3] sm:grid-cols-2">
              <div className="rounded-xl border border-white/10 bg-[#111113] p-3">
                <p className="font-semibold text-white">Netflix GDPR Bundle</p>
                <p className="mt-0.5 text-[#9CA3AF]">
                  Upload <span className="text-white">ViewingActivity.csv</span> (auto-detects &lt;10m drop-offs), <span className="text-white">Ratings.csv</span> (Thumbs Up/Down), and <span className="text-white">MyList.csv</span> together.
                </p>
              </div>
              <div className="rounded-xl border border-white/10 bg-[#111113] p-3">
                <p className="font-semibold text-white">Prime, JioHotstar &amp; Apple TV+</p>
                <p className="mt-0.5 text-[#9CA3AF]">
                  Upload official privacy export CSV/JSON files to import watched history, ratings, and Up Next / Watch Later lists.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: Connected Trackers (Trakt OAuth + Letterboxd RSS) */}
        {tab === "connected" && (
          <div className="mt-4 space-y-3.5">
            <div className="rounded-xl border border-white/10 bg-[#111113] p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">Trakt Live OAuth Sync</h3>
                  <p className="mt-0.5 text-xs text-[#9CA3AF]">
                    Pulls your movie watch history, 1–10 ratings, and Watchlist with exact TMDB IDs.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={syncBusy}
                  onClick={() => void handleTraktConnect()}
                  className="min-h-[44px] rounded-xl bg-[#E6B84C] px-4 text-xs font-semibold text-[#09090B] hover:bg-[#F2CA63] disabled:opacity-50"
                >
                  {syncBusy ? "Connecting…" : "Connect Trakt"}
                </button>
              </div>
            </div>

            <form
              onSubmit={handleLetterboxdSync}
              className="rounded-xl border border-white/10 bg-[#111113] p-4"
            >
              <h3 className="text-sm font-semibold text-white">Letterboxd Public Diary Sync</h3>
              <p className="mt-0.5 text-xs text-[#9CA3AF]">
                Enter your Letterboxd username to import recent watched films, star ratings, and likes via official RSS.
              </p>
              <div className="mt-3 flex gap-2">
                <input
                  type="text"
                  value={letterboxdUser}
                  onChange={(e) => setLetterboxdUser(e.target.value)}
                  placeholder="Letterboxd username (e.g. cinephile)"
                  aria-label="Letterboxd username"
                  className="min-h-[44px] flex-1 rounded-xl border border-white/15 bg-[#18181A] px-3 text-sm text-white placeholder:text-[#7A7A7A] focus:border-white/40 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={syncBusy || !letterboxdUser.trim()}
                  className="min-h-[44px] rounded-xl bg-white px-4 text-xs font-bold text-black hover:bg-white/90 disabled:opacity-50"
                >
                  Sync Diary
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Tab 3: Local Browser Companion Helper */}
        {tab === "companion" && (
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {COMPANION_PLATFORMS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => {
                    setCompanionPlatform(p.key);
                    setCopiedScript(false);
                  }}
                  className={`min-h-[40px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                    companionPlatform === p.key
                      ? "bg-white text-black"
                      : "border border-white/12 bg-[#111113] text-[#B3B3B3] hover:text-white"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="rounded-xl border border-white/10 bg-[#111113] p-3.5 text-xs text-[#CCCCCC]">
              <p className="font-semibold text-white">
                How it works (100% local in your own browser tab):
              </p>
              <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[#9CA3AF]">
                <li>
                  Open{" "}
                  <span className="text-white">
                    {COMPANION_PLATFORMS.find((p) => p.key === companionPlatform)?.urlHint}
                  </span>{" "}
                  while logged in.
                </li>
                <li>Copy the read-only helper snippet below and run it in DevTools Console (or as a bookmarklet).</li>
                <li>Paste the copied JSON output below to import your My List &amp; Recently Watched titles.</li>
              </ol>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyHelperScript()}
                  className="min-h-[42px] rounded-lg bg-white/12 px-3.5 text-xs font-semibold text-white hover:bg-white/20"
                >
                  {copiedScript ? "Helper Snippet Copied ✓" : "Copy Read-Only Helper Snippet"}
                </button>
              </div>
            </div>

            <textarea
              rows={4}
              value={companionPaste}
              onChange={(e) => setCompanionPaste(e.target.value)}
              placeholder='Paste Companion JSON here (or plain lines like "Vikram Vedha - liked", "RRR - watch later")…'
              className="w-full rounded-xl border border-white/15 bg-[#111113] p-3 font-mono text-xs text-white placeholder:text-[#7A7A7A] focus:border-white/40 focus:outline-none"
            />
            <button
              type="button"
              disabled={!companionPaste.trim()}
              onClick={handleParseCompanionPaste}
              className="min-h-[44px] w-full rounded-xl bg-white/12 text-xs font-semibold text-white hover:bg-white/20 disabled:opacity-40"
            >
              Preview Companion Import
            </button>
          </div>
        )}

        {/* Live Match Preview Card */}
        {previewSummary && (
          <div className="mt-4 rounded-xl border border-[#46D369]/35 bg-[#46D369]/[0.07] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-[#46D369]">
                  Ready to Apply · {previewSourceLabel}
                </p>
                <p className="mt-0.5 text-xs text-[#D4D4D4]">
                  {previewBundle?.nlg.summary ||
                    `Matched ${previewSummary.matchedCount} of ${previewSummary.parsedCount} movie signals in catalog`}
                </p>
              </div>
              <button
                type="button"
                id="ht-ott-confirm-apply-btn"
                onClick={handleConfirmApply}
                className="min-h-[44px] rounded-xl bg-[#46D369] px-4 text-xs font-bold text-black hover:opacity-90"
              >
                Apply to True-Taste Graph
              </button>
            </div>
            <div className="mt-3 grid grid-cols-5 gap-2 text-center text-xs">
              <div className="rounded-lg bg-black/30 p-2">
                <div className="font-bold text-white">{previewSummary.addedWatched}</div>
                <div className="text-[11px] text-[#9CA3AF]">Watched</div>
              </div>
              <div className="rounded-lg bg-black/30 p-2">
                <div className="font-bold text-[#46D369]">{previewSummary.addedLikes}</div>
                <div className="text-[11px] text-[#9CA3AF]">Liked</div>
              </div>
              <div className="rounded-lg bg-black/30 p-2">
                <div className="font-bold text-[#FF6B6B]">{previewSummary.addedDislikes}</div>
                <div className="text-[11px] text-[#9CA3AF]">Disliked</div>
              </div>
              <div className="rounded-lg bg-black/30 p-2">
                <div className="font-bold text-[#F5C518]">{previewSummary.addedWatchlist}</div>
                <div className="text-[11px] text-[#9CA3AF]">Watch Later</div>
              </div>
              <div className="rounded-lg bg-black/30 p-2">
                <div className="font-bold text-[#F97316]">{previewSummary.addedAbandoned}</div>
                <div className="text-[11px] text-[#9CA3AF]">Dropped</div>
              </div>
            </div>
          </div>
        )}

        {status && (
          <p
            role="status"
            className={`mt-3 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
              status.kind === "ok"
                ? "border-[#46D369]/35 bg-[#46D369]/10 text-[#46D369]"
                : "border-[#F40612]/35 bg-[#F40612]/10 text-[#FF6B6B]"
            }`}
          >
            {status.text}
          </p>
        )}

        {/* Previously Imported OTT Provenance */}
        {importHistoryMeta.length > 0 && (
          <div className="mt-4 border-t border-white/10 pt-3">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#8C8C8C]">
              Imported OTT Sources
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {importHistoryMeta.map(([prov, info]) => (
                <span
                  key={prov}
                  className="rounded-lg border border-white/10 bg-[#111113] px-2.5 py-1 text-xs text-[#CCCCCC]"
                >
                  {prov.replace(/_export|_helper/g, "").toUpperCase()} · {info.matched} matched
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
