"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { synthesizeSpeechViaApi } from "@/lib/nlpClient";
import {
  buildHumanSearchReply,
  buildUserStudySummary,
  humanizeStreamingReply,
} from "@/lib/nlg";
import {
  buildSuggestedFollowUps,
  formatActiveConstraintsSummary,
  type NlgMovieContext,
  type NlgUserSignals,
  type NluConstraints,
} from "@/lib/nlpTypes";

export interface ConciergeReplyCardProps {
  query: string;
  nluConstraints: NluConstraints | null;
  nluLoading: boolean;
  nlgReply: string;
  nlgStreaming: boolean;
  error: string | null;
  turnCount: number;
  topMatchTitle?: string;
  userSignals?: NlgUserSignals | null;
  matches?: NlgMovieContext[];
  nearbyMatches?: NlgMovieContext[];
  onFollowUp: (followUpQuery: string) => void;
  onResetConversation: () => void;
}

type TtsState = "idle" | "loading" | "playing" | "error";

export function ConciergeReplyCard({
  query,
  nluConstraints,
  nluLoading,
  nlgReply,
  nlgStreaming,
  error,
  turnCount,
  topMatchTitle,
  userSignals = null,
  matches = [],
  nearbyMatches = [],
  onFollowUp,
  onResetConversation,
}: ConciergeReplyCardProps) {
  const [ttsState, setTtsState] = useState<TtsState>("idle");
  const [ttsError, setTtsError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);

  const stopAudio = useCallback(() => {
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
    setTtsState("idle");
  }, []);

  // Stop active audio if the reply text changes or component unmounts
  useEffect(() => {
    stopAudio();
    setTtsError(null);
  }, [query, stopAudio]);

  useEffect(() => {
    return () => {
      stopAudio();
    };
  }, [stopAudio]);

  const handleToggleSpeak = async () => {
    if (ttsState === "playing" || ttsState === "loading") {
      stopAudio();
      return;
    }
    const cleanReply = nlgReply.trim();
    if (!cleanReply) return;

    setTtsError(null);
    setTtsState("loading");
    ttsAbortRef.current?.abort();
    const controller = new AbortController();
    ttsAbortRef.current = controller;

    try {
      const res = await synthesizeSpeechViaApi(
        cleanReply,
        { language: "en-US", voice: "Kore" },
        controller.signal
      );
      if (controller.signal.aborted) return;

      const audio = new Audio(`data:${res.mimeType};base64,${res.audioBase64}`);
      audioRef.current = audio;
      audio.onended = () => {
        audioRef.current = null;
        setTtsState("idle");
      };
      audio.onerror = () => {
        audioRef.current = null;
        setTtsState("error");
        setTtsError("Audio playback failed in this browser.");
      };
      setTtsState("playing");
      await audio.play();
    } catch (err) {
      if (controller.signal.aborted) {
        setTtsState("idle");
        return;
      }
      setTtsState("error");
      setTtsError(err instanceof Error ? err.message : "Could not synthesize voice reply.");
    }
  };

  const activeSummary = formatActiveConstraintsSummary(nluConstraints);
  const followUps = buildSuggestedFollowUps(nluConstraints, topMatchTitle);
  const displayReply = nlgReply.trim()
    ? nlgStreaming
      ? nlgReply
      : humanizeStreamingReply(nlgReply, {
          query,
          nlu: nluConstraints,
          matches,
          nearbyMatches,
          userSignals,
          turnCount,
        })
    : !nluLoading && !nlgStreaming && query.trim().length >= 2 && (matches.length > 0 || nearbyMatches.length > 0)
      ? buildHumanSearchReply({
          query,
          nlu: nluConstraints,
          matches,
          nearbyMatches,
          userSignals,
          turnCount,
        })
      : "";
  const tasteNote =
    userSignals && !error && displayReply.trim().length > 0
      ? buildUserStudySummary(userSignals, { maxMovies: 2 })
      : "";
  const hasVisibleContent =
    nluLoading || nlgStreaming || Boolean(displayReply) || Boolean(error) || activeSummary.length > 0;

  if (!hasVisibleContent) return null;

  return (
    <div
      id="ht-concierge-reply-card"
      aria-live="polite"
      className="mt-4 rounded-2xl border border-[#FFFFFF]/14 bg-[#181818] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#8C8C8C]">
            <span className="font-semibold text-[#FFFFFF]">Cinema Guide</span>
            {turnCount > 1 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums text-[#F5C518]">Turn {turnCount}</span>
              </>
            )}
            {activeSummary.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#B3B3B3]">{activeSummary.join(" · ")}</span>
              </>
            )}
          </div>

          <div className="mt-2.5 max-w-[68ch] text-[15px] leading-relaxed text-[#FFFFFF]">
            {error ? (
              <p className="text-sm text-[#F40612]">{error}</p>
            ) : displayReply ? (
              <p>{displayReply}</p>
            ) : nluLoading ? (
              <p className="text-sm text-[#B3B3B3]">Thinking through what fits your mood…</p>
            ) : nlgStreaming ? (
              <p className="text-sm text-[#B3B3B3]">Putting together a shortlist for you…</p>
            ) : null}
          </div>
          {tasteNote && (
            <p className="mt-2 max-w-[68ch] text-xs leading-relaxed text-[#8C8C8C]">
              {tasteNote}
            </p>
          )}

          {ttsError && <p className="mt-2 text-xs text-[#F40612]">{ttsError}</p>}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {nlgReply.trim().length > 0 && !nlgStreaming && (
            <button
              type="button"
              id="ht-speak-reply-btn"
              onClick={() => void handleToggleSpeak()}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl border px-3.5 text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
                ttsState === "playing"
                  ? "border-[#F5C518]/60 bg-[#232323] text-[#F5C518]"
                  : "border-[#FFFFFF]/18 bg-[#0D0D0D] text-[#FFFFFF] hover:border-white/40"
              }`}
            >
              {ttsState === "playing" ? (
                <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4 shrink-0" aria-hidden="true">
                  <rect x="5" y="5" width="10" height="10" rx="1.5" />
                </svg>
              ) : (
                <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 shrink-0" aria-hidden="true">
                  <path
                    d="M4 8.2h2.8L11 4.8v10.4l-4.2-3.4H4V8.2Z"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M14 7.5a3.6 3.6 0 0 1 0 5M16.2 5.4a6.4 6.4 0 0 1 0 9.2"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
              )}
              <span>
                {ttsState === "loading"
                  ? "Preparing audio…"
                  : ttsState === "playing"
                    ? "Stop audio"
                    : "Speak Reply"}
              </span>
            </button>
          )}

          {turnCount > 1 && (
            <button
              type="button"
              onClick={onResetConversation}
              className="min-h-[44px] rounded-xl border border-[#FFFFFF]/14 bg-[#0D0D0D] px-3.5 text-xs font-medium text-[#B3B3B3] whitespace-nowrap hover:border-[#FFFFFF]/35 hover:text-[#FFFFFF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
            >
              New search
            </button>
          )}
        </div>
      </div>

      {followUps.length > 0 && !nluLoading && (
        <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-[#FFFFFF]/10 pt-3">
          <span className="text-xs text-[#8C8C8C]">Refine:</span>
          {followUps.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => onFollowUp(prompt)}
              className="min-h-[40px] rounded-xl border border-[#FFFFFF]/14 bg-[#0D0D0D] px-3 text-xs font-medium text-[#FFFFFF] whitespace-nowrap transition-colors hover:border-white/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
            >
              {prompt}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
