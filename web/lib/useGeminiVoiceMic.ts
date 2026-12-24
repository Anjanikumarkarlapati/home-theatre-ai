"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { transcribeAudioViaApi } from "./nlpClient";

export type VoiceMicStatus = "idle" | "recording" | "transcribing" | "error";

export interface UseGeminiVoiceMicOptions {
  languageHint?: string;
  maxDurationMs?: number;
  silenceStopMs?: number;
  autoStopOnSilence?: boolean;
  onTranscript: (transcript: string, latencyMs: number) => void;
  onError?: (message: string) => void;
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
  onTranscript,
  onError,
}: UseGeminiVoiceMicOptions) {
  const [status, setStatus] = useState<VoiceMicStatus>("idle");
  const [audioLevel, setAudioLevel] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const cancelledRef = useRef(false);

  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const langHintRef = useRef(languageHint);
  langHintRef.current = languageHint;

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
          track.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const stopRecording = useCallback(() => {
    const rec = recorderRef.current;
    if (rec && rec.state === "recording") {
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
  }, []);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    stopRecording();
    cleanupCaptureResources();
    recorderRef.current = null;
    setStatus("idle");
    setErrorMessage(null);
  }, [cleanupCaptureResources, stopRecording]);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      abortRef.current?.abort();
      cleanupCaptureResources();
    };
  }, [cleanupCaptureResources]);

  const startRecording = useCallback(async () => {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      const msg = "Microphone recording is unavailable in this browser. Type your search instead.";
      setErrorMessage(msg);
      setStatus("error");
      onErrorRef.current?.(msg);
      return;
    }

    cancelledRef.current = false;
    setErrorMessage(null);
    chunksRef.current = [];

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
          if (recorderRef.current && recorderRef.current.state === "recording") {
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
          setStatus("idle");
          return;
        }

        const blobType = mimeType || chunksRef.current[0]?.type || "audio/webm";
        const audioBlob = new Blob(chunksRef.current, { type: blobType });
        chunksRef.current = [];

        if (audioBlob.size < 400) {
          const msg = "No speech was captured. Tap the mic and speak clearly.";
          setErrorMessage(msg);
          setStatus("error");
          onErrorRef.current?.(msg);
          return;
        }

        setStatus("transcribing");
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
          const clean = res.transcript.trim();
          if (!clean) {
            const msg = "Could not detect speech in that clip. Tap the mic to try again.";
            setErrorMessage(msg);
            setStatus("error");
            onErrorRef.current?.(msg);
            return;
          }
          setStatus("idle");
          setErrorMessage(null);
          onTranscriptRef.current(clean, res.latencyMs);
        } catch (err) {
          if (controller.signal.aborted || cancelledRef.current) {
            setStatus("idle");
            return;
          }
          const msg = err instanceof Error ? err.message : "Voice transcription failed.";
          setErrorMessage(msg);
          setStatus("error");
          onErrorRef.current?.(msg);
        }
      };

      // Live audio-level meter + hardened silence detection (VAD) with AudioContext.resume()
      // and zero-gain sink so Chromium/WebKit never freeze the AnalyserNode at zero.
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
          const WARMUP_MS = 900;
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

      recorder.start(250);
      setStatus("recording");
      maxTimerRef.current = setTimeout(() => {
        stopRecording();
      }, maxDurationMs);
    } catch (err) {
      cleanupCaptureResources();
      const name = err instanceof Error ? err.name : "";
      const msg =
        name === "NotAllowedError" || name === "PermissionDeniedError"
          ? "Microphone permission was blocked. Allow microphone access in your browser settings."
          : "Could not start microphone capture. Try typing your search instead.";
      setErrorMessage(msg);
      setStatus("error");
      onErrorRef.current?.(msg);
    }
  }, [autoStopOnSilence, cleanupCaptureResources, maxDurationMs, silenceStopMs, stopRecording]);

  const toggle = useCallback(() => {
    if (status === "recording") {
      stopRecording();
    } else if (status === "transcribing") {
      cancel();
    } else {
      void startRecording();
    }
  }, [cancel, startRecording, status, stopRecording]);

  return {
    status,
    isRecording: status === "recording",
    isTranscribing: status === "transcribing",
    audioLevel,
    errorMessage,
    toggle,
    stopRecording,
    cancel,
  };
}
