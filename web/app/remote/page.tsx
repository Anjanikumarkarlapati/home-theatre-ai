"use client";

import React, { useEffect, useRef, useState } from "react";
import { getVoiceConfig, withBasePath } from "@/lib/apiClient";
import { exchangePairingCode, isApiBaseConfigured } from "@/lib/authClient";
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
  const [approvedCode, setApprovedCode] = useState("");
  const [text, setText] = useState("");
  const [shareLinkInput, setShareLinkInput] = useState("");
  const [speechLang, setSpeechLang] = useState("en-IN");
  const [status, setStatus] = useState("Enter the pairing code shown on your TV.");
  const [deliveryState, setDeliveryState] = useState<"idle" | "sent" | "delivered">("idle");
  const [listening, setListening] = useState(false);
  const recRef = useRef<SpeechRecInstance | null>(null);
  const exchangedCodeRef = useRef<string>("");
  const pendingCommandIdRef = useRef<string>("");
  const channelRef = useRef<BroadcastChannel | null>(null);

  const isCodeValid = /^[A-Z0-9]{4,6}$/.test(code);
  const isApproved = isCodeValid && approvedCode === code;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const qCode = (params.get("code") || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    if (/^[A-Z0-9]{4,6}$/.test(qCode)) {
      setCode(qCode);
      setStatus(`TV #${qCode} detected. Tap "Approve Pairing" to enable remote commands.`);
    }

    if (typeof BroadcastChannel !== "undefined") {
      const ch = new BroadcastChannel("ht-remote-channel");
      channelRef.current = ch;
      ch.onmessage = (ev) => {
        const msg = ev.data as { type?: string; command_id?: string; code?: string } | null;
        if (
          msg &&
          msg.type === "tv_ack" &&
          msg.command_id &&
          msg.command_id === pendingCommandIdRef.current
        ) {
          setDeliveryState("delivered");
          setStatus(`Delivered ✓ — TV #${msg.code || qCode || "paired"} acknowledged your command.`);
        }
      };
    }

    return () => {
      try {
        recRef.current?.stop();
      } catch {
        // ignore
      }
      channelRef.current?.close();
      channelRef.current = null;
    };
  }, []);

  const handleApprovePairing = async () => {
    if (!isCodeValid) {
      setStatus("Enter a valid TV pairing code (4–6 chars) first.");
      return;
    }
    setApprovedCode(code);
    setDeliveryState("idle");
    if (isApiBaseConfigured() && code.length === 6 && exchangedCodeRef.current !== code) {
      exchangedCodeRef.current = code;
      try {
        await exchangePairingCode(code);
        setStatus(`Approved & securely paired with TV #${code}. Speak, search, or share a link.`);
        return;
      } catch {
        setStatus(`Approved local pairing with TV #${code} (backend offline or code expired).`);
        return;
      }
    }
    setStatus(`Approved pairing with TV #${code}. Speak, tap a mood, or send a social link.`);
  };

  const voiceCfg = getVoiceConfig();

  const makeCommandId = () => {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return `cmd_${globalThis.crypto.randomUUID()}`;
    }
    const bytes = new Uint8Array(8);
    if (typeof globalThis.crypto?.getRandomValues === "function") {
      globalThis.crypto.getRandomValues(bytes);
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      return `cmd_${Date.now().toString(36)}_${hex}`;
    }
    return `cmd_${Date.now().toString(36)}_fallback`;
  };

  const sendQuery = async (query: string) => {
    const payload = buildVoiceCommandPayload(query, "remote");
    if (!payload) return;
    if (!isApproved) {
      setStatus(`Tap "Approve Pairing" for TV #${code || "code"} before sending commands.`);
      return;
    }

    const commandId = makeCommandId();
    pendingCommandIdRef.current = commandId;
    setDeliveryState("sent");
    const enrichedPayload = { ...payload, command_id: commandId, code };

    // Post on local BroadcastChannel (for same-origin / local TV testing & instant tv_ack)
    channelRef.current?.postMessage(enrichedPayload);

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
                payload: enrichedPayload,
              },
            ],
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setStatus(`Sent "${payload.query}" to TV #${code} — awaiting TV acknowledgement…`);
        setText("");
        return;
      } catch (err) {
        setStatus(`Relay error: ${err instanceof Error ? err.message : "unknown"}`);
        return;
      }
    }

    setStatus(
      `Sent "${payload.query}" to TV #${code} — awaiting TV acknowledgement (open Hub on TV to confirm).`
    );
    setText("");
  };

  const sendShareLink = async (raw: string) => {
    const clean = raw.trim().slice(0, 1000);
    if (!clean) return;
    if (!isApproved) {
      setStatus(`Tap "Approve Pairing" for TV #${code || "code"} before sharing links.`);
      return;
    }
    const urlMatch = clean.match(/https?:\/\/[^\s"'<>]+/i);
    const shareUrl = urlMatch ? urlMatch[0] : clean;
    if (
      !/^https:\/\/(www\.|m\.|mobile\.|old\.|music\.|vm\.|vt\.)?(instagram\.com|instagr\.am|threads\.net|threads\.com|facebook\.com|fb\.watch|fb\.com|x\.com|twitter\.com|youtube\.com|youtube-nocookie\.com|youtu\.be|tiktok\.com|reddit\.com|redd\.it)\b/i.test(
        shareUrl
      )
    ) {
      setStatus(
        "Only HTTPS Instagram, Threads, Facebook, X/Twitter, YouTube, TikTok, or Reddit links can be sent to your TV."
      );
      return;
    }

    const commandId = makeCommandId();
    pendingCommandIdRef.current = commandId;
    setDeliveryState("sent");
    const payload = {
      type: "share_link" as const,
      query: clean,
      share_url: shareUrl,
      ts: Date.now(),
      source: "remote" as const,
      command_id: commandId,
      code,
    };

    channelRef.current?.postMessage(payload);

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
                event: "share_link",
                payload,
              },
            ],
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setStatus(`Sent shared link to TV #${code} — awaiting TV acknowledgement…`);
        setShareLinkInput("");
        return;
      } catch (err) {
        setStatus(`Share relay error: ${err instanceof Error ? err.message : "unknown"}`);
        return;
      }
    }

    setStatus(`Sent shared link to TV #${code} — awaiting TV acknowledgement…`);
    setShareLinkInput("");
  };

  const handleMic = () => {
    if (!isApproved) {
      setStatus(`Tap "Approve Pairing" for TV #${code || "code"} first.`);
      return;
    }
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
    <main className="ht-gate-canvas flex min-h-screen flex-col items-center justify-center px-5 pt-[calc(24px+env(safe-area-inset-top))] pb-[calc(28px+env(safe-area-inset-bottom))] text-[#FFFFFF]">
      <div className="flex w-full max-w-sm flex-col items-center gap-5 text-center">
        <div className="flex items-center gap-2.5">
          <img
            src={withBasePath("/logo.svg")}
            alt="Home Theatre AI"
            className="h-9 w-9 rounded-lg border border-[#FFFFFF]/15 bg-[#181818] p-1"
          />
          <div className="text-left">
            <h1 className="text-lg font-bold tracking-tight">Phone Mic Remote</h1>
            <p className="text-xs text-[#8C8C8C]">Voice, search &amp; social link relay for your TV</p>
          </div>
        </div>

        <input
          id="remote-code"
          type="text"
          inputMode="text"
          autoCapitalize="characters"
          maxLength={6}
          value={code}
          onChange={(e) => {
            const next = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
            setCode(next);
            if (next !== approvedCode) {
              setApprovedCode("");
              setDeliveryState("idle");
            }
          }}
          placeholder="TV pairing code (4–6 chars)"
          aria-label="TV pairing code"
          className="min-h-[52px] w-full rounded-xl border border-[#FFFFFF]/20 bg-[#0D0D0D] text-center text-2xl font-bold tracking-[0.35em] text-[#F5C518] placeholder:text-sm placeholder:tracking-normal placeholder:text-[#8C8C8C] focus:border-white/40 focus:outline-none"
        />

        {/* Explicit user approval gate before phone can dispatch commands */}
        <button
          id="remote-approve-btn"
          type="button"
          disabled={!isCodeValid || isApproved}
          onClick={() => void handleApprovePairing()}
          className={`min-h-[46px] w-full rounded-xl px-4 text-sm font-semibold transition-colors ${
            isApproved
              ? "border border-[#46D369]/40 bg-[#46D369]/15 text-[#46D369]"
              : isCodeValid
                ? "bg-[#E50914] text-white hover:bg-[#F40612]"
                : "border border-[#FFFFFF]/12 bg-[#181818] text-[#8C8C8C]"
          }`}
        >
          {isApproved ? `Paired & Approved · TV #${code}` : "Approve Pairing"}
        </button>

        {/* Language selector for Indian voice recognition */}
        <div className="grid w-full grid-cols-3 gap-1.5">
          {SPEECH_LANGS.map((l) => (
            <button
              key={l.code}
              type="button"
              onClick={() => setSpeechLang(l.code)}
              className={`min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                speechLang === l.code
                  ? "bg-[#232323] text-[#FFFFFF] ring-1 ring-white/40"
                  : "border border-[#FFFFFF]/12 bg-[#0D0D0D] text-[#B3B3B3]"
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
          disabled={!isApproved}
          onClick={handleMic}
          className={`flex h-24 w-24 flex-col items-center justify-center gap-1 rounded-full text-sm font-bold transition-colors disabled:opacity-45 ${
            listening
              ? "bg-[#F40612] text-white ring-4 ring-[#F5C518]"
              : "bg-[#E50914] text-white hover:bg-[#F40612]"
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
              disabled={!isApproved}
              data-remote-chip={chip.query}
              onClick={() => void sendQuery(chip.query)}
              className="min-h-[44px] rounded-xl border border-[#FFFFFF]/15 bg-[#181818] px-3 text-xs font-semibold text-[#FFFFFF] hover:border-white/40 disabled:opacity-45"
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
            className="min-h-[48px] flex-1 rounded-xl border border-[#FFFFFF]/20 bg-[#0D0D0D] px-3 text-sm text-[#FFFFFF] placeholder:text-[#8C8C8C] focus:border-white/40 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!isApproved}
            className="min-h-[48px] rounded-xl bg-[#E50914] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#F40612] disabled:opacity-45"
          >
            Send
          </button>
        </form>

        {/* Send Instagram / X / YouTube link to TV My List */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendShareLink(shareLinkInput);
          }}
          className="flex w-full gap-2"
        >
          <input
            id="remote-share-input"
            type="text"
            value={shareLinkInput}
            onChange={(e) => setShareLinkInput(e.target.value)}
            placeholder="Paste Reel, post, or tweet link + title..."
            aria-label="Social link to send to TV My List"
            className="min-h-[48px] flex-1 rounded-xl border border-[#FFFFFF]/20 bg-[#0D0D0D] px-3 text-sm text-[#FFFFFF] placeholder:text-[#8C8C8C] focus:border-white/40 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!isApproved}
            className="min-h-[48px] rounded-xl border border-[#FFFFFF]/20 bg-[#181818] px-4 text-xs font-semibold text-[#FFFFFF] hover:border-white/40 disabled:opacity-45"
          >
            Share to TV
          </button>
        </form>

        <p
          id="remote-status"
          data-delivery-state={deliveryState}
          className={`min-h-[32px] text-xs ${
            deliveryState === "delivered" ? "font-semibold text-[#46D369]" : "text-[#B3B3B3]"
          }`}
        >
          {status}
        </p>

        <a
          href={withBasePath("/")}
          className="inline-flex min-h-[44px] items-center text-xs font-medium text-[#8C8C8C] hover:text-[#FFFFFF]"
        >
          ← Back to Hub
        </a>
      </div>
    </main>
  );
}
