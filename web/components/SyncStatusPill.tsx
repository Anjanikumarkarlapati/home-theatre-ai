"use client";

import React from "react";

export interface SyncStatusPillProps {
  mode: "device_local" | "neon_central";
  pendingCount: number;
  syncing?: boolean;
  needsReconnect: boolean;
  error?: string | null;
  onReconnect?: () => void;
  onRetry?: () => void;
}

/**
 * Accessible live sync health indicator following project design tokens
 * (zero backdrop blur in TV mode, tabular numerals, >= 44px touch target on reconnect/retry CTA).
 */
export function SyncStatusPill({
  mode,
  pendingCount,
  syncing = false,
  needsReconnect,
  error = null,
  onReconnect,
  onRetry,
}: SyncStatusPillProps) {
  let label = "Synced";
  let dotColor = "var(--accent-positive)";

  if (mode === "device_local") {
    label = "Local Profile";
    dotColor = "var(--text-muted)";
  } else if (needsReconnect) {
    label = "Reconnect Google";
    dotColor = "var(--accent-warning)";
  } else if (error) {
    label = "Sync failed";
    dotColor = "var(--color-error-text, #ff6b6b)";
  } else if (syncing) {
    label = "Syncing…";
    dotColor = "var(--accent-warning)";
  } else if (pendingCount > 0) {
    label = `Offline · ${pendingCount} queued`;
    dotColor = "var(--accent-warning)";
  }

  return (
    <div
      role="status"
      aria-live="polite"
      title={error || undefined}
      className="inline-flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1 text-xs font-medium text-[var(--text-primary)] ht-tabular"
    >
      <span
        aria-hidden="true"
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: dotColor }}
      />
      {needsReconnect && onReconnect ? (
        <button
          type="button"
          onClick={onReconnect}
          className="inline-flex min-h-[44px] cursor-pointer items-center text-left text-[var(--accent-warning)] underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
        >
          {label}
        </button>
      ) : error && onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 text-left text-[#FF6B6B] underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
        >
          <span>{label}</span>
          <span className="font-semibold text-white">Retry</span>
        </button>
      ) : (
        <span>{label}</span>
      )}
    </div>
  );
}
