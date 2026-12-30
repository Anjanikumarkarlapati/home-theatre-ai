"use client";

import React, { useEffect, useRef } from "react";
import { isTvBackKeyEvent, trapFocusInContainer } from "@/lib/spatialNav";

export type ShareDrawerStage = "fetching" | "matching" | "verifying" | "confirm";

export interface ShareDisambiguationCandidate {
  id: number;
  title: string;
  year: string;
  lang: string;
  confidence: number;
  reason: string;
  posterUrl?: string;
}

export interface ShareResolutionDrawerProps {
  stage: ShareDrawerStage;
  sourceHost: string;
  candidates: ShareDisambiguationCandidate[];
  onSelectCandidate: (movieId: number) => void;
  onSavePending: () => void;
  onClose: () => void;
}

const STEPS: Array<{ key: ShareDrawerStage; label: string }> = [
  { key: "fetching", label: "Fetching post" },
  { key: "matching", label: "Matching title" },
  { key: "verifying", label: "Verifying TMDB" },
];

/**
 * Transparent social-share resolution drawer with 3-step live progress and
 * side-by-side poster/year/language disambiguation cards for confirm-tier matches.
 */
export function ShareResolutionDrawer({
  stage,
  sourceHost,
  candidates,
  onSelectCandidate,
  onSavePending,
  onClose,
}: ShareResolutionDrawerProps) {
  const drawerRef = useRef<HTMLElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const cleanup = trapFocusInContainer(drawerRef.current);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || isTvBackKeyEvent(e)) {
        e.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cleanup();
      window.removeEventListener("keydown", onKey);
      restoreFocusRef.current?.focus();
    };
  }, []);

  const activeStepIdx =
    stage === "confirm" ? STEPS.length : STEPS.findIndex((s) => s.key === stage);

  return (
    <section
      ref={drawerRef}
      role="dialog"
      aria-modal="true"
      aria-label="Confirm shared movie match"
      className="fixed inset-x-0 bottom-0 z-50 mx-auto w-full max-w-3xl rounded-t-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-5 text-[var(--text-primary)] shadow-2xl"
    >
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wider text-[var(--text-secondary)]">
            Shared from {sourceHost}
          </p>
          <h2 className="mt-1 text-lg font-semibold">
            {stage === "confirm" ? "Pick the right movie" : "Identifying shared movie…"}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="min-h-[44px] min-w-[44px] rounded-lg border border-[var(--border-subtle)] px-3 text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
        >
          Close
        </button>
      </div>

      <ol className="mt-4 flex flex-wrap gap-2" aria-label="Resolution steps">
        {STEPS.map((step, idx) => {
          const done = idx < activeStepIdx;
          const active = idx === activeStepIdx;
          return (
            <li
              key={step.key}
              className="rounded-full border px-3 py-1 text-xs ht-tabular"
              style={{
                borderColor: done || active ? "var(--accent-positive)" : "var(--border-subtle)",
                color: done || active ? "var(--text-primary)" : "var(--text-secondary)",
              }}
            >
              {done ? "✓ " : active ? "● " : ""}
              {step.label}
            </li>
          );
        })}
      </ol>

      {stage === "confirm" && candidates.length > 0 && (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {candidates.map((cand) => (
            <button
              key={cand.id}
              type="button"
              onClick={() => onSelectCandidate(cand.id)}
              className="flex min-h-[44px] flex-col items-start gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 text-left transition hover:border-[var(--focus-ring)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="font-semibold text-[var(--text-primary)]">{cand.title}</span>
                <span className="text-xs text-[var(--text-secondary)] ht-tabular">
                  {Math.round(cand.confidence * 100)}%
                </span>
              </div>
              <div className="flex flex-wrap gap-2 text-xs text-[var(--text-secondary)]">
                <span>{cand.year || "Year TBD"}</span>
                <span>·</span>
                <span>{cand.lang}</span>
              </div>
              <span className="mt-1 rounded bg-[var(--bg-hover)] px-2 py-0.5 text-xs text-[var(--accent-warning)]">
                {cand.reason}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="mt-4 flex flex-wrap justify-end gap-3">
        <button
          type="button"
          onClick={onSavePending}
          className="min-h-[44px] rounded-lg border border-[var(--border-strong)] px-4 text-sm font-medium text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
        >
          Save to Pending Inbox
        </button>
      </div>
    </section>
  );
}
