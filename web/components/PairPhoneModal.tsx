"use client";

import React, { useMemo } from "react";
import { withBasePath } from "@/lib/apiClient";
import { newPairCode } from "@/lib/tvBridge";

interface PairPhoneModalProps {
  open: boolean;
  onClose: () => void;
}

export function PairPhoneModal({ open, onClose }: PairPhoneModalProps) {
  const code = useMemo(() => (open ? newPairCode() : ""), [open]);

  if (!open) return null;

  const remoteHref = withBasePath(`/remote/?code=${code}`);

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0e0d0b]/92 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#f0ebe1]/15 bg-[#1b1916] p-6 text-center text-[#f0ebe1]">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-lg font-bold">Phone Mic Remote</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close pairing dialog"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-[#f0ebe1]/20 bg-[#0e0d0b] text-lg"
          >
            ×
          </button>
        </div>

        <p className="text-xs text-[#b5ada0]">
          Open the phone companion page and enter this Web Crypto pairing code to relay voice searches to your TV.
        </p>

        <div
          id="ht-pair-code"
          className="my-5 rounded-2xl border border-[#c9a461]/40 bg-[#0e0d0b] py-4 text-4xl font-bold tracking-[0.35em] text-[#c9a461]"
        >
          {code}
        </div>

        <a
          href={remoteHref}
          className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-[#e66c49] px-4 text-sm font-semibold text-[#0e0d0b]"
        >
          Open Phone Remote
        </a>
      </div>
    </div>
  );
}
