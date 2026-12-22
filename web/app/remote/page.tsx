"use client";

import React, { useEffect, useRef, useState } from "react";
import { getVoiceConfig, withBasePath } from "@/lib/apiClient";
import { exchangePairingCode } from "@/lib/authClient";
import { buildVoiceCommandPayload } from "@/lib/voicePayload";

const QUICK_CHIPS = [
  { label: "Thriller", query: "thriller" },
  { label: "Comedy", query: "comedy" },
  { label: "New Telugu", query: "telugu 2026" },
  { label: "Hidden Gems", query: "hidden gem" },
];

const SPEECH_LANGS = [
  { code: "en-IN", label: "English (IN)" },
  { code: "te-IN", label: "Telugu" },
  { code: "hi-IN", label: "Hindi" },
];

interface SpeechRecInstance {
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  start: () => void;
  stop: () => void;
}

export default function RemotePage() {
  const [code, setCode] = useState("");
  const [text, setText] = useState("");
  const [speechLang, setSpeechLang] = useState("en-IN");
  const [status, setStatus] = useState("Enter the pairing code shown on your TV.");
  const [listening, setListening] = useState(false);
  const recRef = useRef<SpeechRecInstance | null>(null);
  const exchangedCodeRef = useRef<string>("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const qCode = (params.get("code") || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    if (/^[A-Z0-9]{4,6}$/.test(qCode)) {
      setCode(qCode);
      setStatus(`Paired with TV #${qCode}. Tap Speak or choose a quick mood.`);
    }
    return () => {
      try {
        recRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  useEffect(() => {
    const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim();
    if (!apiBase || code.length !== 6 || exchangedCodeRef.current === code) return;
    exchangedCodeRef.current = code;
    let cancelled = false;
    void exchangePairingCode(code)
      .then(() => {
        if (!cancelled) {
          setStatus(`Securely paired with TV #${code}. Tap Speak or choose a quick mood.`);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStatus(`Paired locally with TV #${code} (backend offline or code expired).`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [code]);

  const voiceCfg = getVoiceConfig();

  const sendQuery = async (query: string) => {
    const payload = buildVoiceCommandPayload(query, "remote");
    if (!payload) return;
    if (!/^[A-Z0-9]{4,6}$/i.test(code)) {
      setStatus("Enter a valid TV pairing code (4–6 chars) first.");
      return;
    }

    if (voiceCfg.supabaseUrl && voiceCfg.supabaseKey) {
      try {
        const res = await fetch(`${voiceCfg.supabaseUrl}/realtime/v1/api/broadcast`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: voiceCfg.supabaseKey,
            Authorization: `Bearer ${voiceCfg.supabaseKey}`,
          },
          body: JSON.stringify({
            messages: [
              {
                topic: `ht-voice-${code}`,
                event: "voice_query",
                payload,
              },
            ],
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setStatus(`Relay accepted "${payload.query}" for TV #${code}. TV delivery is not confirmed.`);
        setText("");
        return;
      } catch (err) {
        setStatus(`Relay error: ${err instanceof Error ? err.message : "unknown"}`);
        return;
      }
    }

    setStatus(
      `Captured "${payload.query}" for TV #${code} (connect Supabase Realtime to relay across devices).`
    );
    setText("");
  };

  const handleMic = () => {
    if (listening && recRef.current) {
      try {
        recRef.current.stop();
      } catch {
        // ignore
      }
      setListening(false);
      return;
    }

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
      setStatus("Voice recognition unavailable in this browser. Type your search below.");
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = speechLang;
      rec.onstart = () => {
        setListening(true);
        setStatus("Listening on your phone mic… speak a movie title or mood.");
      };
      rec.onend = () => {
        setListening(false);
        recRef.current = null;
      };
      rec.onerror = () => {
        setListening(false);
        recRef.current = null;
        setStatus("Could not capture audio. Tap Speak again or type below.");
      };
      rec.onresult = (ev) => {
        const transcript = (ev.results?.[0]?.[0]?.transcript || "").trim();
        if (transcript) {
          setText(transcript);
          void sendQuery(transcript);
        }
      };
      recRef.current = rec;
      rec.start();
    } catch {
      setListening(false);
      setStatus("Microphone unavailable.");
    }
  };

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#0e0d0b] px-5 pt-[calc(24px+env(safe-area-inset-top))] pb-[calc(28px+env(safe-area-inset-bottom))] text-[#f0ebe1]">
      <div className="flex w-full max-w-sm flex-col items-center gap-5 text-center">
        <div className="flex items-center gap-2.5">
          <img
            src={withBasePath("/logo.svg")}
            alt="Home Theatre AI"
            className="h-9 w-9 rounded-lg border border-[#f0ebe1]/15 bg-[#1b1916] p-1"
          />
          <div className="text-left">
            <h1 className="text-lg font-bold tracking-tight">Phone Mic Remote</h1>
            <p className="text-xs text-[#8f877b]">Voice &amp; quick search for your TV</p>
          </div>
        </div>

        <input
          id="remote-code"
          type="text"
          inputMode="text"
          autoCapitalize="characters"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
          placeholder="TV pairing code (4–6 chars)"
          aria-label="TV pairing code"
          className="min-h-[52px] w-full rounded-xl border border-[#f0ebe1]/20 bg-[#141210] text-center text-2xl font-bold tracking-[0.35em] text-[#c9a461] placeholder:text-sm placeholder:tracking-normal placeholder:text-[#8f877b]"
        />

        {/* Language selector for Indian voice recognition */}
        <div className="grid w-full grid-cols-3 gap-1.5">
          {SPEECH_LANGS.map((l) => (
            <button
              key={l.code}
              type="button"
              onClick={() => setSpeechLang(l.code)}
              className={`min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                speechLang === l.code
                  ? "bg-[#25221d] text-[#f0ebe1] ring-1 ring-[#e66c49]"
                  : "border border-[#f0ebe1]/12 bg-[#141210] text-[#b5ada0]"
              }`}
            >
              {l.label}
            </button>
          ))}
        </div>

        {/* 96x96px primary Speak CTA per BUTTON_PLACEMENT_MANUAL */}
        <button
          id="remote-mic-btn"
          type="button"
          onClick={handleMic}
          className={`flex h-24 w-24 flex-col items-center justify-center gap-1 rounded-full text-sm font-bold transition-colors ${
            listening
              ? "bg-[#f07e5d] text-[#0e0d0b] ring-4 ring-[#f2d08a]"
              : "bg-[#e66c49] text-[#0e0d0b] hover:bg-[#f07e5d]"
          }`}
        >
          <svg viewBox="0 0 20 20" fill="none" className="h-6 w-6" aria-hidden="true">
            <rect x="7.5" y="3" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.9" />
            <path
              d="M4.8 9.8a5.2 5.2 0 0 0 10.4 0M10 15v2.5"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
            />
          </svg>
          <span>{listening ? "Stop" : "Speak"}</span>
        </button>

        {/* 4 one-tap quick-search mood chips */}
        <div className="grid w-full grid-cols-2 gap-2">
          {QUICK_CHIPS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              data-remote-chip={chip.query}
              onClick={() => void sendQuery(chip.query)}
              className="min-h-[44px] rounded-xl border border-[#f0ebe1]/15 bg-[#1b1916] px-3 text-xs font-semibold text-[#f0ebe1] hover:border-[#e66c49]"
            >
              {chip.label}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendQuery(text);
          }}
          className="flex w-full gap-2"
        >
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Or type a movie or mood..."
            aria-label="Movie query"
            className="min-h-[48px] flex-1 rounded-xl border border-[#f0ebe1]/20 bg-[#141210] px-3 text-sm text-[#f0ebe1] placeholder:text-[#8f877b]"
          />
          <button
            type="submit"
            className="min-h-[48px] rounded-xl bg-[#c9a461] px-4 text-sm font-semibold text-[#0e0d0b]"
          >
            Send
          </button>
        </form>

        <p id="remote-status" className="min-h-[32px] text-xs text-[#b5ada0]">
          {status}
        </p>

        <a
          href={withBasePath("/")}
          className="inline-flex min-h-[44px] items-center text-xs font-medium text-[#8f877b] hover:text-[#f0ebe1]"
        >
          ← Back to Hub
        </a>
      </div>
    </main>
  );
}
