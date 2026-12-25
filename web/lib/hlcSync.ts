/**
 * Hybrid Logical Clock (HLC) + Last-Write-Wins Element Set (LWW-Element-Set) CRDT.
 *
 * Implements deterministic multi-device state merging across phone, laptop, tablet, and Smart TV
 * (per docs/DEEP_RESEARCH_AND_ROADMAP.md §1.4) with zero lost offline toggles and safe clock skew handling.
 */

export interface HlcTimestamp {
  wallMs: number;
  counter: number;
  deviceId: string;
}

export interface LwwElementSet {
  addSet: Record<string, HlcTimestamp>;
  removeSet: Record<string, HlcTimestamp>;
}

export function compareHlc(a: HlcTimestamp, b: HlcTimestamp): number {
  if (a.wallMs !== b.wallMs) return a.wallMs - b.wallMs;
  if (a.counter !== b.counter) return a.counter - b.counter;
  if (a.deviceId === b.deviceId) return 0;
  return a.deviceId < b.deviceId ? -1 : 1;
}

export function tickHlc(prev: HlcTimestamp | null, deviceId: string, nowMs = Date.now()): HlcTimestamp {
  const safePrevWall = prev ? prev.wallMs : 0;
  const safePrevCounter = prev ? prev.counter : 0;
  if (nowMs > safePrevWall) {
    return { wallMs: nowMs, counter: 0, deviceId };
  }
  return { wallMs: safePrevWall, counter: safePrevCounter + 1, deviceId };
}

export function receiveHlc(
  local: HlcTimestamp | null,
  remote: HlcTimestamp,
  deviceId: string,
  nowMs = Date.now()
): HlcTimestamp {
  const localWall = local ? local.wallMs : 0;
  const localCounter = local ? local.counter : 0;
  const maxWall = Math.max(nowMs, localWall, remote.wallMs);

  let nextCounter = 0;
  if (maxWall === localWall && maxWall === remote.wallMs) {
    nextCounter = Math.max(localCounter, remote.counter) + 1;
  } else if (maxWall === localWall) {
    nextCounter = localCounter + 1;
  } else if (maxWall === remote.wallMs) {
    nextCounter = remote.counter + 1;
  }

  return { wallMs: maxWall, counter: nextCounter, deviceId };
}

export function createLwwSet(initialIds: number[] = [], deviceId = "local", nowMs = Date.now()): LwwElementSet {
  const addSet: Record<string, HlcTimestamp> = {};
  let clock: HlcTimestamp | null = null;
  for (const id of initialIds) {
    clock = tickHlc(clock, deviceId, nowMs);
    addSet[String(id)] = clock;
  }
  return { addSet, removeSet: {} };
}

function maxEntry(a: HlcTimestamp | undefined, b: HlcTimestamp | undefined): HlcTimestamp | undefined {
  if (!a) return b;
  if (!b) return a;
  return compareHlc(a, b) >= 0 ? a : b;
}

export function lwwAdd(set: LwwElementSet, itemId: number, ts: HlcTimestamp): LwwElementSet {
  const key = String(itemId);
  return {
    addSet: { ...set.addSet, [key]: maxEntry(set.addSet[key], ts)! },
    removeSet: { ...set.removeSet },
  };
}

export function lwwRemove(set: LwwElementSet, itemId: number, ts: HlcTimestamp): LwwElementSet {
  const key = String(itemId);
  return {
    addSet: { ...set.addSet },
    removeSet: { ...set.removeSet, [key]: maxEntry(set.removeSet[key], ts)! },
  };
}

export function lwwHas(set: LwwElementSet, itemId: number): boolean {
  const key = String(itemId);
  const added = set.addSet[key];
  if (!added) return false;
  const removed = set.removeSet[key];
  if (!removed) return true;
  return compareHlc(added, removed) > 0;
}

export function lwwValues(set: LwwElementSet): number[] {
  const ids: number[] = [];
  for (const key of Object.keys(set.addSet)) {
    const id = Number(key);
    if (Number.isInteger(id) && id > 0 && lwwHas(set, id)) {
      ids.push(id);
    }
  }
  return ids.sort((a, b) => a - b);
}

export function mergeLwwSets(a: LwwElementSet, b: LwwElementSet): LwwElementSet {
  const addSet: Record<string, HlcTimestamp> = {};
  const removeSet: Record<string, HlcTimestamp> = {};

  for (const key of new Set([...Object.keys(a.addSet), ...Object.keys(b.addSet)])) {
    const winner = maxEntry(a.addSet[key], b.addSet[key]);
    if (winner) addSet[key] = winner;
  }
  for (const key of new Set([...Object.keys(a.removeSet), ...Object.keys(b.removeSet)])) {
    const winner = maxEntry(a.removeSet[key], b.removeSet[key]);
    if (winner) removeSet[key] = winner;
  }
  return { addSet, removeSet };
}

export interface WatchlistCrdtState {
  set: LwwElementSet;
  clock: HlcTimestamp | null;
}

const HLC_STORAGE_PREFIX = "ht_hlc_watchlist_v1_";

export function loadWatchlistCrdt(
  profileId: string,
  seedIds: number[],
  deviceId: string
): WatchlistCrdtState {
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(`${HLC_STORAGE_PREFIX}${profileId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<WatchlistCrdtState>;
        if (parsed && parsed.set && parsed.set.addSet && parsed.set.removeSet) {
          return {
            set: parsed.set,
            clock: parsed.clock || null,
          };
        }
      }
    } catch {
      // Fall back to fresh CRDT seeded from current watchlist
    }
  }
  const set = createLwwSet(seedIds, deviceId);
  const entries = Object.values(set.addSet);
  const clock = entries.length > 0 ? entries[entries.length - 1] : null;
  return { set, clock };
}

export function saveWatchlistCrdt(profileId: string, state: WatchlistCrdtState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${HLC_STORAGE_PREFIX}${profileId}`, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

export function applyWatchlistCrdtOp(
  state: WatchlistCrdtState,
  movieId: number,
  present: boolean,
  deviceId: string,
  nowMs = Date.now()
): WatchlistCrdtState {
  const nextClock = tickHlc(state.clock, deviceId, nowMs);
  const nextSet = present
    ? lwwAdd(state.set, movieId, nextClock)
    : lwwRemove(state.set, movieId, nextClock);
  return { set: nextSet, clock: nextClock };
}

export function mergeWatchlistCrdtStates(
  local: WatchlistCrdtState,
  remote: WatchlistCrdtState,
  deviceId: string,
  nowMs = Date.now()
): WatchlistCrdtState {
  const mergedSet = mergeLwwSets(local.set, remote.set);
  const nextClock = remote.clock
    ? receiveHlc(local.clock, remote.clock, deviceId, nowMs)
    : local.clock;
  return { set: mergedSet, clock: nextClock };
}

/**
 * Conflict-free LWW per-movie rating merge using per-item timestamps.
 */
export function mergeRatingsWithHlc(
  localRatings: Record<string, number>,
  localRatingTs: Record<string, number>,
  remoteRatings: Record<string, number>,
  remoteRatingTs: Record<string, number>
): { ratings: Record<string, number>; ratingTs: Record<string, number> } {
  const ratings: Record<string, number> = {};
  const ratingTs: Record<string, number> = {};
  const keys = new Set([
    ...Object.keys(localRatings || {}),
    ...Object.keys(remoteRatings || {}),
  ]);
  for (const k of keys) {
    const lVal = localRatings?.[k];
    const rVal = remoteRatings?.[k];
    const lTs = Number(localRatingTs?.[k] || 0);
    const rTs = Number(remoteRatingTs?.[k] || 0);
    if (lVal !== undefined && rVal === undefined) {
      ratings[k] = lVal;
      if (lTs > 0) ratingTs[k] = lTs;
    } else if (rVal !== undefined && lVal === undefined) {
      ratings[k] = rVal;
      if (rTs > 0) ratingTs[k] = rTs;
    } else if (lVal !== undefined && rVal !== undefined) {
      if (rTs > lTs) {
        ratings[k] = rVal;
        if (rTs > 0) ratingTs[k] = rTs;
      } else {
        ratings[k] = lVal;
        if (lTs > 0) ratingTs[k] = lTs;
      }
    }
  }
  return { ratings, ratingTs };
}
