"use client";

import React, { useState } from "react";
import { usePWAInstall } from "@/lib/usePWAInstall";

interface PWAInstallButtonProps {
  compact?: boolean;
  className?: string;
}

export function PWAInstallButton({ compact = false, className = "" }: PWAInstallButtonProps) {
  const { canInstall, isInstalled, isIosSafari, promptInstall } = usePWAInstall();
  const [showIosGuide, setShowIosGuide] = useState(false);

  if (isInstalled || !canInstall) return null;

  const handleClick = async () => {
    const res = await promptInstall();
    if (res === "ios-guide") {
      setShowIosGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        title="Install Home Theatre AI"
        aria-label="Install Home Theatre AI app"
        className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#F5C518]/45 bg-[#181818] px-3 text-xs font-semibold text-[#F5C518] transition-colors hover:border-[#F5C518] hover:bg-[#232323] ${className}`}
      >
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 shrink-0" aria-hidden="true">
          <path
            d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 15.5h12"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        {!compact && <span>Install App</span>}
      </button>

      {showIosGuide && isIosSafari && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Install on iPhone or iPad"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowIosGuide(false);
          }}
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#141414]/92 p-0 sm:items-center sm:p-4"
        >
          <div className="w-full max-w-sm rounded-t-2xl border border-[#FFFFFF]/15 bg-[#181818] p-5 pb-[calc(20px+env(safe-area-inset-bottom))] text-left text-[#FFFFFF] sm:rounded-2xl sm:pb-5">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-base font-bold">Add to Home Screen</h3>
              <button
                type="button"
                onClick={() => setShowIosGuide(false)}
                aria-label="Close install instructions"
                className="flex h-11 w-11 items-center justify-center rounded-full border border-[#FFFFFF]/20 bg-[#141414] text-lg"
              >
                ×
              </button>
            </div>
            <p className="text-xs leading-relaxed text-[#B3B3B3]">
              Tap the <strong className="text-[#FFFFFF]">Share</strong> button in Safari, then choose{" "}
              <strong className="text-[#FFFFFF]">Add to Home Screen</strong> to launch Home Theatre AI full-screen.
            </p>
            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              className="mt-4 min-h-[44px] w-full rounded-xl bg-[#E50914] text-sm font-semibold text-white"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}
