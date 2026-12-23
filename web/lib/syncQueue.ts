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
    try {
      const payload = pendingEvents.map((ev) => ({
        client_event_id: ev.client_event_id,
        tmdb_id: ev.item_id,
        event_type: ev.type,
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
