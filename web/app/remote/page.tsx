"use client";

import React, { useEffect, useRef, useState } from "react";
import { getVoiceConfig, pushRemoteRelayCommand, withBasePath } from "@/lib/apiClient";
import { exchangePairingCode, isApiBaseConfigured } from "@/lib/authClient";
import {
  approveTvGooglePair,
  getLocalAccountSession,
  getNeonAuthSession,
  getNeonAuthToken,
  isNeonAuthConfigured,
  localAccountAuthRequest,
  signInWithGoogle,
  type NeonAuthUser,
} from "@/lib/neonAuth";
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
  const [tvLoginMode, setTvLoginMode] = useState(false);
  const [tvLoginSession, setTvLoginSession] = useState<{
    sessionUser: NeonAuthUser | null;
    token: string | null;
    authProvider: "google" | "local" | null;
    loading: boolean;
    error: string | null;
    approved: boolean;
    approving: boolean;
  }>({
    sessionUser: null,
    token: null,
    authProvider: null,
    loading: true,
    error: null,
    approved: false,
    approving: false,
  });
  const [localUsername, setLocalUsername] = useState("");
  const [localPassword, setLocalPassword] = useState("");
  const [localSigningIn, setLocalSigningIn] = useState(false);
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
    const isTvLogin = params.get("mode") === "tv-login";
    const qCode = (params.get("code") || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    if (isTvLogin) {
      setTvLoginMode(true);
      if (qCode) setCode(qCode);
      let cancelled = false;
      void (async () => {
        try {
          if (isNeonAuthConfigured()) {
            const session = await getNeonAuthSession();
            const token = await getNeonAuthToken();
            if (!cancelled && session?.user) {
              setTvLoginSession({
                sessionUser: session.user,
                token,
                authProvider: "google",
                loading: false,
                error: null,
                approved: false,
                approving: false,
              });
              return;
            }
          }
          const localSession = await getLocalAccountSession();
          if (cancelled) return;
          if (localSession) {
            setTvLoginSession({
              sessionUser: {
                id: localSession.profileId,
                email: localSession.profileId,
                name: localSession.displayName,
                image: null,
              },
              token: null,
              authProvider: "local",
              loading: false,
              error: null,
              approved: false,
              approving: false,
            });
            return;
          }
          setTvLoginSession({
            sessionUser: null,
            token: null,
            authProvider: null,
            loading: false,
            error: null,
            approved: false,
            approving: false,
          });
        } catch (err) {
          if (cancelled) return;
          setTvLoginSession({
            sessionUser: null,
            token: null,
            authProvider: null,
            loading: false,
            error: err instanceof Error ? err.message : "Could not check account sign-in.",
            approved: false,
            approving: false,
          });
        }
      })();
      return () => {
        cancelled = true;
      };
    }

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

  const handleTvGoogleSignIn = async () => {
    setTvLoginSession((prev) => ({ ...prev, error: null }));
    try {
      await signInWithGoogle(window.location.href);
    } catch (err) {
      setTvLoginSession((prev) => ({
        ...prev,
        error: err instanceof Error ? err.message : "Could not start Google sign-in.",
      }));
    }
  };

  const handleTvLocalSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!localUsername.trim() || !localPassword) return;
    setLocalSigningIn(true);
    setTvLoginSession((prev) => ({ ...prev, error: null }));
    try {
      const res = await localAccountAuthRequest({
        action: "login",
        username: localUsername.trim(),
        password: localPassword,
      });
      if (!res.ok || !res.profile_id) {
        setTvLoginSession((prev) => ({
          ...prev,
          error: res.error || "Invalid username or password.",
        }));
        return;
      }
      setTvLoginSession({
        sessionUser: {
          id: res.profile_id,
          email: res.profile_id,
          name: res.display_name || res.username || localUsername.trim(),
          image: null,
        },
        token: res.local_token ?? null,
        authProvider: "local",
        loading: false,
        error: null,
        approved: false,
        approving: false,
      });
      setLocalPassword("");
    } catch (err) {
      setTvLoginSession((prev) => ({
        ...prev,
        error: err instanceof Error ? err.message : "Could not sign in.",
      }));
    } finally {
      setLocalSigningIn(false);
    }
  };

  const handleApproveTvLogin = async () => {
    if (!isCodeValid || !tvLoginSession.sessionUser) return;
    setTvLoginSession((prev) => ({ ...prev, approving: true, error: null }));
    try {
      await approveTvGooglePair(code, tvLoginSession.token ?? undefined);
      setTvLoginSession((prev) => ({ ...prev, approving: false, approved: true, error: null }));
    } catch (err) {
      setTvLoginSession((prev) => ({
        ...prev,
        approving: false,
        error: err instanceof Error ? err.message : "Could not approve TV sign-in. Please try again.",
      }));
    }
  };

  const handleApprovePairing = async () => {
    if (!isCodeValid) {
      setStatus("Enter a valid TV pairing code (4–6 chars) first.");
      return;
    }
    if (isApiBaseConfigured() && code.length === 6 && exchangedCodeRef.current !== code) {
      try {
        await exchangePairingCode(code);
        exchangedCodeRef.current = code;
        setApprovedCode(code);
        setDeliveryState("idle");
        setStatus(`Approved & securely paired with TV #${code}. Speak, search, or share a link.`);
        return;
      } catch {
        setStatus(`Pairing code #${code} was rejected or backend is unreachable. Check the TV screen and try again.`);
        return;
      }
    }
    setApprovedCode(code);
    setDeliveryState("idle");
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

    // Server-backed cross-device relay (works on any network without Supabase credentials)
    const relayed = await pushRemoteRelayCommand({
      command_id: commandId,
      code,
      type: "voice_query",
      query: payload.query,
      ts: payload.ts,
      source: "remote",
    });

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
        if (!relayed) {
          setStatus(`Relay error: ${err instanceof Error ? err.message : "unknown"}`);
          return;
        }
      }
    }

    if (relayed) {
      setDeliveryState("delivered");
      setStatus(`Sent "${payload.query}" to TV #${code} via CineQ Relay ✓`);
    } else {
      setStatus(
        `Sent "${payload.query}" to TV #${code} — awaiting TV acknowledgement (open Hub on TV to confirm).`
      );
    }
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
    let validShareHost = false;
    try {
      const parsed = new URL(shareUrl);
      validShareHost =
        parsed.protocol === "https:" &&
        /^(www\.|m\.|mobile\.|old\.|music\.|vm\.|vt\.)?(instagram\.com|instagr\.am|threads\.net|threads\.com|facebook\.com|fb\.watch|fb\.com|x\.com|twitter\.com|youtube\.com|youtube-nocookie\.com|youtu\.be|tiktok\.com|reddit\.com|redd\.it)$/i.test(
          parsed.hostname
        );
    } catch {
      validShareHost = false;
    }
    if (!validShareHost) {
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

    const relayed = await pushRemoteRelayCommand(payload);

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
        if (!relayed) {
          setStatus(`Share relay error: ${err instanceof Error ? err.message : "unknown"}`);
          return;
        }
      }
    }

    if (relayed) {
      setDeliveryState("delivered");
      setStatus(`Sent shared link to TV #${code} via CineQ Relay ✓`);
    } else {
      setStatus(`Sent shared link to TV #${code} — awaiting TV acknowledgement…`);
    }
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

  if (tvLoginMode) {
    const configured = isNeonAuthConfigured();
    return (
      <main className="ht-gate-canvas flex min-h-screen flex-col items-center justify-center px-5 pt-[calc(24px+env(safe-area-inset-top))] pb-[calc(28px+env(safe-area-inset-bottom))] text-[#FFFFFF]">
        <div className="flex w-full max-w-sm flex-col items-center gap-5 rounded-2xl border border-[#FFFFFF]/15 bg-[#181818] p-6 text-center shadow-2xl">
          <div className="flex items-center gap-2.5">
            <img
              src={withBasePath("/logo.svg")}
              alt="CineQ"
              className="h-9 w-9 rounded-lg border border-[#FFFFFF]/15 bg-[#141414] p-1"
            />
            <div className="text-left">
              <h1 className="text-lg font-bold tracking-tight">Sign in on TV</h1>
              <p className="text-xs text-[#8C8C8C]">Confirm this code to sync your Google library</p>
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
              setTvLoginSession((prev) => ({ ...prev, approved: false, error: null }));
            }}
            placeholder="TV code (6 chars)"
            aria-label="TV sign-in code"
            className="min-h-[52px] w-full rounded-xl border border-[#F5C518]/40 bg-[#0D0D0D] text-center text-2xl font-bold tracking-[0.35em] text-[#F5C518] placeholder:text-sm placeholder:tracking-normal placeholder:text-[#8C8C8C] focus:border-white/40 focus:outline-none"
          />

          {tvLoginSession.loading ? (
            <p className="text-sm text-[#B3B3B3]">Checking account sign-in...</p>
          ) : !tvLoginSession.sessionUser ? (
            <div className="flex w-full flex-col gap-3">
              <p className="text-xs text-[#B3B3B3]">
                Sign in on your phone to approve TV #{code || "------"} and sync your library in real time.
              </p>
              {configured && (
                <button
                  id="remote-google-signin-btn"
                  type="button"
                  onClick={() => void handleTvGoogleSignIn()}
                  className="flex min-h-[50px] w-full items-center justify-center gap-2.5 rounded-xl bg-white px-5 text-[15px] font-semibold text-[#141414] shadow-lg transition-colors hover:bg-[#E5E5E5] active:scale-[0.98]"
                >
                  <svg viewBox="0 0 24 24" className="h-4.5 w-4.5 shrink-0" aria-hidden="true">
                    <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.4H12v4.5h6.5a5.5 5.5 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7Z" />
                    <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.2 0-5.8-2.1-6.8-5H1.2v3.1A12 12 0 0 0 12 24Z" />
                    <path fill="#FBBC05" d="M5.2 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.2a12 12 0 0 0 0 10.8l4-3.1Z" />
                    <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A11.9 11.9 0 0 0 12 0 12 12 0 0 0 1.2 6.6l4 3.1c1-2.9 3.6-5 6.8-5Z" />
                  </svg>
                  <span>Continue with Google</span>
                </button>
              )}
              <form onSubmit={(e) => void handleTvLocalSignIn(e)} className="flex w-full flex-col gap-2 rounded-xl border border-white/10 bg-[#121216] p-3 text-left">
                <p className="text-[11px] font-semibold text-[#B3B3B3]">
                  {configured ? "Or sign in with your CineQ Account" : "Sign in with your CineQ Account"}
                </p>
                <input
                  type="text"
                  autoComplete="username"
                  value={localUsername}
                  onChange={(e) => setLocalUsername(e.target.value)}
                  placeholder="Username"
                  aria-label="CineQ username"
                  className="min-h-[42px] w-full rounded-lg border border-white/15 bg-[#0D0D0D] px-3 text-xs text-white placeholder:text-[#737373] focus:border-white/40 focus:outline-none"
                />
                <input
                  type="password"
                  autoComplete="current-password"
                  value={localPassword}
                  onChange={(e) => setLocalPassword(e.target.value)}
                  placeholder="Password"
                  aria-label="CineQ password"
                  className="min-h-[42px] w-full rounded-lg border border-white/15 bg-[#0D0D0D] px-3 text-xs text-white placeholder:text-[#737373] focus:border-white/40 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={localSigningIn || !localUsername.trim() || !localPassword}
                  className="min-h-[44px] w-full rounded-lg bg-[#2A2A2A] px-4 text-xs font-semibold text-white hover:bg-[#383838] disabled:opacity-45"
                >
                  {localSigningIn ? "Signing in…" : "Sign In & Approve TV"}
                </button>
              </form>
            </div>
          ) : tvLoginSession.approved ? (
            <p
              id="remote-tv-login-status"
              className="rounded-xl border border-[#46D369]/40 bg-[#46D369]/15 px-4 py-3 text-sm font-semibold text-[#46D369]"
            >
              TV #{code} signed in — your ratings &amp; watchlist are syncing automatically.
            </p>
          ) : (
            <div className="flex w-full flex-col gap-3">
              <div className="rounded-xl border border-[#FFFFFF]/12 bg-[#141414] px-4 py-3 text-left">
                <p className="text-sm font-semibold text-white">
                  {tvLoginSession.sessionUser.name || tvLoginSession.sessionUser.email}
                </p>
                <p className="truncate text-xs text-[#B3B3B3]">
                  {tvLoginSession.sessionUser.email}
                </p>
              </div>
              <button
                id="remote-approve-tv-login-btn"
                type="button"
                disabled={!isCodeValid || tvLoginSession.approving}
                onClick={() => void handleApproveTvLogin()}
                className="min-h-[50px] w-full rounded-xl bg-[#E6B84C] px-5 text-sm font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63] disabled:opacity-50"
              >
                {tvLoginSession.approving ? "Signing in on TV…" : `Sign In on TV #${code || "------"}`}
              </button>
            </div>
          )}

          {tvLoginSession.error && (
            <p role="alert" className="text-xs font-medium text-[#F40612]">
              {tvLoginSession.error}
            </p>
          )}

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

  return (
    <main className="ht-gate-canvas flex min-h-screen flex-col items-center justify-center px-5 pt-[calc(24px+env(safe-area-inset-top))] pb-[calc(28px+env(safe-area-inset-bottom))] text-[#FFFFFF]">
      <div className="flex w-full max-w-sm flex-col items-center gap-5 text-center">
        <div className="flex items-center gap-2.5">
          <img
            src={withBasePath("/logo.svg")}
            alt="CineQ"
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
                ? "bg-[#E6B84C] text-[#09090B] hover:bg-[#F2CA63]"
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
              ? "bg-[#F2CA63] text-[#09090B] ring-4 ring-[#F5C518]"
              : "bg-[#E6B84C] text-[#09090B] hover:bg-[#F2CA63]"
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
            className="min-h-[48px] rounded-xl bg-[#E6B84C] px-5 text-sm font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63] disabled:opacity-45"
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
