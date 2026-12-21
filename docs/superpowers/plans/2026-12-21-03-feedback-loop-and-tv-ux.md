# Plan 03: Feedback Loop, Sync State Machine & TV UX

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace dead-wired telemetry and accidental D-pad feedback poisoning with an opt-in offline-first sync state machine, unsynced-preserving ring buffer, dwell-gated impression tracking, inline undoable card dismissal, Continue Watching parity in `web/`, and a director/franchise fatigue cap.

**Architecture:** All client state defaults to `LOCAL_ONLY` with explicit opt-in consent before any behavioral telemetry leaves the device. Failed HTTP flushes retain only unacknowledged `client_event_id` / `client_impression_id` entries so zero events are lost. Rapid TV D-pad navigation is debounced (`400ms` preview / `1500ms` dwell) before firing an impression, and `calibratedMmr` enforces `<= 2` titles per director per rail.

**Tech Stack:** Next.js 15 + React 19 + TypeScript + Vitest (`web/`), legacy `generate_feed.py` / `index.html` parity hook, Playwright UI suite (`tests/`).

**Spec:** `docs/superpowers/specs/2026-12-21-system-design-architecture.md`

## Global Constraints

- Depends on Plan 01 (`shared/recsys_contract.json`, `RECSYS_CONTRACT`, updated `web/lib/apiClient.ts` with `credentials: "include"` + `X-Requested-With: HomeTheatreAI` + `postImpressionsBatch`) and Plan 02 (`/api/v1/auth/*` access token + `impressions.client_impression_id` uniqueness).
- `local_event_ring_capacity`: `2000` (soft target; evict oldest synced first), hard cap `5000`.
- `dwell_impression_ms`: `1500`; `preview_debounce_ms`: `400`.
- `director_fatigue_cap_per_rail`: `2`.
- Default sync mode: `LOCAL_ONLY` (0 outbound `/api/v1/events*` or `/api/v1/impressions*` calls until user opts in).
- No GPU-heavy `backdrop-filter: blur` on TV cards; touch/TV controls `>= 44px`.
- Respect `prefers-reduced-motion: reduce`.

## Review Focus

1. **D-pad pass-through poisoning**: Rapidly focusing 15 TV cards for `<= 300ms` each emits `0` impressions; focusing 1 card for `>= 1500ms` emits exactly `1` impression with a stable `client_impression_id`.
2. **Partial flush failure & retry safety**: When `POST /api/v1/events/batch` fails (`500` / network error) or only acknowledges a subset of IDs, unacknowledged events stay queued in `localStorage` and are retried with identical `client_event_id`.
3. **Ring-buffer pressure past 2000 events**: With `1800` synced + `300` unsynced events, eviction drops oldest **synced** entries first so all `300` unsynced events survive; at hard cap `5000` (all unsynced), oldest entries are pruned cleanly and a warning counter increments.
4. **Undo within 5s after inline Dismiss**: Clicking "Not Interested" hides the card immediately and logs `dismiss`; clicking "Undo" within `5000ms` restores the card, removes it from `ignored`/`dislikes`, and records an `unignore` event without losing scroll/focus.
5. **Director cap exhaustion**: When a rail of 6 movies has 4 films by the same director (plus 2 others), `calibratedMmr` returns at most `2` films by that director (relaxing only if the remaining pool has zero other directors).

---

### Task 1: Sync State Machine & Opt-In Cloud Sync Toggle

**Files:**
- Create: `web/lib/syncStateMachine.ts`
- Modify: `web/components/PlusProfileModal.tsx:31,136-255`
- Test: `web/__tests__/syncAndImpressions.test.ts` (new)

**Interfaces:**
- Consumes: `RECSYS_CONTRACT` (`web/lib/recsysContract.ts`), `postEventsBatch` / `postImpressionsBatch` (`web/lib/apiClient.ts`).
- Produces:
  - `export type SyncMode = "LOCAL_ONLY" | "ONLINE_DEGRADED" | "ONLINE_SYNCED";`
  - `export interface SyncState { mode: SyncMode; optInEnabled: boolean; lastSyncedAt: number | null; lastError: string | null; pendingCount: number; }`
  - `transitionSyncMode(state: SyncState, event: { type: "OPT_IN" | "OPT_OUT" | "API_OK" | "API_FAIL" | "AUTH_EXPIRED" | "QUEUE_CHANGED"; pendingCount?: number; error?: string; nowMs?: number }): SyncState`
  - Opt-in "Sync to Neon" toggle in `PlusProfileModal.tsx` Security tab (default `false` -> `LOCAL_ONLY`), persisted per profile in `localStorage`.

- [ ] **Step 1: Write the failing Vitest tests**

In `web/__tests__/syncAndImpressions.test.ts`:
- Assert initial state is `{ mode: "LOCAL_ONLY", optInEnabled: false, pendingCount: 0 }`.
- Assert `OPT_IN` with `API_OK` transitions `LOCAL_ONLY -> ONLINE_SYNCED`.
- Assert `API_FAIL` or `AUTH_EXPIRED` while opted in transitions `ONLINE_SYNCED -> ONLINE_DEGRADED` without clearing `optInEnabled`.
- Assert `OPT_OUT` from any state immediately returns `LOCAL_ONLY` with `optInEnabled: false`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix web test -- syncAndImpressions`
Expected: FAIL — `syncStateMachine.ts` does not exist.

- [ ] **Step 3: Implement `web/lib/syncStateMachine.ts` and add opt-in toggle in `PlusProfileModal.tsx`**

Implement pure reducer `transitionSyncMode` plus `loadSyncOptIn(profileId: string): boolean` and `saveSyncOptIn(profileId: string, enabled: boolean): void`. Render a `>= 44px` accessible toggle (`role="switch"`, `aria-checked`) in `PlusProfileModal.tsx` displaying current `SyncMode` badge and clear copy: "Off by default — ratings stay on this device."

- [ ] **Step 4: Run tests and typecheck to verify they pass**

Run: `npm --prefix web run typecheck; npm --prefix web test -- syncAndImpressions`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/lib/syncStateMachine.ts web/components/PlusProfileModal.tsx web/__tests__/syncAndImpressions.test.ts
git commit -m "feat(web): add SyncMode state machine and opt-in Neon sync toggle"
```

---

### Task 2: Unsynced-Preserving Ring Buffer & Partial-Flush Sync Queue

**Files:**
- Modify: `web/lib/types.ts:89-94,107-118`
- Modify: `web/lib/profileStore.ts:239-297`
- Create: `web/lib/syncQueue.ts`
- Modify: `generate_feed.py` (wire `SyncAdapter.flush()` caller on explicit opt-in & online recovery; rebuild `index.html` only during execution phase)
- Test: `web/__tests__/syncAndImpressions.test.ts`

**Interfaces:**
- Consumes: `RECSYS_CONTRACT.local_event_ring_capacity` (`2000`), `RECSYS_CONTRACT.local_event_ring_hard_cap` (`5000`), `postEventsBatch` / `postImpressionsBatch` (`web/lib/apiClient.ts`), `SyncMode` (`web/lib/syncStateMachine.ts`).
- Produces:
  - Updated `RatingEvent` with `client_event_id: string`, `synced?: boolean`, `type` including `"dismiss" | "ott_launch" | "search" | "skip"`.
  - `appendEventWithRingCap(events: RatingEvent[], next: RatingEvent, softCap?: number, hardCap?: number): { events: RatingEvent[]; droppedUnsynced: number }` (replaces `.slice(-499)`!).
  - `flushSyncQueue(opts: { profileId: string; optInEnabled: boolean; accessToken?: string; events: RatingEvent[]; impressions: QueuedImpression[] }): Promise<{ status: "skipped_local_only" | "empty" | "synced" | "partial" | "error"; ackedEventIds: string[]; ackedImpressionIds: string[] }>`.
  - `index.html` template hook in `generate_feed.py` wiring `window.SyncAdapter.flush()` when `window.HT_NEON_CONFIG.optInSync === true` and `navigator.onLine`.

- [ ] **Step 1: Write the failing Vitest tests**

In `web/__tests__/syncAndImpressions.test.ts`:
- Push `1800` synced + `300` unsynced events through `appendEventWithRingCap(..., 2000, 5000)` -> assert total length `=== 2000`, all `300` unsynced preserved, `droppedUnsynced === 0`.
- Push `5050` unsynced events -> assert total length `=== 5000` and `droppedUnsynced === 50` (Review Focus #3).
- Mock `fetch` returning `500` -> `flushSyncQueue` returns `status: "error"`, `ackedEventIds: []` (nothing cleared).
- Mock `fetch` returning `200` with `{ acked_ids: ["e1"] }` for `["e1", "e2"]` -> `ackedEventIds: ["e1"]`, `"e2"` stays pending (Review Focus #2).
- Call `flushSyncQueue` with `optInEnabled: false` -> returns `status: "skipped_local_only"` and `fetch` is called `0` times.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix web test -- syncAndImpressions`
Expected: FAIL — `appendEventWithRingCap` and `syncQueue.ts` missing; `profileStore.ts` still uses `.slice(-499)`.

- [ ] **Step 3: Implement `appendEventWithRingCap` in `profileStore.ts`, create `web/lib/syncQueue.ts`, and wire opt-in `SyncAdapter.flush()` in `generate_feed.py`**

Generate `client_event_id` using `globalThis.crypto.randomUUID()` (fallback CSPRNG hex via `getRandomValues`). In `appendEventWithRingCap`, while `length > softCap`, remove oldest `synced === true` first; only if `length > hardCap` drop oldest unsynced and increment `droppedUnsynced`. In `syncQueue.ts`, never call `fetch` when `!optInEnabled`, and treat HTTP `200` without `acked_ids` as acknowledging the entire posted batch (matching current `backend/routers/events.py` response shape until `acked_ids` is returned).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm --prefix web run typecheck; npm --prefix web test -- syncAndImpressions`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/lib/types.ts web/lib/profileStore.ts web/lib/syncQueue.ts generate_feed.py web/__tests__/syncAndImpressions.test.ts
git commit -m "feat(sync): preserve unsynced events in ring buffer and add partial-flush sync queue"
```

---

### Task 3: Dwell-Gated Impression Tracker & Preview Debounce (Anti-D-Pad Poisoning)

**Files:**
- Create: `web/lib/impressionTracker.ts`
- Modify: `web/components/MovieCard.tsx:15-75`
- Modify: `web/app/page.tsx:241-255,330-355`
- Modify: `generate_feed.py` (wire `ImpressionLogger.log()`/`markClicked()` to dwell timer in legacy `index.html`)
- Test: `web/__tests__/syncAndImpressions.test.ts`

**Interfaces:**
- Consumes: `RECSYS_CONTRACT.dwell_impression_ms` (`1500`), `RECSYS_CONTRACT.preview_debounce_ms` (`400`), `SurfaceId` string.
- Produces:
  - `export interface QueuedImpression { client_impression_id: string; profile_id: string; surface: string; position: number; tmdb_id: number; score: number; model_version: string; is_explore: boolean; clicked: boolean; shown_at: string; synced?: boolean; }`
  - `createImpressionTracker(opts: { profileId: string; dwellMs?: number; debounceMs?: number; onEmit: (imp: QueuedImpression) => void; onPreview?: (tmdbId: number) => void })` returning `{ onFocusStart(tmdbId, surface, position, score, isExplore), onFocusEnd(tmdbId), onClick(tmdbId, surface), dispose() }`.
  - Session-level deduplication per `(surface, tmdb_id)` so re-focusing the same card does not spam duplicate impressions.

- [ ] **Step 1: Write the failing Vitest tests (fake timers)**

In `web/__tests__/syncAndImpressions.test.ts`:
- Use `vi.useFakeTimers()`. Call `onFocusStart` + `advanceTimersByTime(250)` + `onFocusEnd` across **15 distinct cards** -> assert `onEmit` called `0` times and `onPreview` called `0` times (Review Focus #1).
- Focus card #42 for `450ms` -> assert `onPreview(42)` called once, `onEmit` still `0`.
- Advance timer to `1500ms` -> assert `onEmit` called exactly once with `tmdb_id: 42`, `clicked: false`, and non-empty `client_impression_id`.
- Focus out and back onto card #42 for `2000ms` -> assert `onEmit` still called once (deduped).
- Call `onClick(42, "home")` -> assert emitted/queued impression marks `clicked: true`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix web test -- syncAndImpressions`
Expected: FAIL — `impressionTracker.ts` missing.

- [ ] **Step 3: Implement `web/lib/impressionTracker.ts` and wire into `MovieCard.tsx`, `web/app/page.tsx`, and `generate_feed.py`**

Wire `onFocus`/`onBlur` (and optional `onMouseEnter`/`onMouseLeave` on pointer devices) on `MovieCard.tsx` to the tracker passed from `web/app/page.tsx`. Cancel pending timers on `onFocusEnd` and `dispose()` so unmounts leak zero timers.

- [ ] **Step 4: Run tests and typecheck to verify they pass**

Run: `npm --prefix web run typecheck; npm --prefix web test -- syncAndImpressions`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/lib/impressionTracker.ts web/components/MovieCard.tsx web/app/page.tsx generate_feed.py web/__tests__/syncAndImpressions.test.ts
git commit -m "feat(telemetry): add dwell-gated impression tracker blocking TV D-pad pass-through noise"
```

---

### Task 4: Inline Undoable "Not Interested" Dismiss & Director Fatigue Cap

**Files:**
- Modify: `web/lib/tasteEngine.ts:194-231`
- Modify: `web/components/MovieCard.tsx:6-75`
- Modify: `web/components/TasteHomeShelf.tsx:16-112`
- Modify: `web/app/page.tsx:186-193,481-549`
- Test: `web/__tests__/libs.test.ts`

**Interfaces:**
- Consumes: `RECSYS_CONTRACT.director_fatigue_cap_per_rail` (`2`), `toggleProfileListId` (`web/lib/profileStore.ts`).
- Produces:
  - `calibratedMmr(candidates: Array<{ movie: Movie; score: number }>, limit?: number, opts?: { maxPerDirector?: number }): Movie[]` (enforces `<= maxPerDirector` per rail, relaxing only if remaining pool is exhausted — Review Focus #5).
  - `MovieCardProps.onDismiss?: (movie: Movie) => void` rendering a `>= 44px` accessible dismiss button (`aria-label="Not interested in <title>"`) without bubbling card click.
  - 5-second undo toast inside `web/app/page.tsx` restoring card and recording `unignore` on undo (Review Focus #4).

- [ ] **Step 1: Write the failing Vitest tests**

In `web/__tests__/libs.test.ts`:
- Construct 6 candidate movies: 4 by `"Dir A"` (scores `0.95..0.92`) and 2 by `"Dir B"` / `"Dir C"` (scores `0.80, 0.79`). Assert `calibratedMmr(cands, 4, { maxPerDirector: 2 })` returns **at most 2** `"Dir A"` movies and includes both `"Dir B"` and `"Dir C"`.
- Construct 4 candidate movies ALL by `"Dir A"` -> assert `calibratedMmr(cands, 4, { maxPerDirector: 2 })` relaxes cleanly and returns all 4 rather than dropping items.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix web test -- libs`
Expected: FAIL — `calibratedMmr` has no `maxPerDirector` option and returns 4 `"Dir A"` items.

- [ ] **Step 3: Implement director fatigue cap in `calibratedMmr`, inline dismiss button in `MovieCard.tsx`, and 5s undo toast in `web/app/page.tsx`**

Use `e.stopPropagation()` on the dismiss button so pressing dismiss does not open the detail modal. Store `{ movieId, timerId }` in React state for the 5s undo toast; clicking Undo cancels the timer and dispatches `toggleProfileListId(activeProfile, "ignored", movieId)` to restore the card cleanly.

- [ ] **Step 4: Run tests and typecheck to verify they pass**

Run: `npm --prefix web run typecheck; npm --prefix web test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/lib/tasteEngine.ts web/components/MovieCard.tsx web/components/TasteHomeShelf.tsx web/app/page.tsx web/__tests__/libs.test.ts
git commit -m "feat(recsys-ux): add inline undoable dismiss and director fatigue cap in calibratedMmr"
```

---

### Task 5: Continue Watching (`inProgress`) Shelf Parity in `web/`

**Files:**
- Modify: `web/lib/types.ts:107-118`
- Modify: `web/lib/profileStore.ts:19-32,125-136,208-297`
- Modify: `web/app/page.tsx:340-355,479-521`
- Test: `web/__tests__/libs.test.ts`

**Interfaces:**
- Consumes: `MovieRail` (`web/components/MovieRail.tsx`), `ProfileData`, `launchOttDeepLink` (`web/lib/tvBridge.ts`).
- Produces:
  - `export interface InProgressEntry { id: number; platform: string; ts: number; }`
  - `ProfileData.inProgress: InProgressEntry[]` (optional fallback `[]` for backwards compatibility).
  - `recordInProgress(profile: Profile, movieId: number, platform: string, nowMs?: number): Profile` (dedupes newest-first, appends `ott_launch` event, clears on `watch` / `ignore` / `dislike`).
  - `Continue Watching` `MovieRail` (`id="section-continue_watching"`, `railId="rail-continue_watching"`) rendered above `Just Added` only when non-empty, with honest subtitle `"Launched externally · not marked watched"`.

- [ ] **Step 1: Write the failing Vitest tests**

In `web/__tests__/libs.test.ts`:
- Assert `recordInProgress(profile, 10, "Netflix", 1000)` adds `{ id: 10, platform: "Netflix", ts: 1000 }` and emits event `type: "ott_launch"`.
- Assert re-launching movie `10` at `ts: 2000` moves it to index `0` without duplicating.
- Assert `toggleProfileListId(profile, "watched", 10)` and `toggleProfileListId(profile, "dislikes", 10)` remove `10` from `inProgress`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix web test -- libs`
Expected: FAIL — `recordInProgress` not exported.

- [ ] **Step 3: Implement `recordInProgress` in `profileStore.ts`, wire OTT launches in `MovieDetailModal` / `page.tsx`, and render the `Continue Watching` rail**

Filter out watched/ignored/disliked IDs from `inProgress` before rendering the rail so dismissed titles never linger.

- [ ] **Step 4: Run tests, typecheck, and build**

Run: `npm --prefix web run typecheck; npm --prefix web test; npm --prefix web run build`
Expected: PASS and static export builds cleanly to `web/out`.

- [ ] **Step 5: Commit**

```bash
git add web/lib/types.ts web/lib/profileStore.ts web/app/page.tsx web/components/MovieDetailModal.tsx web/__tests__/libs.test.ts
git commit -m "feat(web): add honest Continue Watching shelf backed by OTT launch history"
```

---

## Final Verification Gate (Plan 03)

Run after Tasks 1–5:
```powershell
npm --prefix web run typecheck
npm --prefix web test
npm --prefix web run build
```
Plus Playwright visual verification at `390x844` and `1280x800+`: zero console errors, `0` outbound `/api/v1/events*` requests while sync toggle is OFF, visible D-pad focus rings, inline dismiss + 5s undo toast, and Continue Watching rail rendering after launch.
