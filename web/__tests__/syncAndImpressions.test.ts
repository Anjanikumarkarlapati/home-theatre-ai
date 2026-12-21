import { describe, expect, it, vi } from "vitest";
import { createImpressionTracker } from "../lib/impressionTracker";
import {
  appendEventWithRingCap,
  createProfile,
  recordInProgress,
  toggleProfileListId,
} from "../lib/profileStore";
import { flushSyncQueue } from "../lib/syncQueue";
import { createInitialSyncState, transitionSyncMode } from "../lib/syncStateMachine";
import type { QueuedImpression, RatingEvent } from "../lib/types";

describe("syncStateMachine & syncQueue", () => {
  it("defaults to LOCAL_ONLY and fires 0 network calls when opt-in is disabled", async () => {
    const initial = createInitialSyncState(false, 1);
    expect(initial.mode).toBe("LOCAL_ONLY");

    const sendEvents = vi.fn();
    const sendImpressions = vi.fn();
    const events: RatingEvent[] = [
      { item_id: 10, type: "like", ts: 1000, client_event_id: "ev-1", synced: false },
    ];
    const impressions: QueuedImpression[] = [
      {
        client_impression_id: "imp-1",
        tmdb_id: 10,
        surface: "home",
        position: 0,
        dwell_ms: 1600,
        clicked: false,
        shown_at: 1000,
        synced: false,
      },
    ];

    const res = await flushSyncQueue({
      optInEnabled: false,
      events,
      impressions,
      transport: { sendEvents, sendImpressions },
    });

    expect(res.attempted).toBe(false);
    expect(sendEvents).not.toHaveBeenCalled();
    expect(sendImpressions).not.toHaveBeenCalled();
    expect(res.events[0].synced).toBe(false);
  });

  it("transitions across LOCAL_ONLY -> ONLINE_DEGRADED -> ONLINE_SYNCED and preserves unacked IDs", async () => {
    let state = createInitialSyncState(true, 2);
    expect(state.mode).toBe("ONLINE_DEGRADED");

    state = transitionSyncMode(state, { type: "SYNC_SUCCEEDED", syncedAt: 5000, pendingCount: 0 });
    expect(state.mode).toBe("ONLINE_SYNCED");

    state = transitionSyncMode(state, { type: "SYNC_FAILED", error: "503" });
    expect(state.mode).toBe("ONLINE_DEGRADED");

    const events: RatingEvent[] = [
      { item_id: 1, type: "like", ts: 1, client_event_id: "ev-ack", synced: false },
      { item_id: 2, type: "dismiss", ts: 2, client_event_id: "ev-keep", synced: false },
    ];
    const res = await flushSyncQueue({
      optInEnabled: true,
      events,
      impressions: [],
      transport: {
        sendEvents: async () => ({ acked_ids: ["ev-ack"] }),
        sendImpressions: async () => ({ acked_ids: [] }),
      },
    });

    expect(res.attempted).toBe(true);
    expect(res.events.find((e) => e.client_event_id === "ev-ack")?.synced).toBe(true);
    expect(res.events.find((e) => e.client_event_id === "ev-keep")?.synced).toBe(false);
  });

  it("evicts oldest synced events before unsynced ones in appendEventWithRingCap", () => {
    let list: RatingEvent[] = [];
    for (let i = 0; i < 6; i++) {
      const capped = appendEventWithRingCap(
        list,
        {
          item_id: i + 1,
          type: "like",
          ts: i + 1,
          client_event_id: `ev-${i + 1}`,
          synced: i < 3,
        },
        4,
        8
      );
      list = capped.events;
    }
    const unsynced = list.filter((e) => !e.synced);
    expect(unsynced.length).toBe(3);
    expect(list.length).toBeLessThanOrEqual(4);
  });

  it("tracks in-progress OTT launches and clears them when marked watched or ignored", () => {
    let p = createProfile("Viewer", null);
    p = recordInProgress(p, 555, "Netflix", 1000);
    expect((p.data.inProgress || []).map((x) => x.movie_id)).toEqual([555]);

    p = toggleProfileListId(p, "watched", 555);
    expect((p.data.inProgress || []).map((x) => x.movie_id)).toEqual([]);
  });
});

describe("impressionTracker", () => {
  it("debounces 400ms previews, gates 1500ms dwells, attributes clicks, and cleans up on dispose", () => {
    vi.useFakeTimers();
    try {
      let now = 1000;
      const previews: number[] = [];
      const recorded: QueuedImpression[] = [];

      const tracker = createImpressionTracker({
        previewDebounceMs: 400,
        dwellThresholdMs: 1500,
        now: () => now,
        onPreview: (e) => previews.push(e.tmdbId),
        onImpression: (imp) => recorded.push(imp),
      });

      // Fast TV D-pad pass-through (< 400ms) emits 0 previews and 0 impressions
      tracker.onFocusStart("home", 101, 0);
      now += 250;
      vi.advanceTimersByTime(250);
      tracker.onFocusEnd("home", 101);
      now += 2000;
      vi.advanceTimersByTime(2000);
      expect(previews).toEqual([]);
      expect(recorded).toEqual([]);

      // Sustained focus >= 1500ms emits 1 preview + 1 dwell impression
      tracker.onFocusStart("home", 202, 1);
      now += 400;
      vi.advanceTimersByTime(400);
      expect(previews).toEqual([202]);
      expect(recorded.length).toBe(0);

      now += 1100;
      vi.advanceTimersByTime(1100);
      expect(recorded.length).toBe(1);
      expect(recorded[0].tmdb_id).toBe(202);
      expect(recorded[0].clicked).toBe(false);

      // Click attributes the impression
      tracker.onClick("home", 202, 1);
      expect(recorded[recorded.length - 1].clicked).toBe(true);

      // Dispose clears pending timers so no impression leaks
      tracker.onFocusStart("home", 303, 2);
      tracker.dispose();
      now += 2000;
      vi.advanceTimersByTime(2000);
      expect(recorded.some((r) => r.tmdb_id === 303)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
