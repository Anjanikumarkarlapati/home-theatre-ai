"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isFallbackEligibleVoiceError, transcribeAudioViaApi } from "./nlpClient";

export type VoiceMicStatus = "idle" | "recording" | "transcribing" | "error";
export type VoiceMicEngine = "gemini" | "browser" | null;

export interface UseGeminiVoiceMicOptions {
  languageHint?: string;
  maxDurationMs?: number;
  silenceStopMs?: number;
  autoStopOnSilence?: boolean;
  fallbackToBrowserSpeech?: boolean;
  onTranscript: (transcript: string, latencyMs: number) => void;
  onInterimTranscript?: (transcript: string) => void;
  onFallback?: (notice: string) => void;
  onError?: (message: string) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  0?: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onresult: ((ev: { results: ArrayLike<SpeechRecognitionResultLike> }) => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getBrowserSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function resolveSpeechLang(hint: string): string {
  const norm = hint.trim().toLowerCase();
  if (norm.startsWith("te")) return "te-IN";
  if (norm.startsWith("hi")) return "hi-IN";
  if (norm.startsWith("ta")) return "ta-IN";
  if (norm.startsWith("ml")) return "ml-IN";
  return "en-IN";
}

function pickSupportedRecorderMime(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "";
}

export function useGeminiVoiceMic({
  languageHint = "auto",
  maxDurationMs = 15_000,
  silenceStopMs = 2_200,
  autoStopOnSilence = false,
  fallbackToBrowserSpeech = true,
  onTranscript,
  onInterimTranscript,
  onFallback,
  onError,
}: UseGeminiVoiceMicOptions) {
  const [status, setStatus] = useState<VoiceMicStatus>("idle");
  const [engine, setEngine] = useState<VoiceMicEngine>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const statusRef = useRef<VoiceMicStatus>("idle");
  const engineRef = useRef<VoiceMicEngine>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const speechRecRef = useRef<SpeechRecognitionInstance | null>(null);
  const speechFinalizedRef = useRef(false);
  const speechLatestRef = useRef("");
  const speechStartedAtRef = useRef(0);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const cancelledRef = useRef(false);
  const recordingStartedAtRef = useRef(0);

  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;
  const onInterimRef = useRef(onInterimTranscript);
  onInterimRef.current = onInterimTranscript;
  const onFallbackRef = useRef(onFallback);
  onFallbackRef.current = onFallback;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const langHintRef = useRef(languageHint);
  langHintRef.current = languageHint;
  const fallbackEnabledRef = useRef(fallbackToBrowserSpeech);
  fallbackEnabledRef.current = fallbackToBrowserSpeech;

  const updateStatus = useCallback((next: VoiceMicStatus, nextEngine?: VoiceMicEngine) => {
    statusRef.current = next;
    setStatus(next);
    if (nextEngine !== undefined) {
      engineRef.current = nextEngine;
      setEngine(nextEngine);
    } else if (next === "idle" || next === "error") {
      engineRef.current = null;
      setEngine(null);
    }
  }, []);

  const cleanupCaptureResources = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (maxTimerRef.current) {
      clearTimeout(maxTimerRef.current);
      maxTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      try {
        void audioCtxRef.current.close();
      } catch {
        // ignore
      }
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.onended = null;
          track.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const cleanupSpeechRecognition = useCallback((mode: "stop" | "abort" = "abort") => {
    const rec = speechRecRef.current;
    speechRecRef.current = null;
    if (!rec) return;
    rec.onstart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      if (mode === "abort" && typeof rec.abort === "function") {
        rec.abort();
      } else {
        rec.stop();
      }
    } catch {
      // ignore
    }
  }, []);

  const startBrowserSpeechFallback = useCallback(
    (notice: string): boolean => {
      if (!fallbackEnabledRef.current || cancelledRef.current) return false;
      const SpeechCtor = getBrowserSpeechRecognitionCtor();
      if (!SpeechCtor) return false;

      cleanupCaptureResources();
      cleanupSpeechRecognition("abort");

      try {
        const rec = new SpeechCtor();
        rec.lang = resolveSpeechLang(langHintRef.current);
        rec.interimResults = true;
        rec.continuous = false;
        rec.maxAlternatives = 1;

        speechFinalizedRef.current = false;
        speechLatestRef.current = "";
        speechStartedAtRef.current = Date.now();
        speechRecRef.current = rec;

        setErrorMessage(null);
        setInterimTranscript("");
        setFallbackNotice(notice);
        updateStatus("recording", "browser");
        onFallbackRef.current?.(notice);

        maxTimerRef.current = setTimeout(() => {
          const active = speechRecRef.current;
          if (active) {
            try {
              active.stop();
            } catch {
              // ignore
            }
          }
        }, maxDurationMs);

        rec.onstart = () => {
          if (cancelledRef.current) return;
          updateStatus("recording", "browser");
        };

        rec.onresult = (ev) => {
          if (cancelledRef.current) return;
          let combined = "";
          let sawFinal = false;
          for (let i = 0; i < ev.results.length; i++) {
            const res = ev.results[i];
            combined += res?.[0]?.transcript || "";
            if (res?.isFinal) sawFinal = true;
          }
          const clean = combined.trim();
          speechLatestRef.current = clean;
          setInterimTranscript(clean);
          if (clean) {
            onInterimRef.current?.(clean);
          }
          if (sawFinal && clean && !speechFinalizedRef.current) {
            speechFinalizedRef.current = true;
            const latencyMs = Math.max(0, Date.now() - speechStartedAtRef.current);
            if (maxTimerRef.current) {
              clearTimeout(maxTimerRef.current);
              maxTimerRef.current = null;
            }
            cleanupSpeechRecognition("stop");
            setFallbackNotice(null);
            updateStatus("idle", null);
            onTranscriptRef.current(clean, latencyMs);
          }
        };

        rec.onerror = (ev) => {
          if (maxTimerRef.current) {
            clearTimeout(maxTimerRef.current);
            maxTimerRef.current = null;
          }
          const errCode = ev?.error || "";
          cleanupSpeechRecognition("abort");
          if (cancelledRef.current) {
            updateStatus("idle", null);
            return;
          }
          if (speechLatestRef.current && !speechFinalizedRef.current) {
            speechFinalizedRef.current = true;
            const latencyMs = Math.max(0, Date.now() - speechStartedAtRef.current);
            setFallbackNotice(null);
            updateStatus("idle", null);
            onTranscriptRef.current(speechLatestRef.current, latencyMs);
            return;
          }
          const msg =
            errCode === "not-allowed" || errCode === "service-not-allowed"
              ? "Microphone permission was blocked. Allow microphone access in your browser settings."
              : "Could not hear speech clearly. Tap the mic and try again.";
          setFallbackNotice(null);
          setErrorMessage(msg);
          updateStatus("error", null);
          onErrorRef.current?.(msg);
        };

        rec.onend = () => {
          if (maxTimerRef.current) {
            clearTimeout(maxTimerRef.current);
            maxTimerRef.current = null;
          }
          speechRecRef.current = null;
          if (cancelledRef.current) {
            updateStatus("idle", null);
            return;
          }
          if (speechLatestRef.current && !speechFinalizedRef.current) {
            speechFinalizedRef.current = true;
            const latencyMs = Math.max(0, Date.now() - speechStartedAtRef.current);
            setFallbackNotice(null);
            updateStatus("idle", null);
            onTranscriptRef.current(speechLatestRef.current, latencyMs);
            return;
          }
          if (statusRef.current === "recording") {
            setFallbackNotice(null);
            updateStatus("idle", null);
          }
        };

        rec.start();
        return true;
      } catch {
        cleanupSpeechRecognition("abort");
        if (maxTimerRef.current) {
          clearTimeout(maxTimerRef.current);
          maxTimerRef.current = null;
        }
        return false;
      }
    },
    [cleanupCaptureResources, cleanupSpeechRecognition, maxDurationMs, updateStatus]
  );

  const stopRecording = useCallback(() => {
    const rec = recorderRef.current;
    if (rec && rec.state === "recording") {
      try {
        rec.stop();
      } catch {
        // ignore
      }
      return;
    }
    const speechRec = speechRecRef.current;
    if (speechRec) {
      try {
        speechRec.stop();
      } catch {
        cleanupSpeechRecognition("abort");
        updateStatus("idle", null);
      }
    }
  }, [cleanupSpeechRecognition, updateStatus]);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    const rec = recorderRef.current;
    if (rec && rec.state === "recording") {
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;
    cleanupSpeechRecognition("abort");
    cleanupCaptureResources();
    setInterimTranscript("");
    setFallbackNotice(null);
    setErrorMessage(null);
    updateStatus("idle", null);
  }, [cleanupCaptureResources, cleanupSpeechRecognition, updateStatus]);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      abortRef.current?.abort();
      cleanupSpeechRecognition("abort");
      cleanupCaptureResources();
    };
  }, [cleanupCaptureResources, cleanupSpeechRecognition]);

  const startRecording = useCallback(async () => {
    if (statusRef.current === "recording" || statusRef.current === "transcribing") {
      return;
    }

    cancelledRef.current = false;
    setErrorMessage(null);
    setFallbackNotice(null);
    setInterimTranscript("");
    chunksRef.current = [];

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      if (startBrowserSpeechFallback("Using browser voice recognition — speak now.")) {
        return;
      }
      const msg = "Microphone recording is unavailable in this browser. Type your search instead.";
      setErrorMessage(msg);
      updateStatus("error", null);
      onErrorRef.current?.(msg);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (cancelledRef.current) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }

      streamRef.current = stream;
      const mimeType = pickSupportedRecorderMime();
      let recorder: MediaRecorder;
      try {
        recorder = mimeType
          ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32_000 })
          : new MediaRecorder(stream);
      } catch {
        try {
          recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
        } catch {
          recorder = new MediaRecorder(stream);
        }
      }

      recorderRef.current = recorder;

      // Guard against OS/driver unexpectedly ending the mic track mid-session
      const primaryTrack = stream.getAudioTracks()[0];
      if (primaryTrack) {
        primaryTrack.onended = () => {
          if (
            recorderRef.current &&
            recorderRef.current.state === "recording" &&
            !cancelledRef.current
          ) {
            stopRecording();
          }
        };
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        cleanupCaptureResources();
        recorderRef.current = null;

        if (cancelledRef.current) {
          updateStatus("idle", null);
          return;
        }

        const blobType = mimeType || chunksRef.current[0]?.type || "audio/webm";
        const audioBlob = new Blob(chunksRef.current, { type: blobType });
        chunksRef.current = [];

        if (audioBlob.size < 250) {
          const msg = "No speech was captured. Tap the mic and speak clearly.";
          setErrorMessage(msg);
          updateStatus("error", null);
          onErrorRef.current?.(msg);
          return;
        }

        updateStatus("transcribing", "gemini");
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        try {
          const res = await transcribeAudioViaApi(
            audioBlob,
            langHintRef.current,
            controller.signal
          );
          if (cancelledRef.current) return;
          const clean = (res.transcript || "").trim();
          if (!clean) {
            if (
              startBrowserSpeechFallback(
                "No speech detected by cloud transcription — listening with browser mic…"
              )
            ) {
              return;
            }
            const msg = "Could not detect speech in that clip. Tap the mic to try again.";
            setErrorMessage(msg);
            updateStatus("error", null);
            onErrorRef.current?.(msg);
            return;
          }
          setErrorMessage(null);
          setFallbackNotice(null);
          updateStatus("idle", null);
          onTranscriptRef.current(clean, res.latencyMs);
        } catch (err) {
          if (controller.signal.aborted || cancelledRef.current) {
            updateStatus("idle", null);
            return;
          }
          if (isFallbackEligibleVoiceError(err)) {
            if (
              startBrowserSpeechFallback(
                "Cloud voice unavailable — switched to browser mic. Speak now…"
              )
            ) {
              return;
            }
          }
          const msg = err instanceof Error ? err.message : "Voice transcription failed.";
          setErrorMessage(msg);
          updateStatus("error", null);
          onErrorRef.current?.(msg);
        }
      };

      // Live audio-level meter + optional silence detection (strictly disabled when autoStopOnSilence=false)
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          if (ctx.state === "suspended") {
            await ctx.resume().catch(() => undefined);
          }
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          src.connect(analyser);

          // Keep the Web Audio graph pulled without playing mic audio back to speakers.
          const silentSink = ctx.createGain();
          silentSink.gain.value = 0;
          analyser.connect(silentSink);
          silentSink.connect(ctx.destination);

          const data = new Uint8Array(analyser.fftSize);
          let hasSpoken = false;
          let consecutiveSpeechFrames = 0;
          let silenceStart = 0;
          const startedAt = performance.now();
          const WARMUP_MS = 1_100;
          const SPEECH_ONSET_RMS = 0.04;
          const SPEECH_CONTINUE_RMS = 0.02;

          const sampleLoop = () => {
            if (!recorderRef.current || recorderRef.current.state !== "recording") return;
            analyser.getByteTimeDomainData(data);
            let sumSq = 0;
            for (let i = 0; i < data.length; i++) {
              const v = (data[i] - 128) / 128;
              sumSq += v * v;
            }
            const rms = Math.sqrt(sumSq / data.length);
            const normalizedLevel = Math.min(1, rms * 6.5);
            setAudioLevel(normalizedLevel);

            if (autoStopOnSilence) {
              const now = performance.now();
              if (now - startedAt > WARMUP_MS) {
                if (!hasSpoken) {
                  if (rms >= SPEECH_ONSET_RMS) {
                    consecutiveSpeechFrames += 1;
                    if (consecutiveSpeechFrames >= 3) {
                      hasSpoken = true;
                      silenceStart = 0;
                    }
                  } else {
                    consecutiveSpeechFrames = 0;
                  }
                } else if (rms >= SPEECH_CONTINUE_RMS) {
                  silenceStart = 0;
                } else if (!silenceStart) {
                  silenceStart = now;
                } else if (now - silenceStart >= silenceStopMs) {
                  stopRecording();
                  return;
                }
              }
            }
            rafRef.current = requestAnimationFrame(sampleLoop);
          };
          rafRef.current = requestAnimationFrame(sampleLoop);
        }
      } catch {
        // VAD is progressive enhancement; manual stop and maxDurationMs still work
      }

      recordingStartedAtRef.current = Date.now();
      recorder.start(250);
      updateStatus("recording", "gemini");
      maxTimerRef.current = setTimeout(() => {
        if (
          recorderRef.current &&
          recorderRef.current.state === "recording" &&
          Date.now() - recordingStartedAtRef.current >= 500
        ) {
          stopRecording();
        }
      }, maxDurationMs);
    } catch (err) {
      cleanupCaptureResources();
      const name = err instanceof Error ? err.name : "";
      const isPermissionDenied =
        name === "NotAllowedError" || name === "PermissionDeniedError";
      if (!isPermissionDenied && startBrowserSpeechFallback("Using browser voice recognition — speak now.")) {
        return;
      }
      const msg = isPermissionDenied
        ? "Microphone permission was blocked. Allow microphone access in your browser settings."
        : "Could not start microphone capture. Try typing your search instead.";
      setErrorMessage(msg);
      updateStatus("error", null);
      onErrorRef.current?.(msg);
    }
  }, [
    autoStopOnSilence,
    cleanupCaptureResources,
    maxDurationMs,
    silenceStopMs,
    startBrowserSpeechFallback,
    stopRecording,
    updateStatus,
  ]);

  const toggle = useCallback(() => {
    const current = statusRef.current;
    if (current === "recording") {
      stopRecording();
    } else if (current === "transcribing") {
      cancel();
    } else {
      void startRecording();
    }
  }, [cancel, startRecording, stopRecording]);

  return {
    status,
    engine,
    isRecording: status === "recording",
    isTranscribing: status === "transcribing",
    audioLevel,
    interimTranscript,
    fallbackNotice,
    errorMessage,
    toggle,
    stopRecording,
    cancel,
  };
}
