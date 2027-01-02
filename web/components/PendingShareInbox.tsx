"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { searchMoviesWithNearby } from "@/lib/smartSearch";
import { isSafeHttpsUrl } from "@/lib/ottPlatforms";
import { getWebApiUrl, isCrossOriginWebApi } from "@/lib/apiClient";
import type { Movie, PendingShareItem } from "@/lib/types";

export interface AudioListenMatchResult {
  matchedTitle?: string;
  matchedYear?: string;
  transcript?: string;
  tmdbSuggestions?: Array<{
    tmdbId?: number;
    title: string;
    year: string;
    originalLanguage?: string;
    posterPath?: string | null;
    overview?: string;
    genreIds?: number[];
    voteAverage?: number;
    voteCount?: number;
    releaseDate?: string;
  }>;
  canonical?: {
    tmdbId: number;
    title: string;
    year: string;
    originalLanguage?: string;
    posterPath?: string | null;
    overview?: string;
    genreIds?: number[];
    voteAverage?: number;
    voteCount?: number;
    releaseDate?: string;
  } | null;
  reason?: string;
}

interface PendingShareInboxProps {
  items: PendingShareItem[];
  catalog: Movie[];
  screenshotBusy: boolean;
  screenshotHint: string | null;
  onSelectMovie: (item: PendingShareItem, movie: Movie) => void;
  onRemoveItem: (itemId: string) => void;
  onUploadScreenshot: (file: File, item: PendingShareItem) => void;
  onAutoRetryItem: (item: PendingShareItem) => Promise<{
    resolved: boolean;
    message?: string;
    suggestedQuery?: string;
    globalCandidates?: Movie[];
  }>;
  onAudioListenResolved: (item: PendingShareItem, result: AudioListenMatchResult) => void;
}

function formatPlatformLabel(host: string, url: string): string {
  const h = (host || "").toLowerCase();
  if (h.includes("instagram") || h === "instagr.am") {
    return /\/reel/i.test(url) ? "Instagram Reel" : "Instagram Post";
  }
  if (h.includes("youtube") || h === "youtu.be") {
    return /\/shorts\//i.test(url) ? "YouTube Short" : "YouTube Video";
  }
  if (h.includes("tiktok")) return "TikTok Clip";
  if (h.includes("x.com") || h.includes("twitter")) return "X Post";
  if (h.includes("threads")) return "Threads Post";
  if (h.includes("facebook") || h === "fb.watch") return "Facebook Reel";
  if (h.includes("reddit")) return "Reddit Post";
  return host || "Shared Link";
}

function formatShortUrl(url: string): string {
  try {
    const u = new URL(url);
    const cleanPath = u.pathname.replace(/\/+$/, "");
    return `${u.hostname.replace(/^www\./, "")}${cleanPath}`.slice(0, 56);
  } catch {
    return url.slice(0, 56);
  }
}

const LISTEN_DURATION_SEC = 6;

export function PendingShareInbox({
  items,
  catalog,
  screenshotBusy,
  screenshotHint,
  onSelectMovie,
  onRemoveItem,
  onUploadScreenshot,
  onAutoRetryItem,
  onAudioListenResolved,
}: PendingShareInboxProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [manualFallbackId, setManualFallbackId] = useState<string | null>(null);
  const [queryById, setQueryById] = useState<Record<string, string>>({});
  const [statusById, setStatusById] = useState<Record<string, string>>({});
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [listeningId, setListeningId] = useState<string | null>(null);
  const [listenSecondsLeft, setListenSecondsLeft] = useState<number>(LISTEN_DURATION_SEC);
  const [audioAnalyzingId, setAudioAnalyzingId] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [globalHitsById, setGlobalHitsById] = useState<Record<string, Movie[]>>({});
  const [globalSearchingId, setGlobalSearchingId] = useState<string | null>(null);

  const screenshotInputRef = useRef<HTMLInputElement | null>(null);
  const activeScreenshotItemRef = useRef<PendingShareItem | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const listenTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const listenAutoStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopActiveListening = useCallback(() => {
    if (listenTimerRef.current) {
      clearInterval(listenTimerRef.current);
      listenTimerRef.current = null;
    }
    if (listenAutoStopRef.current) {
      clearTimeout(listenAutoStopRef.current);
      listenAutoStopRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore stop errors
      }
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopActiveListening();
    };
  }, [stopActiveListening]);

  // Fetch global TMDB matches when a user speaks or types a clue so movies outside India also match
  const fetchGlobalMatches = useCallback(async (itemId: string, q: string, signal?: AbortSignal) => {
    const trimmed = q.trim();
    if (trimmed.length < 2) {
      setGlobalHitsById((prev) => ({ ...prev, [itemId]: [] }));
      return;
    }
    setGlobalSearchingId(itemId);
    try {
      const res = await fetch(
        getWebApiUrl(`/api/similar/?q=${encodeURIComponent(trimmed)}`),
        {
          method: "GET",
          mode: isCrossOriginWebApi() ? "cors" : undefined,
          credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
          signal,
        }
      );
      if (signal?.aborted || !res.ok) return;
      const data = (await res.json()) as { movies?: Movie[] };
      if (!signal?.aborted && Array.isArray(data.movies)) {
        setGlobalHitsById((prev) => ({ ...prev, [itemId]: data.movies!.slice(0, 4) }));
      }
    } catch {
      // silent fallback to local catalog hits
    } finally {
      if (!signal?.aborted) {
        setGlobalSearchingId((prev) => (prev === itemId ? null : prev));
      }
    }
  }, []);

  // Debounced abortable global search when query changes on expanded item
  useEffect(() => {
    if (!expandedId) return;
    const q = (queryById[expandedId] || "").trim();
    if (q.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetchGlobalMatches(expandedId, q, controller.signal);
    }, 320);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [expandedId, queryById, fetchGlobalMatches]);

  // One-tap Shazam-style "Listen to Reel" using existing server /api/resolve-shared-link audio_listen endpoint
  const handleStartAudioListen = useCallback(
    async (item: PendingShareItem) => {
      if (listeningId === item.id) {
        stopActiveListening();
        return;
      }
      if (
        typeof window === "undefined" ||
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === "undefined"
      ) {
        setStatusById((prev) => ({
          ...prev,
          [item.id]: "Microphone listening isn't supported on this browser. Try Speak Hint or Auto-Identify.",
        }));
        return;
      }

      stopActiveListening();
      setExpandedId(item.id);
      setStatusById((prev) => ({
        ...prev,
        [item.id]: "Play the Reel aloud — listening to dialogue or music for 6 seconds…",
      }));

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = stream;

        const mimeCandidates = [
          "audio/webm;codecs=opus",
          "audio/webm",
          "audio/mp4",
          "audio/ogg;codecs=opus",
        ];
        const chosenMime =
          mimeCandidates.find((m) =>
            typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(m)
          ) || "";

        const chunks: BlobPart[] = [];
        const recorder = chosenMime
          ? new MediaRecorder(stream, { mimeType: chosenMime })
          : new MediaRecorder(stream);
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };

        recorder.onstop = () => {
          if (listenTimerRef.current) {
            clearInterval(listenTimerRef.current);
            listenTimerRef.current = null;
          }
          if (listenAutoStopRef.current) {
            clearTimeout(listenAutoStopRef.current);
            listenAutoStopRef.current = null;
          }
          if (mediaStreamRef.current) {
            for (const track of mediaStreamRef.current.getTracks()) track.stop();
            mediaStreamRef.current = null;
          }
          setListeningId(null);

          const blobType = chosenMime || recorder.mimeType || "audio/webm";
          const audioBlob = new Blob(chunks, { type: blobType });
          if (audioBlob.size < 400) {
            setStatusById((prev) => ({
              ...prev,
              [item.id]: "No audio heard. Turn up the Reel volume and tap Listen again.",
            }));
            return;
          }

          setAudioAnalyzingId(item.id);
          setStatusById((prev) => ({
            ...prev,
            [item.id]: "Identifying movie from dialogue & soundtrack…",
          }));

          const reader = new FileReader();
          reader.onload = async () => {
            try {
              const dataUrl = String(reader.result || "");
              const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] || "" : dataUrl;
              const apiRes = await fetch(getWebApiUrl("/api/resolve-shared-link/"), {
                method: "POST",
                mode: isCrossOriginWebApi() ? "cors" : undefined,
                credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  mode: "audio_listen",
                  audioBase64: base64,
                  audioMimeType: blobType.split(";")[0] || "audio/webm",
                  url: item.url,
                  note: item.note,
                }),
              });
              const data = (await apiRes.json()) as {
                ok?: boolean;
                mode?: string;
                audioTranscript?: string;
                vision?: { movie_title?: string; year?: string } | null;
                tmdbSuggestions?: AudioListenMatchResult["tmdbSuggestions"];
                canonical?: AudioListenMatchResult["canonical"];
                reason?: string;
              };

              const matchedTitle =
                data.canonical?.title ||
                data.vision?.movie_title ||
                data.tmdbSuggestions?.[0]?.title ||
                "";

              if (matchedTitle) {
                setQueryById((prev) => ({ ...prev, [item.id]: matchedTitle }));
                setStatusById((prev) => ({
                  ...prev,
                  [item.id]: data.audioTranscript
                    ? `Heard "${data.audioTranscript.slice(0, 60)}" → Matched "${matchedTitle}"`
                    : `Identified "${matchedTitle}" from Reel audio.`,
                }));
                onAudioListenResolved(item, {
                  matchedTitle,
                  matchedYear: data.canonical?.year || data.vision?.year || "",
                  transcript: data.audioTranscript,
                  tmdbSuggestions: data.tmdbSuggestions,
                  canonical: data.canonical ?? null,
                });
                void fetchGlobalMatches(item.id, matchedTitle);
              } else {
                setStatusById((prev) => ({
                  ...prev,
                  [item.id]:
                    data.reason ||
                    "Couldn't catch a clear movie dialogue or song. Try Speak Hint with an actor or scene.",
                }));
              }
            } catch {
              setStatusById((prev) => ({
                ...prev,
                [item.id]: "Audio lookup hit a network snag. Try Speak Hint or Auto-Identify.",
              }));
            } finally {
              setAudioAnalyzingId(null);
            }
          };
          reader.readAsDataURL(audioBlob);
        };

        setListeningId(item.id);
        setListenSecondsLeft(LISTEN_DURATION_SEC);
        recorder.start();

        listenTimerRef.current = setInterval(() => {
          setListenSecondsLeft((prev) => (prev > 1 ? prev - 1 : 0));
        }, 1000);

        listenAutoStopRef.current = setTimeout(() => {
          if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
            mediaRecorderRef.current.stop();
          }
        }, LISTEN_DURATION_SEC * 1000);
      } catch {
        setListeningId(null);
        setStatusById((prev) => ({
          ...prev,
          [item.id]: "Microphone permission denied. Allow mic access or tap Speak Hint / Auto-Identify.",
        }));
      }
    },
    [listeningId, stopActiveListening, onAudioListenResolved, fetchGlobalMatches]
  );

  // One-tap Web Speech API voice hint ("Prabhas action", "Nani cricket", etc.)
  const handleSpeakHint = useCallback(
    (item: PendingShareItem) => {
      if (typeof window === "undefined") return;
      const w = window as unknown as {
        SpeechRecognition?: new () => {
          lang: string;
          interimResults: boolean;
          maxAlternatives: number;
          onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
          onerror: (() => void) | null;
          onend: (() => void) | null;
          start: () => void;
        };
        webkitSpeechRecognition?: new () => {
          lang: string;
          interimResults: boolean;
          maxAlternatives: number;
          onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
          onerror: (() => void) | null;
          onend: (() => void) | null;
          start: () => void;
        };
      };
      const SpeechCtor = w.SpeechRecognition || w.webkitSpeechRecognition;
      if (!SpeechCtor) {
        setExpandedId(item.id);
        setManualFallbackId(item.id);
        setStatusById((prev) => ({
          ...prev,
          [item.id]: "Voice dictation isn't available in this browser — type a 1-word actor or title below.",
        }));
        return;
      }

      setExpandedId(item.id);
      setSpeakingId(item.id);
      setStatusById((prev) => ({
        ...prev,
        [item.id]: "Say the movie name, actor, or scene…",
      }));

      try {
        const rec = new SpeechCtor();
        rec.lang = "en-IN";
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        rec.onresult = (ev) => {
          const spoken = ev.results?.[0]?.[0]?.transcript?.trim() || "";
          if (spoken) {
            setQueryById((prev) => ({ ...prev, [item.id]: spoken }));
            setStatusById((prev) => ({
              ...prev,
              [item.id]: `Heard "${spoken}" — tap a match below to add to My List.`,
            }));
            void fetchGlobalMatches(item.id, spoken);
          }
        };
        rec.onerror = () => {
          setSpeakingId(null);
          setStatusById((prev) => ({
            ...prev,
            [item.id]: "Didn't catch that. Tap Speak Hint again or try Listen to Reel.",
          }));
        };
        rec.onend = () => {
          setSpeakingId(null);
        };
        rec.start();
      } catch {
        setSpeakingId(null);
      }
    },
    [fetchGlobalMatches]
  );

  // One-tap Auto-Identify AI retry
  const handleAutoRetry = useCallback(
    async (item: PendingShareItem) => {
      if (retryingId) return;
      setRetryingId(item.id);
      setExpandedId(item.id);
      setStatusById((prev) => ({
        ...prev,
        [item.id]: "Checking public embed & open-web movie references…",
      }));
      try {
        const res = await onAutoRetryItem(item);
        if (res.resolved) {
          setStatusById((prev) => {
            const copy = { ...prev };
            delete copy[item.id];
            return copy;
          });
          return;
        }
        if (res.suggestedQuery) {
          setQueryById((prev) => ({ ...prev, [item.id]: res.suggestedQuery! }));
        }
        if (res.globalCandidates && res.globalCandidates.length > 0) {
          setGlobalHitsById((prev) => ({ ...prev, [item.id]: res.globalCandidates! }));
        }
        setStatusById((prev) => ({
          ...prev,
          [item.id]:
            res.message ||
            "Instagram locked this Reel's caption. Tap Listen while playing it or Speak a 1-word hint.",
        }));
      } catch {
        setStatusById((prev) => ({
          ...prev,
          [item.id]: "Could not reach AI lookup right now. Tap Listen to Reel or Speak Hint.",
        }));
      } finally {
        setRetryingId(null);
      }
    },
    [retryingId, onAutoRetryItem]
  );

  // Trending quick-pick movies if a user opens an item with no query yet (one-tap rescue for popular Reels)
  const quickTrendingFallback = useMemo(() => {
    return [...catalog]
      .filter((m) => m.is_released && Number(m.year) >= 2023)
      .sort((a, b) => (b.social?.buzz_score || 0) - (a.social?.buzz_score || 0) || (b.bayesian_quality || 0) - (a.bayesian_quality || 0))
      .slice(0, 4);
  }, [catalog]);

  if (items.length === 0) return null;

  return (
    <div
      id="ht-pending-share-inbox"
      className="rounded-2xl border border-white/[0.1] bg-[#141414] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white">
            Unmatched Reels &amp; Links ({items.length})
          </h2>
          <p className="mt-0.5 text-xs text-[#A3A3A3]">
            Instagram hid the caption on these links. Tap <span className="font-semibold text-white">Listen to Reel</span> while playing it or <span className="font-semibold text-white">Speak Hint</span> — no typing or screenshots needed.
          </p>
        </div>
      </div>

      {/* Hidden screenshot input kept strictly for optional secondary fallback */}
      <input
        ref={screenshotInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          const targetItem = activeScreenshotItemRef.current;
          if (file && targetItem) {
            onUploadScreenshot(file, targetItem);
          }
          e.target.value = "";
        }}
      />

      <div className="mt-4 space-y-3">
        {items.map((item) => {
          const platformLabel = formatPlatformLabel(item.sourceHost, item.url);
          const safeOpenUrl = isSafeHttpsUrl(item.url) ? item.url : null;
          const isListening = listeningId === item.id;
          const isAudioAnalyzing = audioAnalyzingId === item.id;
          const isRetrying = retryingId === item.id;
          const isSpeaking = speakingId === item.id;
          const isManualOpen = manualFallbackId === item.id;
          const currentQuery = queryById[item.id] ?? item.extractedCandidate ?? "";
          const statusMsg = statusById[item.id] || (isManualOpen ? screenshotHint : null);

          const localHits =
            currentQuery.trim().length >= 2
              ? searchMoviesWithNearby(catalog, currentQuery, {
                  activeLang: "all",
                  directLimit: 4,
                  nearbyLimit: 2,
                }).directMatches.map((d) => d.movie)
              : [];

          const globalHits = globalHitsById[item.id] || [];
          const seenIds = new Set<number>();
          const mergedSuggestions: Movie[] = [];
          for (const m of [...localHits, ...globalHits]) {
            if (!seenIds.has(m.id)) {
              seenIds.add(m.id);
              mergedSuggestions.push(m);
            }
          }

          const showSuggestions =
            mergedSuggestions.length > 0
              ? mergedSuggestions.slice(0, 6)
              : expandedId === item.id && !currentQuery.trim()
                ? quickTrendingFallback
                : [];

          return (
            <article
              key={item.id}
              className="rounded-xl border border-white/[0.08] bg-[#1C1C1C] p-3.5 sm:p-4"
            >
              {/* Header row */}
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold tracking-wide text-[#F5C518]">
                      {platformLabel}
                    </span>
                    {item.extractedCandidate && (
                      <span className="text-xs font-semibold text-white">
                        · Possible match: &ldquo;{item.extractedCandidate}&rdquo;
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-[#8C8C8C]">
                    {formatShortUrl(item.url)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {safeOpenUrl && (
                    <a
                      href={safeOpenUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-white/[0.14] bg-white/[0.05] px-3 text-xs font-semibold text-white transition-colors hover:bg-white/[0.12]"
                    >
                      Open Reel ↗
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => onRemoveItem(item.id)}
                    aria-label="Remove unmatched link"
                    className="min-h-[44px] rounded-lg px-2.5 text-xs font-medium text-[#9CA3AF] transition-colors hover:bg-white/[0.06] hover:text-white"
                  >
                    Dismiss
                  </button>
                </div>
              </div>

              {/* Zero-friction 1-tap primary action bar */}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isAudioAnalyzing || isRetrying}
                  onClick={() => void handleStartAudioListen(item)}
                  className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl px-4 text-xs font-bold transition-colors disabled:opacity-50 ${
                    isListening
                      ? "bg-[#E6B84C] text-[#09090B] hover:bg-[#F2CA63]"
                      : "bg-white text-black hover:bg-white/90"
                  }`}
                >
                  <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3Zm5-3a1 1 0 1 0-2 0 3 3 0 1 1-6 0 1 1 0 1 0-2 0 5 5 0 0 0 4 4.9V19H8a1 1 0 1 0 0 2h8a1 1 0 1 0 0-2h-3v-3.1A5 5 0 0 0 17 11Z" />
                  </svg>
                  {isListening
                    ? `Stop · Listening (${listenSecondsLeft}s)`
                    : isAudioAnalyzing
                      ? "Identifying audio…"
                      : "Listen to Reel"}
                </button>

                <button
                  type="button"
                  disabled={isRetrying || isListening || isAudioAnalyzing}
                  onClick={() => void handleAutoRetry(item)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/[0.14] bg-white/[0.07] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-white/[0.14] disabled:opacity-45"
                >
                  {isRetrying ? "Scanning web…" : "Auto-Identify AI"}
                </button>

                <button
                  type="button"
                  disabled={isSpeaking || isListening || isAudioAnalyzing}
                  onClick={() => handleSpeakHint(item)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/[0.14] bg-white/[0.07] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-white/[0.14] disabled:opacity-45"
                >
                  {isSpeaking ? "Listening to voice…" : "Speak Hint"}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const nextOpen = !isManualOpen;
                    setManualFallbackId(nextOpen ? item.id : null);
                    if (nextOpen) setExpandedId(item.id);
                  }}
                  className="min-h-[44px] rounded-xl px-3 text-xs font-medium text-[#A3A3A3] transition-colors hover:text-white"
                >
                  {isManualOpen ? "Hide manual options" : "Type or screenshot instead"}
                </button>
              </div>

              {/* Live listening progress bar */}
              {isListening && (
                <div className="mt-2.5 overflow-hidden rounded-full bg-white/[0.1] h-1.5">
                  <div
                    className="h-full bg-[#E6B84C] transition-all duration-1000"
                    style={{
                      width: `${Math.max(10, Math.round(((LISTEN_DURATION_SEC - listenSecondsLeft) / LISTEN_DURATION_SEC) * 100))}%`,
                    }}
                  />
                </div>
              )}

              {/* Clear status feedback */}
              {statusMsg && (
                <p className="mt-2.5 text-xs text-[#F5C518]">{statusMsg}</p>
              )}

              {/* Instant 1-tap visual movie match cards */}
              {showSuggestions.length > 0 && (
                <div className="mt-3 border-t border-white/[0.08] pt-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]">
                      {currentQuery.trim().length >= 2
                        ? `Tap to add match${globalSearchingId === item.id ? " · searching global TMDB…" : ""}`
                        : "Trending Reel movies · 1-tap add"}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {showSuggestions.map((movie) => {
                      const hasIndianOtt = (movie.platforms || []).length > 0;
                      return (
                        <button
                          key={movie.id}
                          type="button"
                          onClick={() => onSelectMovie(item, movie)}
                          className="flex min-h-[56px] items-center gap-3 rounded-xl border border-white/[0.1] bg-[#121212] p-2 text-left transition-colors hover:border-[#46D369] hover:bg-[#191919]"
                        >
                          {movie.poster_url ? (
                            <img
                              src={movie.poster_url}
                              alt=""
                              width={32}
                              height={48}
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="h-12 w-8 shrink-0 rounded object-cover"
                            />
                          ) : (
                            <div className="flex h-12 w-8 shrink-0 items-center justify-center rounded bg-white/[0.08] text-xs font-bold text-[#9CA3AF]">
                              {movie.year || "Film"}
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-bold text-white">
                              {movie.title}
                            </p>
                            <p className="truncate text-xs text-[#9E9E9E]">
                              {movie.year || "—"}
                              {movie.lang_code ? ` · ${movie.lang_code.toUpperCase()}` : ""}
                              {hasIndianOtt
                                ? ` · ${movie.platforms[0]}`
                                : " · Global pick"}
                            </p>
                          </div>
                          <span className="shrink-0 rounded-lg bg-[#46D369]/15 px-2.5 py-1.5 text-xs font-bold text-[#46D369]">
                            + Add
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Collapsed manual fallback (only for power users who want to type or paste a screenshot) */}
              {isManualOpen && (
                <div
                  onPaste={(e) => {
                    const imgItem = Array.from(e.clipboardData?.items || []).find((ci) =>
                      ci.type.startsWith("image/")
                    );
                    const file = imgItem?.getAsFile();
                    if (file) {
                      e.preventDefault();
                      onUploadScreenshot(file, item);
                    }
                  }}
                  className="mt-3 space-y-2.5 border-t border-white/[0.08] pt-3"
                >
                  <input
                    type="text"
                    value={currentQuery}
                    onChange={(e) => {
                      const val = e.target.value;
                      setQueryById((prev) => ({ ...prev, [item.id]: val }));
                    }}
                    placeholder="Search any movie worldwide (actor, title, or language)…"
                    className="min-h-[44px] w-full rounded-xl border border-white/[0.14] bg-[#0D0D0D] px-3.5 text-xs text-white placeholder:text-[#8C8C8C] focus:border-white/40 focus:outline-none"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={screenshotBusy}
                      onClick={() => {
                        activeScreenshotItemRef.current = item;
                        screenshotInputRef.current?.click();
                      }}
                      className="min-h-[44px] rounded-lg border border-white/[0.12] bg-white/[0.06] px-3 text-xs font-semibold text-white hover:bg-white/[0.12] disabled:opacity-45"
                    >
                      {screenshotBusy ? "Analyzing image…" : "Upload Screenshot"}
                    </button>
                    <span className="text-[11px] text-[#8C8C8C]">
                      Optional · Ctrl+V paste also works · image is never stored
                    </span>
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
