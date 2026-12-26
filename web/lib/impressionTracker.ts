/**
 * Dwell-gated impression tracker driven by `shared/recsys_contract.json`.
 *
 * Contract defaults:
 * - `preview_debounce_ms`: 400ms (fast TV D-pad pass-throughs emit 0 previews & 0 impressions)
 * - `dwell_impression_ms`: 1500ms (qualified impression emitted after sustained dwell)
 * - Deduplicates per `(surface, tmdb_id)` within a session.
 * - `onClick` marks a recorded impression (or records immediately) with `clicked: true`.
 */

import { RECSYS_CONTRACT } from "./recsysContract";
import type { QueuedImpression } from "./types";

export interface ImpressionTrackerOptions {
  previewDebounceMs?: number;
  dwellThresholdMs?: number;
  now?: () => number;
  onPreview?: (entry: { surface: string; tmdbId: number; position: number }) => void;
  onImpression: (impression: QueuedImpression) => void;
}

export interface ImpressionTracker {
  onFocusStart: (surface: string, tmdbId: number, position: number) => void;
  onFocusEnd: (surface: string, tmdbId: number) => void;
  onClick: (surface: string, tmdbId: number, position: number) => void;
  getRecorded: () => QueuedImpression[];
  dispose: () => void;
}

function makeImpressionId(surface: string, tmdbId: number, ts: number): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `imp-${surface}-${tmdbId}-${ts}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createImpressionTracker(opts: ImpressionTrackerOptions): ImpressionTracker {
  const previewMs = opts.previewDebounceMs ?? RECSYS_CONTRACT.preview_debounce_ms;
  const dwellMs = opts.dwellThresholdMs ?? RECSYS_CONTRACT.dwell_impression_ms;
  const now = opts.now ?? (() => Date.now());

  const activeTimers = new Map<
    string,
    {
      startedAt: number;
      position: number;
      previewTimer?: ReturnType<typeof setTimeout>;
      dwellTimer?: ReturnType<typeof setTimeout>;
    }
  >();

  const recordedByKey = new Map<string, QueuedImpression>();

  const keyFor = (surface: string, tmdbId: number) => `${surface}:${tmdbId}`;

  const clearTimersFor = (key: string) => {
    const active = activeTimers.get(key);
    if (!active) return;
    if (active.previewTimer) clearTimeout(active.previewTimer);
    if (active.dwellTimer) clearTimeout(active.dwellTimer);
    activeTimers.delete(key);
  };

  const onFocusStart = (surface: string, tmdbId: number, position: number) => {
    const key = keyFor(surface, tmdbId);
    clearTimersFor(key);

    const startedAt = now();
    const entry: {
      startedAt: number;
      position: number;
      previewTimer?: ReturnType<typeof setTimeout>;
      dwellTimer?: ReturnType<typeof setTimeout>;
    } = { startedAt, position };

    if (opts.onPreview) {
      entry.previewTimer = setTimeout(() => {
        opts.onPreview?.({ surface, tmdbId, position });
      }, previewMs);
    }

    if (!recordedByKey.has(key)) {
      entry.dwellTimer = setTimeout(() => {
        if (recordedByKey.has(key)) return;
        const shownAt = now();
        const imp: QueuedImpression = {
          client_impression_id: makeImpressionId(surface, tmdbId, shownAt),
          tmdb_id: tmdbId,
          surface,
          position,
          dwell_ms: Math.max(dwellMs, shownAt - startedAt),
          clicked: false,
          shown_at: shownAt,
          model_version: "client-taste-v1",
          synced: false,
        };
        recordedByKey.set(key, imp);
        opts.onImpression(imp);
      }, dwellMs);
    }

    activeTimers.set(key, entry);
  };

  const onFocusEnd = (surface: string, tmdbId: number) => {
    clearTimersFor(keyFor(surface, tmdbId));
  };

  const onClick = (surface: string, tmdbId: number, position: number) => {
    const key = keyFor(surface, tmdbId);
    const active = activeTimers.get(key);
    const existing = recordedByKey.get(key);
    clearTimersFor(key);

    if (existing) {
      if (!existing.clicked) {
        const updated: QueuedImpression = { ...existing, clicked: true, synced: false };
        recordedByKey.set(key, updated);
        opts.onImpression(updated);
      }
      return;
    }

    const shownAt = now();
    const elapsed = active ? Math.max(0, shownAt - active.startedAt) : 0;
    const imp: QueuedImpression = {
      client_impression_id: makeImpressionId(surface, tmdbId, shownAt),
      tmdb_id: tmdbId,
      surface,
      position,
      dwell_ms: elapsed,
      clicked: true,
      shown_at: shownAt,
      synced: false,
    };
    recordedByKey.set(key, imp);
    opts.onImpression(imp);
  };

  const getRecorded = () => Array.from(recordedByKey.values());

  const dispose = () => {
    for (const key of Array.from(activeTimers.keys())) {
      clearTimersFor(key);
    }
  };

  return {
    onFocusStart,
    onFocusEnd,
    onClick,
    getRecorded,
    dispose,
  };
}
