"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  askVoiceAssistant,
  parseConversationalIntent,
  streamConversationalReply,
  synthesizeConversationalReply,
  transcribeConversationalAudio,
  type SmartSearchApiItem,
} from "@/lib/apiClient";
import { buildFallbackOttUrl, resolveMovieOttActions } from "@/lib/ottPlatforms";
import { searchMoviesWithNearby } from "@/lib/smartSearch";
import { launchOttDeepLink } from "@/lib/tvBridge";
import type { Movie } from "@/lib/types";

interface SpeechRecInstance {
  lang: string;
  interimResults?: boolean;
  maxAlternatives?: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onresult: ((ev: {
    results: ArrayLike<{ isFinal?: boolean; 0?: { transcript?: string } }>;
  }) => void) | null;
  start: () => void;
  stop: () => void;
}

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  items?: SmartSearchApiItem[];
  externalItems?: SmartSearchApiItem[];
  llmUsed?: boolean;
  notFound?: boolean;
}

interface VoiceAssistantModalProps {
  open: boolean;
  catalog: Movie[];
  activeLang: "all" | "te" | "hi" | "en";
  activePlatform: string;
  onClose: () => void;
  onOpenMovie: (movie: Movie) => void;
  onApplySearch: (query: string) => void;
}

function toApiItemFromMovie(m: Movie, reason: string): SmartSearchApiItem {
  return {
    tmdb_id: m.id,
    title: m.title,
    year: Number(m.year) || null,
    original_language: m.lang_code || "",
    lang_code: m.lang_code || "",
    genres: m.genres || [],
    moods: m.moods || [],
    platforms: m.platforms || [],
    director: m.director || "",
    cast: m.cast ? m.cast.split(",").map((s) => s.trim()).filter(Boolean) : [],
    overview: m.overview || "",
    vote_average: parseFloat(String(m.score || "0")) || 0,
    vote_count: 0,
    poster_path: m.poster_url || "",
    source: "catalog",
    match_score: 1,
    match_reason: reason,
  };
}

export function VoiceAssistantModal({
  open,
  catalog,
  activeLang,
  activePlatform,
  onClose,
  onOpenMovie,
  onApplySearch,
}: VoiceAssistantModalProps) {
  const [messages, setMessages] = useState<ChatTurn[]>([
    {
      id: "welcome",
      role: "assistant",
      content:
        "Tap the mic or type a movie title, partial name, actor, or mood. I can search the full database and online to help you find it.",
    },
  ]);
  const [input, setInput] = useState("");
  const [listening, setListening] = useState(false);
  const [interimText, setInterimText] = useState("");
  const [loading, setLoading] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(true);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const recRef = useRef<SpeechRecInstance | null>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordStartRef = useRef<number>(0);
  const recordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const constraintsRef = useRef<Record<string, unknown>>({});
  const endRef = useRef<HTMLDivElement>(null);

  const stopAudioPlayback = useCallback(() => {
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.src = "";
      } catch {
        // ignore
      }
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      try {
        URL.revokeObjectURL(audioUrlRef.current);
      } catch {
        // ignore
      }
      audioUrlRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }, []);

  const stopMediaRecording = useCallback(() => {
    if (recordTimerRef.current) {
      clearTimeout(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaRecRef.current && mediaRecRef.current.state !== "inactive") {
      try {
        mediaRecRef.current.stop();
      } catch {
        // ignore
      }
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      mediaStreamRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!open) {
      try {
        recRef.current?.stop();
      } catch {
        // ignore
      }
      stopMediaRecording();
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      stopAudioPlayback();
      setListening(false);
      setInterimText("");
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, stopAudioPlayback, stopMediaRecording]);

  useEffect(() => {
    return () => {
      try {
        recRef.current?.stop();
      } catch {
        // ignore
      }
      stopMediaRecording();
      streamAbortRef.current?.abort();
      stopAudioPlayback();
    };
  }, [stopAudioPlayback, stopMediaRecording]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  const speakBrowserFallback = useCallback((text: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "en-IN";
      utter.rate = 1.02;
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore synthesis failures
    }
  }, []);

  const speak = useCallback(
    async (text: string) => {
      if (!speakReplies || typeof window === "undefined" || !text.trim()) return;
      stopAudioPlayback();
      const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim();
      if (apiBase) {
        try {
          const blob = await synthesizeConversationalReply(text.slice(0, 600));
          const url = URL.createObjectURL(blob);
          audioUrlRef.current = url;
          const audio = new Audio(url);
          audioRef.current = audio;
          audio.onended = () => stopAudioPlayback();
          audio.onerror = () => {
            stopAudioPlayback();
            speakBrowserFallback(text);
          };
          await audio.play();
          return;
        } catch {
          stopAudioPlayback();
        }
      }
      speakBrowserFallback(text);
    },
    [speakReplies, stopAudioPlayback, speakBrowserFallback]
  );

  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim().slice(0, 300);
      if (!text || loading) return;

      const userTurn: ChatTurn = {
        id: `u-${Date.now()}`,
        role: "user",
        content: text,
      };
      setMessages((prev) => [...prev, userTurn]);
      setInput("");
      setInterimText("");
      setStatusNote(null);
      setLoading(true);

      const history = [...messages.slice(-6), userTurn].map((m) => ({
        role: m.role,
        content: m.content.slice(0, 400),
      }));

      const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim();
      try {
        if (!apiBase) {
          throw new Error("API URL not configured");
        }

        // Build compact multi-turn context for NLU follow-up merging
        const recentTurns: Array<{ query: string; reply: string }> = [];
        const priorMessages = messages.filter((m) => m.id !== "welcome").slice(-6);
        for (let i = 0; i < priorMessages.length; i++) {
          if (priorMessages[i].role === "user") {
            const replyMsg = priorMessages[i + 1]?.role === "assistant" ? priorMessages[i + 1].content : "";
            recentTurns.push({
              query: priorMessages[i].content.slice(0, 200),
              reply: replyMsg.slice(0, 200),
            });
          }
        }

        // 1) Try server NLU + local/server search + streaming NLG reply
        let constraints: Record<string, unknown> = { ...constraintsRef.current };
        let nluUsed = false;
        try {
          const parsed = await parseConversationalIntent({
            query: text,
            previous: constraintsRef.current,
            turns: recentTurns.slice(-3),
          });
          if (parsed && typeof parsed === "object") {
            constraints = parsed;
            constraintsRef.current = parsed;
            nluUsed = true;
          }
        } catch {
          // Proceed to assistant chat endpoint or local fallback if NLU is unavailable
        }

        if (nluUsed) {
          const localForNlg = searchMoviesWithNearby(catalog, text, {
            activeLang,
            activePlatform,
            directLimit: 8,
            nearbyLimit: 0,
          });
          const mappedItems = localForNlg.directMatches.map((d) =>
            toApiItemFromMovie(d.movie, d.matchReason)
          );
          const streamId = `a-${Date.now()}`;
          setMessages((prev) => [
            ...prev,
            {
              id: streamId,
              role: "assistant",
              content: "",
              items: mappedItems,
              llmUsed: true,
              notFound: mappedItems.length === 0,
            },
          ]);

          const controller = new AbortController();
          streamAbortRef.current?.abort();
          streamAbortRef.current = controller;

          let streamed = "";
          try {
            await streamConversationalReply(
              {
                query: text,
                constraints,
                results: mappedItems.slice(0, 12).map((it) => ({
                  title: it.title,
                  year: it.year,
                  lang: it.lang_code,
                  genres: it.genres,
                  platforms: it.platforms,
                  reason: it.match_reason,
                })),
              },
              (chunk) => {
                streamed += chunk;
                setMessages((prev) =>
                  prev.map((m) => (m.id === streamId ? { ...m, content: streamed } : m))
                );
              },
              controller.signal
            );
            if (!streamed.trim()) {
              streamed =
                mappedItems.length > 0
                  ? `Here are the closest matches I found for "${text}".`
                  : `No movie matching "${text}" was found in your catalog right now.`;
              setMessages((prev) =>
                prev.map((m) => (m.id === streamId ? { ...m, content: streamed } : m))
              );
            }
            void speak(streamed);
            return;
          } catch {
            // Fall through to non-streaming assistant chat if SSE stream fails
            setMessages((prev) => prev.filter((m) => m.id !== streamId));
          } finally {
            if (streamAbortRef.current === controller) {
              streamAbortRef.current = null;
            }
          }
        }

        const res = await askVoiceAssistant({
          message: text,
          history,
          lang: activeLang,
          platform: activePlatform,
        });
        const assistantTurn: ChatTurn = {
          id: `a-${Date.now()}`,
          role: "assistant",
          content: res.reply,
          items: res.items,
          externalItems: res.external_items,
          llmUsed: res.llm_used,
          notFound: !res.found,
        };
        setMessages((prev) => [...prev, assistantTurn]);
        void speak(res.reply);
      } catch {
        // Offline / unauthenticated fallback: full local catalog search
        const local = searchMoviesWithNearby(catalog, text, {
          activeLang,
          activePlatform,
          directLimit: 6,
          nearbyLimit: 0,
        });
        if (local.directMatches.length > 0) {
          const top = local.directMatches[0].movie;
          const reply = `I found ${top.title}${top.year ? ` (${top.year})` : ""} in your local catalog${
            top.platforms.length ? ` on ${top.platforms[0]}` : ""
          }. (Sign in or connect the API server for Gemini AI and online search.)`;
          setMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now()}`,
              role: "assistant",
              content: reply,
              items: local.directMatches.map((d) => toApiItemFromMovie(d.movie, d.matchReason)),
            },
          ]);
          speak(reply);
        } else {
          const reply = `No movie matching "${text}" was found in the local catalog. Connect the backend API with Gemini and TMDB to search online as well.`;
          setMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now()}`,
              role: "assistant",
              content: reply,
              notFound: true,
            },
          ]);
          speak(reply);
        }
      } finally {
        setLoading(false);
      }
    },
    [loading, messages, activeLang, activePlatform, catalog, speak]
  );

  const toggleMic = useCallback(() => {
    if (listening) {
      if (mediaRecRef.current && mediaRecRef.current.state !== "inactive") {
        stopMediaRecording();
        setListening(false);
        return;
      }
      if (recRef.current) {
        try {
          recRef.current.stop();
        } catch {
          // ignore
        }
      }
      setListening(false);
      return;
    }

    const startBrowserSpeech = () => {
      const SpeechRec =
        (
          window as unknown as {
            SpeechRecognition?: new () => SpeechRecInstance;
            webkitSpeechRecognition?: new () => SpeechRecInstance;
          }
        ).SpeechRecognition ||
        (
          window as unknown as {
            webkitSpeechRecognition?: new () => SpeechRecInstance;
          }
        ).webkitSpeechRecognition;

      if (!SpeechRec) {
        setStatusNote("Browser mic is not supported here. Type your movie question below.");
        return;
      }

      try {
        const rec = new SpeechRec();
        rec.lang = "en-IN";
        rec.interimResults = true;
        rec.maxAlternatives = 1;
        let latestTranscript = "";
        let finalSent = false;
        rec.onstart = () => {
          setListening(true);
          setInterimText("");
          setStatusNote("Listening… speak a movie title, partial name, or mood.");
        };
        rec.onresult = (ev) => {
          let transcript = "";
          let isFinal = false;
          for (let i = 0; i < ev.results.length; i++) {
            const res = ev.results[i];
            const chunk = res?.[0]?.transcript || "";
            transcript += chunk;
            if (res?.isFinal) isFinal = true;
          }
          latestTranscript = transcript.trim().slice(0, 300);
          setInterimText(latestTranscript);
          if (isFinal && latestTranscript && !finalSent) {
            finalSent = true;
            setListening(false);
            try {
              rec.stop();
            } catch {
              // ignore
            }
            void sendMessage(latestTranscript);
          }
        };
        rec.onerror = (ev) => {
          setListening(false);
          recRef.current = null;
          if (ev?.error === "not-allowed" || ev?.error === "service-not-allowed") {
            setStatusNote("Microphone permission was blocked. Enable it in browser settings or type below.");
          } else {
            setStatusNote("Could not hear speech clearly. Tap the mic to retry.");
          }
        };
        rec.onend = () => {
          setListening(false);
          recRef.current = null;
          if (latestTranscript && !finalSent && !loading) {
            setInput(latestTranscript);
          }
        };
        recRef.current = rec;
        rec.start();
      } catch {
        setListening(false);
        setStatusNote("Unable to start microphone. Please type your request.");
      }
    };

    const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim();
    const canRecord =
      Boolean(apiBase) &&
      typeof window !== "undefined" &&
      typeof MediaRecorder !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia);

    if (!canRecord) {
      startBrowserSpeech();
      return;
    }

    void (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = stream;
        const preferred = ["audio/webm", "audio/mp4", "audio/ogg"].find((m) =>
          MediaRecorder.isTypeSupported(m)
        );
        const recorder = preferred ? new MediaRecorder(stream, { mimeType: preferred }) : new MediaRecorder(stream);
        const chunks: Blob[] = [];
        mediaRecRef.current = recorder;
        recordStartRef.current = Date.now();

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onstop = () => {
          const durationMs = Math.max(1, Math.min(15000, Date.now() - recordStartRef.current));
          const mimeType = (recorder.mimeType || preferred || "audio/webm").split(";")[0].trim().toLowerCase();
          const blob = new Blob(chunks, { type: mimeType });
          mediaRecRef.current = null;
          if (mediaStreamRef.current) {
            mediaStreamRef.current.getTracks().forEach((t) => t.stop());
            mediaStreamRef.current = null;
          }
          if (blob.size === 0 || blob.size > 3 * 1024 * 1024) {
            setStatusNote("Recording was empty or too long. Please try again.");
            return;
          }
          setStatusNote("Transcribing audio…");
          const reader = new FileReader();
          reader.onloadend = async () => {
            try {
              const dataUrl = typeof reader.result === "string" ? reader.result : "";
              const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : "";
              if (!base64) throw new Error("Empty audio");
              const res = await transcribeConversationalAudio({
                mime_type: mimeType,
                audio_base64: base64,
                language: activeLang === "all" ? "auto" : activeLang,
                duration_ms: durationMs,
              });
              setStatusNote(null);
              if (res.transcript) {
                void sendMessage(res.transcript);
              }
            } catch {
              setStatusNote("Server transcription unavailable. Trying browser mic…");
              startBrowserSpeech();
            }
          };
          reader.readAsDataURL(blob);
        };

        setListening(true);
        setInterimText("");
        setStatusNote("Recording… tap mic again when done (max 15s).");
        recorder.start();
        recordTimerRef.current = setTimeout(() => {
          stopMediaRecording();
          setListening(false);
        }, 15000);
      } catch {
        setListening(false);
        startBrowserSpeech();
      }
    })();
  }, [listening, sendMessage, loading, activeLang, stopMediaRecording]);

  const handleOpenItem = (item: SmartSearchApiItem) => {
    const match = catalog.find((m) => m.id === item.tmdb_id);
    if (match) {
      onOpenMovie(match);
      onClose();
      return;
    }
    const plat = item.platforms[0] || "Netflix";
    const url = buildFallbackOttUrl(plat, item.title, item.year ? String(item.year) : undefined);
    launchOttDeepLink(plat, undefined, undefined, url);
  };

  if (!open) return null;

  return (
    <div
      id="ht-assistant-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ht-assistant-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#0e0d0b]/88 p-0 sm:items-center sm:p-4"
    >
      <div className="flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-[#f0ebe1]/15 bg-[#1b1916] text-[#f0ebe1] sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-[#f0ebe1]/10 px-5 py-3.5">
          <div>
            <h2 id="ht-assistant-title" className="text-base font-bold">
              Gemini Voice Assistant
            </h2>
            <p className="text-[11px] text-[#b5ada0]">
              Full-DB fuzzy search + AI title matching + online fallback
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSpeakReplies((v) => !v)}
              aria-pressed={speakReplies}
              className={`min-h-[36px] rounded-lg border px-2.5 text-[11px] font-semibold ${
                speakReplies
                  ? "border-[#63b58b]/60 bg-[#63b58b]/15 text-[#63b58b]"
                  : "border-[#f0ebe1]/15 bg-[#141210] text-[#b5ada0]"
              }`}
            >
              {speakReplies ? "Voice On" : "Voice Off"}
            </button>
            <button
              type="button"
              id="ht-assistant-close"
              aria-label="Close voice assistant"
              onClick={onClose}
              className="flex h-10 w-10 items-center justify-center rounded-full border border-[#f0ebe1]/20 bg-[#0e0d0b]/80 text-lg hover:border-[#e66c49]"
            >
              ×
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {messages.map((turn) => (
            <div
              key={turn.id}
              className={`flex flex-col ${turn.role === "user" ? "items-end" : "items-start"}`}
            >
              <div
                className={`max-w-[88%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                  turn.role === "user"
                    ? "bg-[#e66c49] font-medium text-[#0e0d0b]"
                    : turn.notFound
                      ? "border border-[#c9a461]/40 bg-[#141210] text-[#f2d08a]"
                      : "border border-[#f0ebe1]/10 bg-[#141210] text-[#f0ebe1]"
                }`}
              >
                {turn.content}
              </div>

              {turn.items && turn.items.length > 0 && (
                <div className="mt-2 grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                  {turn.items.slice(0, 4).map((it) => {
                    const localMatch = catalog.find((m) => m.id === it.tmdb_id);
                    const ottActions = localMatch ? resolveMovieOttActions(localMatch) : [];
                    const primaryPlat = ottActions[0]?.shortLabel || it.platforms[0];
                    return (
                      <button
                        key={`cat-${it.tmdb_id}`}
                        type="button"
                        onClick={() => handleOpenItem(it)}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[#f0ebe1]/12 bg-[#25221d] px-3 py-2 text-left hover:border-[#e66c49]"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-[#f0ebe1]">
                            {it.title} {it.year ? `(${it.year})` : ""}
                          </p>
                          <p className="truncate text-[10px] text-[#b5ada0]">
                            {it.match_reason || "In catalog"}
                            {primaryPlat ? ` · ${primaryPlat}` : ""}
                          </p>
                        </div>
                        <span className="shrink-0 text-[10px] font-bold text-[#63b58b]">Open</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {turn.externalItems && turn.externalItems.length > 0 && (
                <div className="mt-2 w-full">
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#c9a461]">
                    Found Online
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {turn.externalItems.slice(0, 4).map((it) => (
                      <button
                        key={`ext-${it.tmdb_id}`}
                        type="button"
                        onClick={() => handleOpenItem(it)}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[#c9a461]/30 bg-[#141210] px-3 py-2 text-left hover:border-[#c9a461]"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-[#f0ebe1]">
                            {it.title} {it.year ? `(${it.year})` : ""}
                          </p>
                          <p className="truncate text-[10px] text-[#b5ada0]">
                            {it.platforms.length > 0
                              ? `India OTT: ${it.platforms.join(", ")}`
                              : "Search on OTT"}
                          </p>
                        </div>
                        <span className="shrink-0 text-[10px] font-bold text-[#c9a461]">Watch</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ))}

          {loading && (
            <div className="text-xs text-[#b5ada0]">Searching catalog, Gemini AI &amp; online…</div>
          )}
          <div ref={endRef} />
        </div>

        {(statusNote || interimText) && (
          <div className="border-t border-[#f0ebe1]/10 bg-[#141210] px-5 py-2 text-xs text-[#c9a461]">
            {interimText ? `Heard: “${interimText}”` : statusNote}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const q = input.trim().slice(0, 300);
            if (q && !loading) {
              onApplySearch(q);
              void sendMessage(q);
            }
          }}
          className="flex items-center gap-2 border-t border-[#f0ebe1]/10 bg-[#141210] p-3 pb-[calc(12px+env(safe-area-inset-bottom))]"
        >
          <button
            type="button"
            id="ht-assistant-mic-btn"
            aria-label={listening ? "Stop listening" : "Start voice input"}
            onClick={toggleMic}
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border text-base font-bold transition-colors ${
              listening
                ? "border-[#e66c49] bg-[#e66c49] text-[#0e0d0b]"
                : "border-[#f0ebe1]/20 bg-[#1b1916] text-[#f0ebe1] hover:border-[#e66c49]"
            }`}
          >
            {listening ? "■" : "🎙"}
          </button>
          <input
            id="ht-assistant-input"
            type="text"
            maxLength={300}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask by title, typo, actor, or mood…"
            className="min-h-[44px] flex-1 rounded-xl border border-[#f0ebe1]/15 bg-[#1b1916] px-3.5 text-sm text-[#f0ebe1] placeholder:text-[#8f877b] focus:border-[#e66c49] focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="min-h-[44px] rounded-xl bg-[#e66c49] px-4 text-sm font-semibold text-[#0e0d0b] hover:bg-[#f07e5d] disabled:opacity-45"
          >
            Ask
          </button>
        </form>
      </div>
    </div>
  );
}
