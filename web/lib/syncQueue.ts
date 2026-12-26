/**
 * Idempotent sync queue flusher for events and impressions.
 *
 * Guarantees:
 * - Zero network calls when `optInEnabled === false` (`LOCAL_ONLY`).
 * - Marks items `synced: true` ONLY for IDs explicitly acknowledged by the server.
 * - Retains unacked items on network error, 401/500, or partial acknowledgement.
 */

import type { QueuedImpression, RatingEvent } from "./types";

export interface SyncFlushResult {
  attempted: boolean;
  ackedEventIds: string[];
  ackedImpressionIds: string[];
  events: RatingEvent[];
  impressions: QueuedImpression[];
  error: string | null;
}

export interface SyncTransport {
  sendEvents: (
    events: Array<Record<string, unknown>>
  ) => Promise<{ acked_ids?: string[]; accepted?: number }>;
  sendImpressions: (
    impressions: Array<Record<string, unknown>>
  ) => Promise<{ acked_ids?: string[]; accepted?: number }>;
}

export async function flushSyncQueue(params: {
  optInEnabled: boolean;
  storageMode?: "neon_central" | "device_local";
  events: RatingEvent[];
  impressions: QueuedImpression[];
  transport: SyncTransport;
}): Promise<SyncFlushResult> {
  const { optInEnabled, storageMode, events, impressions, transport } = params;

  if (!optInEnabled || storageMode === "device_local") {
    return {
      attempted: false,
      ackedEventIds: [],
      ackedImpressionIds: [],
      events,
      impressions,
      error: null,
    };
  }

  const pendingEvents = events.filter((ev) => ev.synced !== true && Boolean(ev.client_event_id));
  const pendingImpressions = impressions.filter(
    (imp) => imp.synced !== true && Boolean(imp.client_impression_id)
  );

  if (pendingEvents.length === 0 && pendingImpressions.length === 0) {
    return {
      attempted: false,
      ackedEventIds: [],
      ackedImpressionIds: [],
      events,
      impressions,
      error: null,
    };
  }

  const ackedEventSet = new Set<string>();
  const ackedImpSet = new Set<string>();
  const errors: string[] = [];

  if (pendingEvents.length > 0) {
    const EVENT_TYPE_MAP: Record<string, string> = {
      watchlist: "watchlist_add",
      unwatchlist: "watchlist_remove",
    };
    try {
      const payload = pendingEvents.map((ev) => ({
        client_event_id: ev.client_event_id,
        tmdb_id: ev.item_id,
        event_type: EVENT_TYPE_MAP[ev.type] ?? ev.type,
        value: ev.value ?? null,
        meta: ev.meta ?? {},
        occurred_at: new Date(ev.ts).toISOString(),
      }));
      const res = await transport.sendEvents(payload);
      if (Array.isArray(res?.acked_ids)) {
        for (const id of res.acked_ids) {
          if (typeof id === "string" && id.length > 0) ackedEventSet.add(id);
        }
      } else if (typeof res?.accepted === "number" && res.accepted >= pendingEvents.length) {
        for (const ev of pendingEvents) {
          if (ev.client_event_id) ackedEventSet.add(ev.client_event_id);
        }
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : "Event sync failed");
    }
  }

  if (pendingImpressions.length > 0) {
    try {
      const payload = pendingImpressions.map((imp) => ({
        client_impression_id: imp.client_impression_id,
        tmdb_id: imp.tmdb_id,
        surface: imp.surface,
        position: imp.position,
        dwell_ms: imp.dwell_ms,
        clicked: imp.clicked,
        shown_at: new Date(imp.shown_at).toISOString(),
        model_version: imp.model_version || "client-taste-v1",
        ...(typeof imp.score === "number" ? { score: imp.score } : {}),
        ...(typeof imp.is_explore === "boolean" ? { is_explore: imp.is_explore } : {}),
        ...(typeof imp.propensity === "number" ? { propensity: imp.propensity } : {}),
      }));
      const res = await transport.sendImpressions(payload);
      if (Array.isArray(res?.acked_ids)) {
        for (const id of res.acked_ids) {
          if (typeof id === "string" && id.length > 0) ackedImpSet.add(id);
        }
      } else if (typeof res?.accepted === "number" && res.accepted >= pendingImpressions.length) {
        for (const imp of pendingImpressions) {
          ackedImpSet.add(imp.client_impression_id);
        }
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : "Impression sync failed");
    }
  }

  const nextEvents = events.map((ev) =>
    ev.client_event_id && ackedEventSet.has(ev.client_event_id)
      ? { ...ev, synced: true }
      : ev
  );

  const nextImpressions = impressions.map((imp) =>
    ackedImpSet.has(imp.client_impression_id)
      ? { ...imp, synced: true }
      : imp
  );

  return {
    attempted: true,
    ackedEventIds: Array.from(ackedEventSet),
    ackedImpressionIds: Array.from(ackedImpSet),
    events: nextEvents,
    impressions: nextImpressions,
    error: errors.length > 0 ? errors.join("; ") : null,
  };
}

export interface SingleFlightSaveQueue<T> {
  enqueue: (item: T) => Promise<void>;
  isBusy: () => boolean;
  clear: () => void;
}

/**
 * Serialized single-flight save queue that allows at most one save in flight
 * and coalesces intermediate enqueued items so the latest state always lands last.
 */
export function createSingleFlightSaveQueue<T>(
  saveFn: (item: T) => Promise<void>
): SingleFlightSaveQueue<T> {
  let inFlight = false;
  let hasPending = false;
  let pending: T | undefined;
  let drainPromise: Promise<void> | null = null;
  let epoch = 0;

  const drain = async (runEpoch: number): Promise<void> => {
    try {
      while (hasPending && runEpoch === epoch) {
        const current = pending as T;
        hasPending = false;
        pending = undefined;
        await saveFn(current);
      }
    } finally {
      if (runEpoch === epoch) {
        hasPending = false;
        pending = undefined;
        inFlight = false;
        drainPromise = null;
      }
    }
  };

  return {
    enqueue(item: T): Promise<void> {
      pending = item;
      hasPending = true;
      if (!inFlight) {
        inFlight = true;
        drainPromise = drain(epoch);
      }
      return drainPromise ?? Promise.resolve();
    },
    isBusy(): boolean {
      return inFlight;
    },
    clear(): void {
      epoch += 1;
      hasPending = false;
      pending = undefined;
      inFlight = false;
      drainPromise = null;
    },
  };
}
