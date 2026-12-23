"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { withBasePath } from "@/lib/apiClient";
import { isApiBaseConfigured, mintPairingCode } from "@/lib/authClient";
import { generateQrMatrix, qrMatrixToSvgPath } from "@/lib/qrSvg";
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
    if (isApiBaseConfigured()) {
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

  const remoteHref = withBasePath(`/remote/?code=${encodeURIComponent(code)}`);
  const fullRemoteUrl =
    typeof window !== "undefined" ? `${window.location.origin}${remoteHref}` : remoteHref;

  const qrSvgData = useMemo(() => {
    if (!open || !code) return null;
    const matrix = generateQrMatrix(fullRemoteUrl);
    const quietZone = 2;
    return {
      viewBox: `0 0 ${matrix.size + quietZone * 2} ${matrix.size + quietZone * 2}`,
      path: qrMatrixToSvgPath(matrix, quietZone),
    };
  }, [open, code, fullRemoteUrl]);

  if (!open) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(fullRemoteUrl);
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
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#141414]/92 p-0 sm:items-center sm:p-4"
    >
      <div
        ref={panelRef}
        className="w-full max-w-md rounded-t-2xl border border-[#FFFFFF]/15 bg-[#181818] p-6 pb-[calc(24px+env(safe-area-inset-bottom))] text-center text-[#FFFFFF] sm:rounded-2xl sm:pb-6"
      >
        <div className="mb-2 flex justify-center sm:hidden">
          <span className="h-1 w-10 rounded-full bg-[#FFFFFF]/25" aria-hidden="true" />
        </div>

        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-lg font-bold">Phone Mic Remote</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close pairing dialog"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-[#FFFFFF]/20 bg-[#141414] text-lg"
          >
            ×
          </button>
        </div>

        <p className="text-xs leading-relaxed text-[#B3B3B3]">
          {isTv
            ? "Scan the QR code with your phone or enter this pairing code to approve remote voice searches and share links to your TV."
            : "Scan the QR code or open the Phone Remote on your mobile device and approve this pairing code to relay voice searches and links to your TV."}
        </p>

        {qrSvgData && (
          <div className="mt-4 flex justify-center">
            <div className="rounded-2xl bg-white p-2.5 shadow-lg">
              <svg
                id="ht-pair-qr"
                viewBox={qrSvgData.viewBox}
                role="img"
                aria-label={`QR code to pair phone with TV code ${code}`}
                className="h-36 w-36"
                shapeRendering="crispEdges"
              >
                <rect width="100%" height="100%" fill="#FFFFFF" />
                <path d={qrSvgData.path} fill="#141414" />
              </svg>
            </div>
          </div>
        )}

        <div
          id="ht-pair-code"
          className="my-4 rounded-2xl border border-[#F5C518]/40 bg-[#141414] py-3.5 text-4xl font-bold tracking-[0.35em] text-[#F5C518]"
        >
          {code}
        </div>

        <div className="flex flex-col gap-2.5">
          <a
            href={remoteHref}
            className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-[#E50914] px-4 text-sm font-semibold text-white hover:bg-[#F40612]"
          >
            Open Phone Remote
          </a>

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="min-h-[44px] w-full rounded-xl border border-[#FFFFFF]/20 bg-[#0D0D0D] px-4 text-xs font-semibold text-[#FFFFFF] hover:border-[#F5C518]"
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
              className="min-h-[44px] w-full rounded-xl border border-[#46D369]/40 bg-[#0D0D0D] px-4 text-xs font-semibold text-[#46D369]"
            >
              Use Android TV Remote Mic
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
