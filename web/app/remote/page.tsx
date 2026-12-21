"use client";

import React, { useEffect, useState } from "react";
import { getVoiceConfig, withBasePath } from "@/lib/apiClient";

export default function RemotePage() {
  const [code, setCode] = useState("");
  const [text, setText] = useState("");
  const [status, setStatus] = useState("Enter the 4-digit pairing code shown on your TV.");
  const [listening, setListening] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const qCode = params.get("code") || "";
    if (/^\d{4}$/.test(qCode)) {
      setCode(qCode);
      setStatus(`Ready to send voice queries to TV #${qCode}.`);
    }
  }, []);

  const voiceCfg = getVoiceConfig();

  const sendQuery = async (query: string) => {
    const clean = query.trim();
    if (!clean) return;
    if (!/^\d{4}$/.test(code)) {
      setStatus("Please enter a valid 4-digit TV pairing code first.");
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
                payload: { query: clean, ts: Date.now() },
              },
            ],
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setStatus(`Sent "${clean}" to TV #${code}.`);
        setText("");
        return;
      } catch (err) {
        setStatus(`Relay error: ${err instanceof Error ? err.message : "unknown"}`);
        return;
      }
    }

    // Local preview mode when Supabase Realtime isn't configured
    setStatus(`Preview mode: captured "${clean}" for TV #${code} (configure NEXT_PUBLIC_SUPABASE_URL to relay live).`);
    setText("");
  };

  const handleMic = () => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechRec) {
      setStatus("Voice recognition unavailable in this browser. Type your search below.");
      return;
    }
    try {
      const rec = new SpeechRec() as {
        lang: string;
        onstart: () => void;
        onend: () => void;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        start: () => void;
      };
      rec.lang = "en-IN";
      rec.onstart = () => setListening(true);
      rec.onend = () => setListening(false);
      rec.onerror = () => {
        setListening(false);
        setStatus("Could not capture audio. Try again or type below.");
      };
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript || "";
        if (transcript) {
          setText(transcript);
          void sendQuery(transcript);
        }
      };
      rec.start();
    } catch {
      setListening(false);
      setStatus("Microphone unavailable.");
    }
  };

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#0e0d0b] px-5 py-8 text-[#f0ebe1]">
      <div className="flex w-full max-w-sm flex-col items-center gap-5 text-center">
        <div className="flex items-center gap-2.5">
          <img
            src={withBasePath("/logo.svg")}
            alt="Home Theatre AI"
            className="h-9 w-9 rounded-lg border border-[#f0ebe1]/15 bg-[#1b1916] p-1"
          />
          <h1 className="text-xl font-bold tracking-tight">Phone Mic Remote</h1>
        </div>

        <input
          id="remote-code"
          type="text"
          inputMode="numeric"
          maxLength={4}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 4))}
          placeholder="4-digit TV code"
          aria-label="4-digit TV pairing code"
          className="min-h-[52px] w-full rounded-xl border border-[#f0ebe1]/20 bg-[#141210] text-center text-2xl font-bold tracking-[0.35em] text-[#c9a461] placeholder:text-sm placeholder:tracking-normal placeholder:text-[#8f877b]"
        />

        {/* >=88x88 Mic CTA per BUTTON_PLACEMENT_MANUAL */}
        <button
          id="remote-mic-btn"
          type="button"
          onClick={handleMic}
          className={`flex h-24 w-24 items-center justify-center rounded-full text-base font-bold transition-colors ${
            listening
              ? "bg-[#f07e5d] text-[#0e0d0b] ring-4 ring-[#f2d08a]"
              : "bg-[#e66c49] text-[#0e0d0b] hover:bg-[#f07e5d]"
          }`}
        >
          {listening ? "Listening" : "Speak"}
        </button>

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

        <p id="remote-status" className="text-xs text-[#b5ada0]">
          {status}
        </p>

        <a
          href={withBasePath("/")}
          className="min-h-[44px] inline-flex items-center text-xs font-medium text-[#8f877b] hover:text-[#f0ebe1]"
        >
          ← Back to Hub
        </a>
      </div>
    </main>
  );
}
