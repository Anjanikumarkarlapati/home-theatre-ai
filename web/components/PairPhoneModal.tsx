"use client";

import React, { useEffect, useRef, useState } from "react";
import { withBasePath } from "@/lib/apiClient";
import { mintPairingCode } from "@/lib/authClient";
import { trapFocusInContainer } from "@/lib/spatialNav";
import { hasNativeVoiceSearch, newPairCode, startNativeVoiceSearch } from "@/lib/tvBridge";

interface PairPhoneModalProps {
  open: boolean;
  isTv?: boolean;
  onClose: () => void;
}

export function PairPhoneModal({ open, isTv = false, onClose }: PairPhoneModalProps) {
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const nativeMicAvailable = open && hasNativeVoiceSearch();

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCopied(false);
    setCode(newPairCode());
    let cancelled = false;
    const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim();
    if (apiBase) {
      void mintPairingCode()
        .then((res) => {
          if (!cancelled && res?.code) {
            setCode(res.code.toUpperCase());
          }
        })
        .catch(() => {
          // Offline or unauthenticated: retain Web Crypto local pairing code
        });
    }
    const cleanup = trapFocusInContainer(panelRef.current);
    const first = panelRef.current?.querySelector<HTMLElement>("a, button");
    first?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelled = true;
      cleanup();
      window.removeEventListener("keydown", onKeyDown);
      restoreFocusRef.current?.focus();
    };
  }, [open]);

  if (!open) return null;

  const remoteHref = withBasePath(`/remote/?code=${encodeURIComponent(code)}`);

  const handleCopy = async () => {
    try {
      const fullUrl =
        typeof window !== "undefined" ? `${window.location.origin}${remoteHref}` : remoteHref;
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      id="ht-pair-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Pair Phone Mic Remote"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#0e0d0b]/92 p-0 sm:items-center sm:p-4"
    >
      <div
        ref={panelRef}
        className="w-full max-w-md rounded-t-2xl border border-[#f0ebe1]/15 bg-[#1b1916] p-6 pb-[calc(24px+env(safe-area-inset-bottom))] text-center text-[#f0ebe1] sm:rounded-2xl sm:pb-6"
      >
        <div className="mb-2 flex justify-center sm:hidden">
          <span className="h-1 w-10 rounded-full bg-[#f0ebe1]/25" aria-hidden="true" />
        </div>

        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-lg font-bold">Phone Mic Remote</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close pairing dialog"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-[#f0ebe1]/20 bg-[#0e0d0b] text-lg"
          >
            ×
          </button>
        </div>

        <p className="text-xs leading-relaxed text-[#b5ada0]">
          {isTv
            ? "Use your phone as a voice remote for this TV. Open the companion page on your phone and enter this pairing code."
            : "Open the Phone Mic Remote on your mobile device and enter this Web Crypto pairing code to relay voice searches to your TV."}
        </p>

        <div
          id="ht-pair-code"
          className="my-5 rounded-2xl border border-[#c9a461]/40 bg-[#0e0d0b] py-4 text-4xl font-bold tracking-[0.35em] text-[#c9a461]"
        >
          {code}
        </div>

        <div className="flex flex-col gap-2.5">
          <a
            href={remoteHref}
            className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-[#e66c49] px-4 text-sm font-semibold text-[#0e0d0b] hover:bg-[#f07e5d]"
          >
            Open Phone Remote
          </a>

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="min-h-[44px] w-full rounded-xl border border-[#f0ebe1]/20 bg-[#141210] px-4 text-xs font-semibold text-[#f0ebe1] hover:border-[#c9a461]"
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
              className="min-h-[44px] w-full rounded-xl border border-[#63b58b]/40 bg-[#141210] px-4 text-xs font-semibold text-[#63b58b]"
            >
              Use Android TV Remote Mic
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
