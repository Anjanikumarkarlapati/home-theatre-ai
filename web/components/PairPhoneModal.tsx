"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { withBasePath } from "@/lib/apiClient";
import { isApiBaseConfigured, mintPairingCode } from "@/lib/authClient";
import { formatPairingCode, VOICE_AND_PAIRING_CONFIG } from "@/lib/cineqConfig";
import {
  buildTvGoogleLoginUrl,
  pollTvGooglePair,
  startTvGooglePair,
  watchTvPairStream,
  type NeonAuthUser,
} from "@/lib/neonAuth";
import { generateQrMatrix, qrMatrixToSvgPath } from "@/lib/qrSvg";
import { isTvBackKeyEvent, moveSpatialFocus, trapFocusInContainer } from "@/lib/spatialNav";
import {
  hasNativeVoiceSearch,
  newPairCode,
  normalizeTvKey,
  startNativeVoiceSearch,
} from "@/lib/tvBridge";

interface PairPhoneModalProps {
  open: boolean;
  isTv?: boolean;
  mode?: "voice" | "google-login";
  onGoogleAuthenticated?: (payload: {
    profileId: string;
    user: NeonAuthUser;
    bridgeToken: string;
    authProvider?: "google" | "local";
    username?: string;
  }) => void;
  onVoicePairCodeChange?: (code: string) => void;
  onClose: () => void;
}

function formatCountdown(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function PairPhoneModal({
  open,
  isTv = false,
  mode = "voice",
  onGoogleAuthenticated,
  onVoicePairCodeChange,
  onClose,
}: PairPhoneModalProps) {
  const isGoogleLogin = mode === "google-login";
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [qrState, setQrState] = useState<"loading" | "waiting" | "expired" | "error">("loading");
  const [qrError, setQrError] = useState<string | null>(null);
  const [remainingSec, setRemainingSec] = useState<number>(
    VOICE_AND_PAIRING_CONFIG.qrRefreshIntervalSec
  );
  const [expiresAtMs, setExpiresAtMs] = useState(0);
  const [startNonce, setStartNonce] = useState(0);
  const [pairingMethod, setPairingMethod] = useState<"qr" | "code">("qr");
  const [voiceNonce, setVoiceNonce] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const retryBtnRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef(onClose);
  const onGoogleAuthenticatedRef = useRef(onGoogleAuthenticated);
  const pollSecretRef = useRef<string>("");
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const nativeMicAvailable = open && !isGoogleLogin && hasNativeVoiceSearch();

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    onGoogleAuthenticatedRef.current = onGoogleAuthenticated;
  }, [onGoogleAuthenticated]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const cleanup = trapFocusInContainer(panelRef.current);
    const first = panelRef.current?.querySelector<HTMLElement>("a, button");
    first?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || isTvBackKeyEvent(event)) {
        event.preventDefault();
        closeRef.current();
        return;
      }
      const action = normalizeTvKey(event.key, event.keyCode);
      if (action.type === "back") {
        const target = event.target as HTMLElement | null;
        const isEditable =
          Boolean(target) &&
          (target!.tagName === "INPUT" ||
            target!.tagName === "TEXTAREA" ||
            target!.tagName === "SELECT" ||
            target!.isContentEditable);
        if (event.key === "Backspace" && isEditable) return;
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (
        (action.type === "up" ||
          action.type === "down" ||
          action.type === "left" ||
          action.type === "right") &&
        (isTv || document.documentElement.dataset.inputMode === "dpad")
      ) {
        const moved = moveSpatialFocus(action.type, {
          container: panelRef.current || undefined,
          strictAxis: false,
        });
        if (moved) event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cleanup();
      window.removeEventListener("keydown", onKeyDown);
      restoreFocusRef.current?.focus();
    };
  }, [open, mode, isTv]);

  useEffect(() => {
    if (!open || !isTv || mode !== "google-login") return;
    if (qrState === "expired" || qrState === "error") {
      retryBtnRef.current?.focus();
    }
  }, [open, isTv, mode, qrState]);

  useEffect(() => {
    if (!open || isGoogleLogin) return;
    setCopied(false);
    const localCode = newPairCode();
    setCode(localCode);
    onVoicePairCodeChange?.(localCode);
    let cancelled = false;
    if (isApiBaseConfigured()) {
      void mintPairingCode()
        .then((res) => {
          if (!cancelled && res?.code) {
            const nextCode = res.code.toUpperCase();
            setCode(nextCode);
            onVoicePairCodeChange?.(nextCode);
          }
        })
        .catch(() => {
          // Offline or unauthenticated: retain Web Crypto local pairing code
        });
    }
    return () => {
      cancelled = true;
    };
  }, [open, isGoogleLogin, voiceNonce, onVoicePairCodeChange]);

  useEffect(() => {
    if (!open || !isGoogleLogin) return;
    let cancelled = false;
    pollSecretRef.current = "";
    setCode("");
    setQrError(null);
    setQrState("loading");
    setExpiresAtMs(0);
    setRemainingSec(300);

    void startTvGooglePair()
      .then((res) => {
        if (cancelled) return;
        pollSecretRef.current = res.pollSecret;
        setCode(res.code);
        setExpiresAtMs(Date.now() + res.expiresInSec * 1000);
        setRemainingSec(res.expiresInSec);
        setQrState("waiting");
      })
      .catch((err) => {
        if (cancelled) return;
        pollSecretRef.current = "";
        setCode("");
        setQrError(err instanceof Error ? err.message : "Could not start Google QR sign-in.");
        setQrState("error");
      });

    return () => {
      cancelled = true;
      pollSecretRef.current = "";
    };
  }, [open, isGoogleLogin, startNonce]);

  useEffect(() => {
    if (!open || !isGoogleLogin || qrState !== "waiting" || !code || expiresAtMs <= 0) return;
    let cancelled = false;
    let consecutiveFailures = 0;
    let hadValidPending = false;
    let pollInFlight = false;

    const tickCountdown = () => {
      if (cancelled) return;
      const left = Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000));
      setRemainingSec(left);
      if (left <= 0) {
        cancelled = true;
        window.clearInterval(countdownId);
        window.clearInterval(pollId);
        stopStream();
        pollSecretRef.current = "";
        setQrError(null);
        setQrState("expired");
      }
    };

    const runPoll = async () => {
      if (cancelled || pollInFlight || !pollSecretRef.current) return;
      pollInFlight = true;
      try {
        const res = await pollTvGooglePair(code, pollSecretRef.current);
        if (cancelled) return;
        consecutiveFailures = 0;
        setQrError(null);
        if (res.status === "pending") {
          hadValidPending = true;
          return;
        }
        if (res.status === "expired") {
          cancelled = true;
          window.clearInterval(countdownId);
          window.clearInterval(pollId);
          stopStream();
          pollSecretRef.current = "";
          setQrState("expired");
          return;
        }
        if (res.status === "approved") {
          cancelled = true;
          window.clearInterval(countdownId);
          window.clearInterval(pollId);
          stopStream();
          pollSecretRef.current = "";
          onGoogleAuthenticatedRef.current?.({
            profileId: res.profileId,
            user: res.user,
            bridgeToken: res.bridgeToken,
            ...(res.authProvider ? { authProvider: res.authProvider } : {}),
            ...(res.username ? { username: res.username } : {}),
          });
          closeRef.current();
        }
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : "";
        if (hadValidPending && /invalid code or poll secret/i.test(msg)) {
          cancelled = true;
          window.clearInterval(countdownId);
          window.clearInterval(pollId);
          stopStream();
          pollSecretRef.current = "";
          setQrError(null);
          setQrState("expired");
          return;
        }
        consecutiveFailures += 1;
        if (consecutiveFailures >= 3) {
          setQrError("Connection issue — still checking for phone approval…");
        }
      } finally {
        pollInFlight = false;
      }
    };

    const stopStream = pollSecretRef.current
      ? watchTvPairStream(code, pollSecretRef.current, () => {
          void runPoll();
        })
      : () => {};

    const countdownId = window.setInterval(tickCountdown, 1000);
    const pollId = window.setInterval(() => {
      void runPoll();
    }, 1800);
    const firstPollId = window.setTimeout(() => {
      void runPoll();
    }, 400);
    tickCountdown();

    return () => {
      cancelled = true;
      stopStream();
      window.clearTimeout(firstPollId);
      window.clearInterval(countdownId);
      window.clearInterval(pollId);
    };
  }, [open, isGoogleLogin, qrState, code, expiresAtMs]);

  const remoteHref = withBasePath(`/remote/?code=${encodeURIComponent(code)}`);
  const fullRemoteUrl =
    typeof window !== "undefined" ? `${window.location.origin}${remoteHref}` : remoteHref;
  const loginUrl = isGoogleLogin && code ? buildTvGoogleLoginUrl(code) : "";
  const qrPayload = isGoogleLogin ? loginUrl : fullRemoteUrl;

  const qrSvgData = useMemo(() => {
    if (!open || !code || !qrPayload) return null;
    const matrix = generateQrMatrix(qrPayload);
    const quietZone = 2;
    return {
      viewBox: `0 0 ${matrix.size + quietZone * 2} ${matrix.size + quietZone * 2}`,
      path: qrMatrixToSvgPath(matrix, quietZone),
    };
  }, [open, code, qrPayload]);

  if (!open) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(isGoogleLogin && loginUrl ? loginUrl : fullRemoteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      id="ht-pair-modal"
      data-pair-mode={mode}
      role="dialog"
      aria-modal="true"
      aria-label={isGoogleLogin ? "Sign in with Google" : "Pair Phone Mic Remote"}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#141414]/92 p-0 sm:items-center sm:p-4"
    >
      <div
        ref={panelRef}
        className={`max-h-[94dvh] w-full overflow-y-auto rounded-t-2xl border bg-[#0E0E14] p-5 pb-[calc(20px+env(safe-area-inset-bottom))] text-center text-[#FFFFFF] sm:rounded-2xl sm:p-6 ${
          isTv
            ? "max-w-3xl border-[#F5C518]/50 bg-[#09090B] shadow-[0_28px_80px_rgba(0,0,0,0.92)] sm:px-8 sm:py-7"
            : "max-w-md border-[#FFFFFF]/15 bg-[#181818]"
        }`}
      >
        <div className="mb-2 flex justify-center sm:hidden">
          <span className="h-1 w-10 rounded-full bg-[#FFFFFF]/25" aria-hidden="true" />
        </div>

        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5 text-left">
            {isTv && <span className="ht-tv-badge">TV Companion</span>}
            <h2 className={isTv ? "text-2xl font-extrabold tracking-tight" : "text-lg font-bold"}>
              {isGoogleLogin ? "Sign in with Google" : "Phone Mic Remote"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isGoogleLogin ? "Cancel Google sign-in dialog" : "Close pairing dialog"}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-[#FFFFFF]/20 bg-[#141414] text-lg"
          >
            ×
          </button>
        </div>

        {!isTv && (
          <p className="text-xs leading-relaxed text-[#B3B3B3]">
            {isGoogleLogin
              ? "Scan with your phone camera, sign in with Google, and confirm this code to auto-sync your ratings & watchlist."
              : "Scan the QR code or open the Phone Remote on your mobile device and approve this pairing code to relay voice searches and links to your TV."}
          </p>
        )}

        {/* Toggle cleanly between Scan QR and 6-Digit TV Pairing Code */}
        <div
          role="group"
          aria-label="Pairing method"
          className="mx-auto mt-3 inline-flex items-center rounded-xl border border-[#E6B84C]/22 bg-[#09090B] p-1"
        >
          <button
            type="button"
            id="ht-pair-view-qr"
            aria-pressed={pairingMethod === "qr"}
            onClick={() => setPairingMethod("qr")}
            className={`min-h-[38px] rounded-lg px-3.5 text-xs font-semibold transition-colors ${
              pairingMethod === "qr"
                ? "bg-[#E6B84C] text-[#09090B]"
                : "text-[#A6A29A] hover:text-[#F5F2EB]"
            }`}
          >
            {isGoogleLogin ? "Sign in via QR" : "Scan QR"}
          </button>
          <button
            type="button"
            id="ht-pair-view-code"
            aria-pressed={pairingMethod === "code"}
            onClick={() => setPairingMethod("code")}
            className={`min-h-[38px] rounded-lg px-3.5 text-xs font-semibold transition-colors ${
              pairingMethod === "code"
                ? "bg-[#E6B84C] text-[#09090B]"
                : "text-[#A6A29A] hover:text-[#F5F2EB]"
            }`}
          >
            Use Phone / TV Code
          </button>
        </div>

        {isGoogleLogin ? (
          <div className={isTv ? "mt-4 grid grid-cols-1 items-center gap-7 text-left md:grid-cols-[auto_1fr]" : ""}>
            <div className="flex flex-col items-center">
              {pairingMethod === "qr" && qrSvgData && qrState === "waiting" && (
                <div className="mt-3 flex justify-center">
                  <div className="rounded-2xl border-2 border-[#E6B84C]/35 bg-white p-3 shadow-lg">
                    <svg
                      id="ht-pair-qr"
                      viewBox={qrSvgData.viewBox}
                      role="img"
                      aria-label={`QR code to sign in with Google on TV code ${code}`}
                      className={isTv ? "h-56 w-56" : "h-44 w-44"}
                      shapeRendering="crispEdges"
                    >
                      <rect width="100%" height="100%" fill="#FFFFFF" />
                      <path d={qrSvgData.path} fill="#09090B" />
                    </svg>
                  </div>
                </div>
              )}

              <div
                id="ht-pair-code"
                data-raw-code={code}
                className={`ht-tabular my-4 w-full rounded-2xl border bg-[#09090B] px-5 py-3.5 text-center font-mono font-bold tracking-[0.22em] ${
                  pairingMethod === "code" ? "py-6 text-4xl sm:text-5xl" : "text-3xl sm:text-4xl"
                } ${
                  qrState === "expired" || qrState === "error"
                    ? "border-[#FFFFFF]/15 text-[#9CA3AF]"
                    : "border-[#E6B84C]/55 text-[#E6B84C]"
                }`}
              >
                {code ? formatPairingCode(code) : "--- · ---"}
              </div>
            </div>

            <div className="flex flex-col justify-between gap-4">
              {isTv && (
                <ol className="space-y-3 rounded-2xl border border-white/12 bg-[#12121A] p-4 text-[17px] leading-snug text-[#E4E4EC]">
                  <li className="flex items-start gap-3">
                    <span className="ht-tv-keycap shrink-0">1</span>
                    <span>Point your phone camera at the QR code on the left.</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="ht-tv-keycap shrink-0">2</span>
                    <span>Sign in with Google or your CineQ account on your phone.</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="ht-tv-keycap shrink-0">3</span>
                    <span>Confirm the gold code to auto-sync ratings, Watchlist &amp; Continue Watching.</span>
                  </li>
                </ol>
              )}

              <p
                id="ht-pair-status"
                aria-live="polite"
                className={`min-h-[22px] font-medium ${isTv ? "text-base" : "mb-4 text-xs"} ${
                  qrState === "error"
                    ? "text-[#FF6B6B]"
                    : qrState === "expired" || qrError
                      ? "text-[#F5C518]"
                      : "text-[#B3B3B3]"
                }`}
              >
                {qrState === "loading"
                  ? "Generating secure QR code…"
                  : qrState === "expired"
                    ? "This QR code expired. Request a new code to sign in."
                    : qrState === "error"
                      ? qrError || "Could not start Google QR sign-in."
                      : qrError || `Expires in ${formatCountdown(remainingSec)}`}
              </p>

              <div className="flex flex-col gap-2.5">
                {(qrState === "expired" || qrState === "error") && (
                  <button
                    ref={retryBtnRef}
                    type="button"
                    onClick={() => setStartNonce((n) => n + 1)}
                    className="min-h-[52px] w-full rounded-xl bg-[#E6B84C] px-4 text-sm font-semibold text-[#09090B] hover:bg-[#F2CA63]"
                  >
                    Get New QR Code
                  </button>
                )}

                {qrState === "waiting" && loginUrl && (
                  <button
                    type="button"
                    id="ht-pair-copy-login-btn"
                    onClick={() => void handleCopy()}
                    className="min-h-[48px] w-full rounded-xl border border-white/20 bg-white/[0.06] px-4 text-sm font-semibold text-white transition-colors hover:border-[#F5C518] hover:bg-white/[0.12]"
                  >
                    {copied ? "Copied Sign-In Link ✓" : "Copy Sign-In Link"}
                  </button>
                )}

                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[48px] w-full rounded-xl border border-[#FFFFFF]/20 bg-[#0D0D0D] px-4 text-sm font-semibold text-[#FFFFFF] hover:border-[#FFFFFF]/40"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className={isTv ? "mt-4 grid grid-cols-1 items-start gap-7 text-left md:grid-cols-[auto_1fr]" : ""}>
            <div className="flex flex-col items-center">
              {pairingMethod === "qr" && qrSvgData && (
                <div className={isTv ? "mt-1 flex justify-center" : "mt-4 flex justify-center"}>
                  <div className="rounded-2xl border-2 border-[#E6B84C]/35 bg-white p-2.5 shadow-lg">
                    <svg
                      id="ht-pair-qr"
                      viewBox={qrSvgData.viewBox}
                      role="img"
                      aria-label={`QR code to pair phone with TV code ${code}`}
                      className={isTv ? "h-52 w-52" : "h-36 w-36"}
                      shapeRendering="crispEdges"
                    >
                      <rect width="100%" height="100%" fill="#FFFFFF" />
                      <path d={qrSvgData.path} fill="#09090B" />
                    </svg>
                  </div>
                </div>
              )}

              <div
                id="ht-pair-code"
                data-raw-code={code}
                className={`ht-tabular w-full rounded-2xl border border-[#E6B84C]/55 bg-[#09090B] px-4 text-center font-mono font-bold tracking-[0.22em] text-[#E6B84C] ${
                  pairingMethod === "code"
                    ? "my-4 py-5 text-4xl"
                    : isTv
                      ? "mt-3 py-2.5 text-3xl"
                      : "my-4 py-3.5 text-3xl"
                }`}
              >
                {code ? formatPairingCode(code) : "--- · ---"}
              </div>

              <button
                type="button"
                id="ht-pair-refresh-btn"
                onClick={() => setVoiceNonce((n) => n + 1)}
                className="mb-3 inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.04] px-3 text-xs font-semibold text-[#C2BEB6] hover:border-[#E6B84C]/45 hover:text-[#F5F2EB]"
              >
                <span>↻ Refresh QR Code</span>
              </button>
            </div>

            <div className="flex flex-col gap-2.5">
              <a
                href={remoteHref}
                className="inline-flex min-h-[50px] w-full items-center justify-center rounded-xl bg-[#E6B84C] px-4 text-sm font-semibold text-[#09090B] hover:bg-[#F2CA63]"
              >
                Open Phone Remote
              </a>

              <button
                type="button"
                onClick={() => void handleCopy()}
                className="min-h-[48px] w-full rounded-xl border border-[#FFFFFF]/20 bg-[#09090B] px-4 text-sm font-semibold text-[#F5F2EB] hover:border-[#E6B84C]"
              >
                {copied ? "Copied Remote Link ✓" : "Copy Remote Link"}
              </button>

              {nativeMicAvailable && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    startNativeVoiceSearch();
                  }}
                  className="min-h-[48px] w-full rounded-xl border border-[#46D369]/40 bg-[#0D0D0D] px-4 text-sm font-semibold text-[#46D369]"
                >
                  Use Built-in TV Mic
                </button>
              )}

              <div className="mt-2 rounded-xl border border-white/12 bg-[#141414] p-3.5 text-left text-xs leading-relaxed text-[#CCCCCC]">
                <p className="font-semibold text-white">
                  Recommended Phone Mic App: <span className="text-[#F5C518]">Google TV</span> (or CineQ QR Mic above)
                </p>
                <ol className="mt-1.5 list-decimal space-y-1 pl-4">
                  <li>Keep your phone and TV on the same Wi-Fi network.</li>
                  <li>For full CineQ AI mood NLU, scan the QR above and speak naturally (e.g. &ldquo;Feel-good Telugu comedy under 2 hours on Prime&rdquo;).</li>
                  <li>For system-wide TV typing/mic, open the official Google TV app → tap TV Remote → enter the TV code → tap Mic inside CineQ Search.</li>
                </ol>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
