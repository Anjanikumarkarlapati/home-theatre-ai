/**
 * Explicit offline-vs-online degraded-mode state machine.
 *
 * Modes:
 * - LOCAL_ONLY: Default on GitHub Pages & APK until user opts in to Neon sync (0 network calls).
 * - ONLINE_DEGRADED: Sync opted in, but backend is unreachable, unauthenticated, or failing.
 * - ONLINE_SYNCED: Sync opted in, backend authenticated & healthy.
 */

export type SyncMode = "LOCAL_ONLY" | "ONLINE_DEGRADED" | "ONLINE_SYNCED";

export interface SyncState {
  mode: SyncMode;
  optInEnabled: boolean;
  lastSyncedAt: number | null;
  pendingCount: number;
  lastError: string | null;
}

export type SyncEvent =
  | { type: "OPT_IN_CHANGED"; enabled: boolean }
  | { type: "SYNC_SUCCEEDED"; syncedAt: number; pendingCount?: number }
  | { type: "SYNC_FAILED"; error: string; pendingCount?: number }
  | { type: "QUEUE_UPDATED"; pendingCount: number }
  | { type: "AUTH_LOST" };

const SYNC_OPT_IN_KEY = "ht_sync_opt_in_v1";

export function loadSyncOptIn(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SYNC_OPT_IN_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveSyncOptIn(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SYNC_OPT_IN_KEY, enabled ? "true" : "false");
  } catch {
    // ignore storage errors
  }
}

export function createInitialSyncState(
  optInEnabled: boolean = loadSyncOptIn(),
  pendingCount: number = 0
): SyncState {
  return {
    mode: optInEnabled ? "ONLINE_DEGRADED" : "LOCAL_ONLY",
    optInEnabled,
    lastSyncedAt: null,
    pendingCount,
    lastError: null,
  };
}

export function transitionSyncMode(state: SyncState, event: SyncEvent): SyncState {
  switch (event.type) {
    case "OPT_IN_CHANGED": {
      if (!event.enabled) {
        return {
          ...state,
          optInEnabled: false,
          mode: "LOCAL_ONLY",
          lastError: null,
        };
      }
      return {
        ...state,
        optInEnabled: true,
        mode: state.mode === "ONLINE_SYNCED" ? "ONLINE_SYNCED" : "ONLINE_DEGRADED",
        lastError: null,
      };
    }
    case "SYNC_SUCCEEDED": {
      if (!state.optInEnabled) {
        return { ...state, mode: "LOCAL_ONLY" };
      }
      return {
        ...state,
        mode: "ONLINE_SYNCED",
        lastSyncedAt: event.syncedAt,
        pendingCount: event.pendingCount ?? 0,
        lastError: null,
      };
    }
    case "SYNC_FAILED": {
      if (!state.optInEnabled) {
        return { ...state, mode: "LOCAL_ONLY", lastError: null };
      }
      return {
        ...state,
        mode: "ONLINE_DEGRADED",
        pendingCount: event.pendingCount ?? state.pendingCount,
        lastError: event.error,
      };
    }
    case "AUTH_LOST": {
      if (!state.optInEnabled) {
        return { ...state, mode: "LOCAL_ONLY" };
      }
      return {
        ...state,
        mode: "ONLINE_DEGRADED",
        lastError: "Session expired — sign in to resume sync.",
      };
    }
    case "QUEUE_UPDATED": {
      return {
        ...state,
        pendingCount: Math.max(0, event.pendingCount),
      };
    }
    default:
      return state;
  }
}
