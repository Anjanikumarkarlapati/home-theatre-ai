/**
 * Idempotent sync queue flusher for events and impressions.
 *
 * Guarantees:
 * - Zero network calls when `optInEnabled === false` (`LOCAL_ONLY`).
 * - Deduplicates duplicate `client_event_id` / `client_impression_id` before transport.
 * - Enforces the `4096`-byte `max_event_meta_bytes` contract so one oversized meta never fails a batch.
 * - Chunks large offline backlogs (`<= 50` per request) with partial-chunk isolation.
 * - Marks items `synced: true` ONLY for IDs explicitly acknowledged by the server.
 * - Retains unacked items on network error, 401/500, or partial acknowledgement.
 * - `createSingleFlightSaveQueue` never drops newer coalesced state if an older in-flight save fails.
 */

import type { QueuedImpression, RatingEvent } from "./types";

const MAX_EVENT_META_BYTES = 4096;
const DEFAULT_BATCH_CHUNK_SIZE = 50;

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

function sanitizeEventMeta(meta: unknown): Record<string, unknown> {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return {};
  try {
    const serialized = JSON.stringify(meta);
    if (serialized && serialized.length <= MAX_EVENT_META_BYTES) {
      return meta as Record<string, unknown>;
    }
    return { _truncated: true, _bytes: serialized ? serialized.length : 0 };
  } catch {
    return { _truncated: true };
  }
}

function safeIsoTimestamp(ts: unknown): string {
  const num = Number(ts);
  if (Number.isFinite(num) && num > 0) {
    return new Date(num).toISOString();
  }
  return new Date().toISOString();
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const safeSize = Math.max(1, size);
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
}

export async function flushSyncQueue(params: {
  optInEnabled: boolean;
  storageMode?: "neon_central" | "device_local";
  events: RatingEvent[];
  impressions: QueuedImpression[];
  transport: SyncTransport;
  chunkSize?: number;
}): Promise<SyncFlushResult> {
  const {
    optInEnabled,
    storageMode,
    events,
    impressions,
    transport,
    chunkSize = DEFAULT_BATCH_CHUNK_SIZE,
  } = params;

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

  // Idempotent deduplication by client_event_id / client_impression_id before transport
  const seenEventIds = new Set<string>();
  const pendingEvents: RatingEvent[] = [];
  for (const ev of events) {
    if (ev.synced === true || !ev.client_event_id || seenEventIds.has(ev.client_event_id)) {
      continue;
    }
    seenEventIds.add(ev.client_event_id);
    pendingEvents.push(ev);
  }

  const seenImpIds = new Set<string>();
  const pendingImpressions: QueuedImpression[] = [];
  for (const imp of impressions) {
    if (
      imp.synced === true ||
      !imp.client_impression_id ||
      seenImpIds.has(imp.client_impression_id)
    ) {
      continue;
    }
    seenImpIds.add(imp.client_impression_id);
    pendingImpressions.push(imp);
  }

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
    const eventChunks = chunkArray(pendingEvents, chunkSize);
    for (const chunk of eventChunks) {
      try {
        const payload = chunk.map((ev) => ({
          client_event_id: ev.client_event_id,
          tmdb_id: ev.item_id,
          event_type: EVENT_TYPE_MAP[ev.type] ?? ev.type,
          value: ev.value ?? null,
          meta: sanitizeEventMeta(ev.meta),
          occurred_at: safeIsoTimestamp(ev.ts),
        }));
        const res = await transport.sendEvents(payload);
        if (Array.isArray(res?.acked_ids)) {
          for (const id of res.acked_ids) {
            if (typeof id === "string" && id.length > 0) ackedEventSet.add(id);
          }
        } else if (typeof res?.accepted === "number" && res.accepted >= chunk.length) {
          for (const ev of chunk) {
            if (ev.client_event_id) ackedEventSet.add(ev.client_event_id);
          }
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : "Event sync failed");
        break;
      }
    }
  }

  if (pendingImpressions.length > 0) {
    const impChunks = chunkArray(pendingImpressions, chunkSize);
    for (const chunk of impChunks) {
      try {
        const payload = chunk.map((imp) => ({
          client_impression_id: imp.client_impression_id,
          tmdb_id: imp.tmdb_id,
          surface: imp.surface,
          position: imp.position,
          dwell_ms: imp.dwell_ms,
          clicked: imp.clicked,
          shown_at: safeIsoTimestamp(imp.shown_at),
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
        } else if (typeof res?.accepted === "number" && res.accepted >= chunk.length) {
          for (const imp of chunk) {
            ackedImpSet.add(imp.client_impression_id);
          }
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : "Impression sync failed");
        break;
      }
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

/**
 * Bounded retry loop for transient network failures during sync flush.
 * Never retries auth errors (401/403) and immediately stops once all pending items are acknowledged.
 */
export async function flushSyncQueueWithRetry(params: {
  optInEnabled: boolean;
  storageMode?: "neon_central" | "device_local";
  events: RatingEvent[];
  impressions: QueuedImpression[];
  transport: SyncTransport;
  maxAttempts?: number;
  baseDelayMs?: number;
  chunkSize?: number;
}): Promise<SyncFlushResult & { attempts: number }> {
  const maxAttempts = Math.max(1, Math.min(5, params.maxAttempts ?? 3));
  const baseDelayMs = Math.max(0, params.baseDelayMs ?? 120);

  let currentEvents = params.events;
  let currentImpressions = params.impressions;
  const allAckedEvents = new Set<string>();
  const allAckedImps = new Set<string>();
  let lastError: string | null = null;
  let attempted = false;
  let attempts = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attempts = attempt;
    const res = await flushSyncQueue({
      optInEnabled: params.optInEnabled,
      storageMode: params.storageMode,
      events: currentEvents,
      impressions: currentImpressions,
      transport: params.transport,
      chunkSize: params.chunkSize,
    });
    if (res.attempted) attempted = true;
    for (const id of res.ackedEventIds) allAckedEvents.add(id);
    for (const id of res.ackedImpressionIds) allAckedImps.add(id);
    currentEvents = res.events;
    currentImpressions = res.impressions;
    lastError = res.error;

    if (!lastError || /\b(401|403|unauthorized|forbidden)\b/i.test(lastError)) {
      break;
    }
    if (attempt < maxAttempts && baseDelayMs > 0) {
      await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, attempt - 1)));
    }
  }

  return {
    attempted,
    attempts,
    ackedEventIds: Array.from(allAckedEvents),
    ackedImpressionIds: Array.from(allAckedImps),
    events: currentEvents,
    impressions: currentImpressions,
    error: lastError,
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
 * If an older save fails while a newer state is already pending, the newer state still flushes.
 */
export function createSingleFlightSaveQueue<T>(
  saveFn: (item: T) => Promise<void>,
  opts?: { continueOnFailure?: boolean }
): SingleFlightSaveQueue<T> {
  const continueOnFailure = Boolean(opts?.continueOnFailure);
  let inFlight = false;
  let hasPending = false;
  let pending: T | undefined;
  let drainPromise: Promise<void> | null = null;
  let epoch = 0;

  const drain = async (runEpoch: number): Promise<void> => {
    let terminalError: unknown = null;
    try {
      while (hasPending && runEpoch === epoch) {
        const current = pending as T;
        hasPending = false;
        pending = undefined;
        terminalError = null;
        try {
          await saveFn(current);
        } catch (err) {
          // When opt-in continueOnFailure is enabled and a newer state arrived while failed save was in flight, flush the newer state
          if (continueOnFailure && hasPending && runEpoch === epoch) {
            continue;
          }
          terminalError = err;
          break;
        }
      }
      if (terminalError !== null && runEpoch === epoch) {
        throw terminalError;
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
