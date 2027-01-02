# Vercel, Neon, Cross-Device Sync & GitHub Actions Deployment Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix all verified cross-device sync failures, harden and apply Neon migration `020`, eliminate the recurring GitHub Actions CI/CD failures (`India OTT Feed Update #141-#164`), and deploy CineQ cleanly to Vercel Production, Neon Postgres, and GitHub Pages.

**Architecture:** CineQ serves its dynamic API and central persistence directly from Next.js App Router routes on Vercel (`https://home-theatre-ai.vercel.app`) backed by Neon PostgreSQL 17 (`winter-scene-97280118` / `br-tiny-forest-bivdwpkl`), while GitHub Pages (`https://anjanikumarkarlapati.github.io/home-theatre-ai/`) serves the static 10-foot Smart TV projection calling Vercel APIs cross-origin. Sync operates through three coordinated paths: authoritative/merge state (`GET/PUT /api/profile/state/`), idempotent event & impression batches (`POST /api/profile/events/` and `POST /api/profile/impressions/`), and cross-instance SSE revision push (`GET /api/profile/stream/`).

**Tech Stack:** Next.js 16.5 (App Router, TypeScript, Vitest), Neon PostgreSQL 17 (`@neondatabase/serverless`, `jose` JWKS), Vercel Production, Python 3.12 (`pytest`, `tools/neon_safe_migrate.py`), GitHub Actions.

**Spec:** [docs/SYSTEM_DESIGN.md](../../SYSTEM_DESIGN.md), [docs/DATABASE_DURABILITY_DESIGN.md](../../DATABASE_DURABILITY_DESIGN.md), and live audit evidence collected 2027-01-02 from Neon `br-tiny-forest-bivdwpkl`, Vercel `prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z`, and local repo at `2991762` + pending UI/RecSys fixes.

## Verified Root Causes (2027-01-02 Forensic Audit)

1. **Sync Queue Never Fires on Vercel (`web/app/page.tsx:1828`):** The `flushSyncQueueWithRetry` effect guards on `!isApiBaseConfigured()`. Because Vercel uses direct Next.js Neon routes (`NEXT_PUBLIC_API_BASE_URL` unset), `isApiBaseConfigured()` is always `false`, so queued events and impressions never flush.
2. **Watchlist Event Type Mismatch & Silent Drop (`web/lib/syncQueue.ts:131` vs `web/app/api/profile/events/route.ts:25` vs Neon `chk_user_events_event_type`):** `syncQueue.ts` maps `watchlist -> "watchlist_add"` and `unwatchlist -> "watchlist_remove"`, which matches Neon's `chk_user_events_event_type`, but `/api/profile/events/route.ts` `ALLOWED_EVENT_TYPES` only allows `"watchlist"` and `"unwatchlist"`. Every watchlist event is silently dropped (never ACKed -> stuck pending queue), while raw `"watchlist"` would fail Neon's CHECK constraint with HTTP `500`.
3. **Ignored `occurred_at` Timestamp (`web/app/api/profile/events/route.ts:127`):** `syncQueue.ts` sends `occurred_at`, whereas `events/route.ts` only reads `rec.ts ?? rec.created_at ?? nowMs`.
4. **Missing Direct-Neon Impressions Endpoint (`web/lib/apiClient.ts:648`):** `postImpressionsBatch` unconditionally posts to `${getApiBase()}/api/v1/impressions/batch`, which 404s on Vercel when FastAPI is not configured.
5. **Live Neon Missing Migration `020`:** `public.schema_migrations` on `br-tiny-forest-bivdwpkl` stops at `019` (`2026-12-30`). `profiles.sync_rev`, `tv_pair_sessions`, `profile_sync_deltas`, `profile_ott_connections`, and `remote_command_queue` do not exist in live Neon, and `020_ott_sync_tv_pair_and_deltas.sql` currently lacks `ENABLE/FORCE ROW LEVEL SECURITY`.
6. **GitHub Actions `India OTT Feed Update` Failures (`#141-#164`):** `.github/workflows/weekly-update.yml` uses a brittle 46-file `--ignore=` pytest block (every new test without backend deps breaks it), collides with `daily-new-this-week.yml` at `cron: "30 18 * * *"` on `git push origin main`, greps for rotating movie titles (`Definitely, Maybe`, `The Girl Next Door`) in `index.html`, and lacks retry around `generate_feed.py`.

## Global Constraints

- **Zero data loss on Neon:** All migrations must be additive, idempotent, audited via `tools/neon_safe_migrate.py --audit`, branch-drilled on an isolated Neon branch first, and recorded in `public.schema_migrations` with LF SHA-256.
- **Strict security invariants:** Enable and force PostgreSQL RLS on all client/API-exposed tables; 100% parameterized SQL; explicit CORS allowlist (`credentials: true` never paired with `*`); `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` on all auth/profile routes; `409 IDENTITY_MISMATCH` + cookie wipe on expected-identity mismatch; hard-block `^guest[-_]` IDs from central Neon storage.
- **Parity invariants:** `vercel.json` and `web/vercel.json` must remain byte-identical; `HT_STATIC_EXPORT=1` GitHub Pages build must cleanly restore all `web/app/api/**` routes; all GitHub Actions must remain pinned to 40-char commit SHAs with `persist-credentials: false`.
- **Never commit secrets or local scratch files:** Exclude `working.md`, `.env*`, and untracked local Colab scratch files unless explicitly requested.

## Review Focus

1. **Watchlist sync round-trip under Neon CHECK constraint:** Sending `watchlist` or `watchlist_add` from `syncQueue.ts` must normalize to `watchlist_add` / `watchlist_remove`, satisfy Neon `chk_user_events_event_type`, return `acked_ids`, and clear the pending counter to `0` (pinned in Task 1).
2. **Direct-Neon Vercel mode with no FastAPI (`NEXT_PUBLIC_API_BASE_URL` unset):** Both `postEventsBatch` and `postImpressionsBatch` must flush via `/api/profile/events/` and `/api/profile/impressions/` with auth headers and `X-Expected-*` identity guards, while `device_local` guests make zero network calls (pinned in Task 1).
3. **Cross-origin SSE auth recovery on Smart TV / GitHub Pages:** When `subscribeProfileSyncStream` receives `401` due to an expired short-lived token, it must attempt one fresh token fetch before stopping, and never spin in an infinite `401` retry loop (pinned in Task 1).
4. **Live Neon migration `020` RLS & zero-row-loss safety:** Applying `020` on an isolated Neon branch must preserve all existing rows (`profiles`, `profile_ratings`, `profile_movie_lists`, `user_events`, `catalog_movies`) and enforce `relrowsecurity = true` and `relforcerowsecurity = true` on all four new tables (pinned in Task 2).
5. **Concurrent midnight IST CI runs (`daily-new-this-week.yml` vs `weekly-update.yml`):** Schedules must not collide on `30 18 * * *`, and `weekly-update.yml` must only run pipeline-scoped tests so unrelated backend/UI test additions never break catalog updates (pinned in Task 3).

---

### Task 1: Fix End-to-End Event, Impression & SSE Profile Sync

**Files:**
- Modify: `web/app/api/profile/events/route.ts:24-135`
- Create: `web/app/api/profile/impressions/route.ts`
- Modify: `web/lib/apiClient.ts:320-415,620-665`
- Modify: `web/app/page.tsx:1765-1895`
- Test: `web/__tests__/profileSyncEndToEnd.test.ts`

**Interfaces:**
- Consumes: `resolveRequestGoogleIdentity`, `resolveRequestLocalIdentity`, `checkExpectedEmailGuard`, `checkExpectedLocalUserGuard` from `web/lib/server/googleSessionBridge.ts`; `flushSyncQueueWithRetry` from `web/lib/syncQueue.ts`.
- Produces:
  - `POST /api/profile/events/` accepting canonical `chk_user_events_event_type` values (`watchlist_add`, `watchlist_remove`, `undislike`, `profile_info_update`, plus legacy `watchlist`/`unwatchlist` normalized to `watchlist_add`/`watchlist_remove`) and parsing `occurred_at ?? ts ?? created_at`.
  - `POST /api/profile/impressions/` accepting `{ impressions: Array<...> }` (max 200, `ON CONFLICT (profile_id, client_impression_id) DO NOTHING`) returning `{ ok: true, acked_ids: string[], accepted: number }`.
  - `postImpressionsBatch(impressions, neonToken?)` direct-Neon fallback when `!getApiBase()`.
  - `subscribeProfileSyncStream({ sinceRev, token, refreshToken, onSyncUpdate, onConnected })` single-retry `401` token refresh.

- [ ] **Step 1: Write failing unit tests in `web/__tests__/profileSyncEndToEnd.test.ts`**

Create tests asserting:
1. `POST /api/profile/events/` accepts `event_type: "watchlist_add"` and `"watchlist_remove"` (and normalizes legacy `"watchlist"` -> `"watchlist_add"`), reads `occurred_at`, and returns their `client_event_id`s in `acked_ids`.
2. `POST /api/profile/events/` returns `401` when unauthenticated and `409 IDENTITY_MISMATCH` when `X-Expected-Profile-Email` mismatches.
3. `POST /api/profile/impressions/` returns `401` unauthenticated, `204` on allowed-origin `OPTIONS`, `403` on disallowed origin, and `200` with `acked_ids` on valid authenticated batch.
4. `subscribeProfileSyncStream` calls `refreshToken()` at most once on `401` and stops cleanly if the refreshed token also returns `401` (zero infinite loop).
5. `web/app/page.tsx` sync flush effect does not gate out direct-Neon Vercel mode with `!isApiBaseConfigured()` and still blocks `isGuest` / `storageMode === "device_local"`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix web run test -- --no-file-parallelism __tests__/profileSyncEndToEnd.test.ts`
Expected: FAIL (`watchlist_add` dropped, `/api/profile/impressions/route.ts` missing, `!isApiBaseConfigured()` gate present).

- [ ] **Step 3: Fix `web/app/api/profile/events/route.ts`**

Update `ALLOWED_EVENT_TYPES` to match Neon's `chk_user_events_event_type` (`rate`, `like`, `unlike`, `dislike`, `undislike`, `watch`, `unwatch`, `ignore`, `unignore`, `dismiss`, `watchlist_add`, `watchlist_remove`, `ott_launch`, `search`, `skip`, `movie_open`, `profile_info_update`), map legacy `"watchlist"` -> `"watchlist_add"` and `"unwatchlist"` -> `"watchlist_remove"` before validation, and parse `rec.occurred_at ?? rec.ts ?? rec.created_at ?? nowMs` (handling ISO strings as well as numeric s/ms timestamps).

- [ ] **Step 4: Create `web/app/api/profile/impressions/route.ts`**

Mirror `events/route.ts` security guards (`isAllowedOrigin`, `enforceDistributedRateLimit(..., "profile_impressions", 60, 60_000)`, Google + Local identity verification with `requireCsrfForCookie: true`, `409 IDENTITY_MISMATCH` + cookie wipe, `256 KiB` body cap, `MAX_IMPRESSIONS_PER_BATCH = 200`). Insert parameterized rows into `public.impressions` (`profile_id, client_impression_id, tmdb_id, surface, position, dwell_ms, clicked, shown_at, model_version`) with `ON CONFLICT (profile_id, client_impression_id) WHERE client_impression_id IS NOT NULL DO NOTHING`, returning `{ ok: true, acked_ids, accepted }` with `Cache-Control: no-store`.

- [ ] **Step 5: Update `web/lib/apiClient.ts` and `web/app/page.tsx`**

In `web/lib/apiClient.ts`:
- Add direct-Neon `/api/profile/impressions/` fallback in `postImpressionsBatch(impressions, neonToken?, expectedHeaders?)` when `!getApiBase()`, and forward optional expected-identity headers in `postEventsBatch` and `postImpressionsBatch`.
- Add optional `refreshToken?: () => Promise<string | null>` to `subscribeProfileSyncStream`; on first `401`, invoke `refreshToken()` once and retry if a different non-empty token is returned, otherwise set `stopped = true`.

In `web/app/page.tsx`:
- Remove `!isApiBaseConfigured()` from the `flushSyncQueueWithRetry` guard (require `isCentralSyncProfile(activeProfile) || isApiBaseConfigured()` while strictly blocking `isGuest || storageMode === "device_local"`).
- Fetch `token = await getNeonAuthToken()` inside the timer and pass `(evs) => postEventsBatch(evs, token)` and `(imps) => postImpressionsBatch(imps, token)` to `flushSyncQueueWithRetry`.
- Pass `refreshToken: () => getNeonAuthToken()` to `subscribeProfileSyncStream`.

- [ ] **Step 6: Verify tests and typecheck pass**

Run:
```bash
npm --prefix web run typecheck
npm --prefix web run test -- --no-file-parallelism __tests__/profileSyncEndToEnd.test.ts __tests__/syncAndImpressions.test.ts __tests__/stateSyncAndExclusionInvariants.test.ts __tests__/profileStateRoute.test.ts
```
Expected: `tsc --noEmit` exit `0`, all 4 Vitest suites PASS.

- [ ] **Step 7: Commit Task 1**

```bash
git add web/app/api/profile/events/route.ts web/app/api/profile/impressions/route.ts web/lib/apiClient.ts web/app/page.tsx web/__tests__/profileSyncEndToEnd.test.ts
git commit -m "fix(sync): enable direct-Neon event/impression flush, fix watchlist_add ACK & SSE token refresh"
```

---

### Task 2: Harden Migration `020` with RLS, Branch-Drill on Neon, and Apply Live

**Files:**
- Modify: `neon/migrations/020_ott_sync_tv_pair_and_deltas.sql`
- Test: `tests/test_db_durability.py`

**Interfaces:**
- Consumes: `tools/neon_safe_migrate.py --audit`, `neon_neon` MCP (`create_branch`, `run_sql`, `run_sql_transaction`, `delete_branch`) on project `winter-scene-97280118` / `main` branch `br-tiny-forest-bivdwpkl`.
- Produces: Live Neon `main` updated to migration `020` with `profiles.sync_rev`, `tv_pair_sessions`, `profile_sync_deltas`, `profile_ott_connections`, `remote_command_queue`, RLS enabled+forced, and SHA-256 recorded in `public.schema_migrations`.

- [ ] **Step 1: Add RLS hardening to `neon/migrations/020_ott_sync_tv_pair_and_deltas.sql`**

Append idempotent `ALTER TABLE ... ENABLE ROW LEVEL SECURITY; ALTER TABLE ... FORCE ROW LEVEL SECURITY;` and owner/service policies matching `neon/migrations/019_rls_indexes_and_audit_definer.sql` for `public.tv_pair_sessions`, `public.profile_sync_deltas`, `public.profile_ott_connections`, and `public.remote_command_queue`. Also verify `public.impressions` has unique index on `(profile_id, client_impression_id) WHERE client_impression_id IS NOT NULL` (add `CREATE UNIQUE INDEX IF NOT EXISTS` in `020` if absent in live Neon).

- [ ] **Step 2: Run static migration safety audit**

Run: `python tools/neon_safe_migrate.py --audit`
Expected: `0` destructive violations; `020_ott_sync_tv_pair_and_deltas.sql` passes cleanly.

- [ ] **Step 3: Branch-drill `020` on an isolated Neon branch**

Using `neon_neon` MCP:
1. Create temporary branch `test-mig-020` from `br-tiny-forest-bivdwpkl`.
2. Record pre-migration row counts on `test-mig-020` (`profiles`, `profile_ratings`, `profile_movie_lists`, `user_events`, `impressions`, `catalog_movies`).
3. Apply `020_ott_sync_tv_pair_and_deltas.sql` transactionally on `test-mig-020` and insert row `'020'` with exact LF SHA-256 into `public.schema_migrations`.
4. Verify:
   - Row counts unchanged (`0` rows lost).
   - `pg_class` reports `relrowsecurity = true` and `relforcerowsecurity = true` for all 4 new tables.
   - Rolled-back write test inserting a `watchlist_add` row into `public.user_events` and an impression row into `public.impressions` succeeds with `ON CONFLICT DO NOTHING`.

- [ ] **Step 4: Apply `020` to live Neon `main` (`br-tiny-forest-bivdwpkl`) after explicit user approval**

Apply the exact branch-drilled SQL atomically in one transaction on `br-tiny-forest-bivdwpkl`, verify `SELECT version, filename, applied_at FROM public.schema_migrations WHERE version = '020'` and zero row loss, then delete temporary branch `test-mig-020`.

- [ ] **Step 5: Commit migration `020` hardening**

```bash
git add neon/migrations/020_ott_sync_tv_pair_and_deltas.sql
git commit -m "chore(neon): enforce RLS and impressions uniqueness in migration 020"
```

---

### Task 3: Fix Recurring GitHub Actions CI/CD Failures (`weekly-update.yml` & Cron Collision)

**Files:**
- Modify: `.github/workflows/weekly-update.yml:16-140,320-345,450-470`
- Modify: `.github/workflows/daily-new-this-week.yml:125-155`
- Test: `tests/test_workflow_sha_pins.py`, `tests/test_daily_new_this_week_ci_cd.py`

**Interfaces:**
- Consumes: Existing SHA-pinned workflow hygiene rules in `.github/workflows/ci.yml` (`workflow-security` job).
- Produces: Non-colliding cron schedules (`daily-new-this-week.yml` owns 12:00 AM IST `30 18 * * *`; `weekly-update.yml` runs midday `30 6 * * *` and twice-weekly `0 1 * * 0,3` / monthly `0 6 1 * *`), explicit pipeline pytest allowlist, 3x retry on `generate_feed.py`, and rebase-retry push guard.

- [ ] **Step 1: Add regression assertions in `tests/test_daily_new_this_week_ci_cd.py`**

Add a test asserting:
1. `weekly-update.yml` and `daily-new-this-week.yml` do not share identical `cron: "30 18 * * *"` expressions.
2. `weekly-update.yml` does not contain brittle movie-title greps (`Definitely, Maybe`, `The Girl Next Door`).
3. `weekly-update.yml` uses an explicit pipeline test list rather than a 40+ `--ignore=` exclusion list.

- [ ] **Step 2: Run test to verify it fails**

Run: `python -m pytest tests/test_daily_new_this_week_ci_cd.py -v`
Expected: FAIL on the 3 new assertions.

- [ ] **Step 3: Update `.github/workflows/weekly-update.yml` and `.github/workflows/daily-new-this-week.yml`**

In `.github/workflows/weekly-update.yml`:
- Remove `cron: "30 18 * * *"` (owned by `daily-new-this-week.yml`); keep midday `30 6 * * *`, twice-weekly `0 1 * * 0,3`, and monthly `0 6 1 * *`.
- Replace the 46-line `--ignore=` pytest block with explicit pipeline unit tests (`tests/test_recommender.py tests/test_ott_platforms.py tests/test_new_this_week_pipeline.py tests/test_web_catalog_export.py tests/test_antihype_ci_gate.py`).
- Wrap `python generate_feed.py` in a 3-attempt retry loop with backoff (matching `daily-new-this-week.yml`).
- Remove `grep -q 'Definitely, Maybe' index.html` and `grep -q 'The Girl Next Door' index.html` from `Taste shelf gate`, keeping all structural DOM/function assertions.
- Add a 3-attempt `git pull --rebase --autostash origin main && git push origin main` loop in both `weekly-update.yml` and `daily-new-this-week.yml` so concurrent pushes never fail with non-fast-forward rejection.

- [ ] **Step 4: Run workflow & security tests**

Run: `python -m pytest tests/test_daily_new_this_week_ci_cd.py tests/test_workflow_sha_pins.py -v`
Expected: All tests PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add .github/workflows/weekly-update.yml .github/workflows/daily-new-this-week.yml tests/test_daily_new_this_week_ci_cd.py
git commit -m "fix(ci): eliminate midnight cron collision, brittle title greps & ignore-list drift in feed workflows"
```

---

### Task 4: Pre-Deploy Full Verification Gate (Local)

**Files:**
- Verify: `vercel.json`, `web/vercel.json`, all modified UI/RecSys/Sync files.

- [ ] **Step 1: Verify `vercel.json` / `web/vercel.json` parity & secret hygiene**

Run:
```powershell
(Get-FileHash vercel.json).Hash -eq (Get-FileHash web/vercel.json).Hash
git diff --cached -- . | Select-String -Pattern "AIza|ghp_|npg_|sk-|BEGIN PRIVATE KEY"
```
Expected: `True` and `0` secret matches.

- [ ] **Step 2: Run TypeScript check, full Web Vitest suite, and both Next.js builds**

Run:
```bash
npm --prefix web run typecheck
npm --prefix web run test -- --no-file-parallelism
npm --prefix web run build
```
And verify static export dry-run (`HT_STATIC_EXPORT=1 npm --prefix web run build`) restores all `web/app/api/**` routes cleanly afterward (`git status` shows zero deleted API routes).
Expected: All exit `0`.

- [ ] **Step 3: Run Python RecSys, Anti-Hype & CI verification suite**

Run:
```bash
python tools/eval_antihype_recsys.py --write-report
python tools/verify_daily_new_this_week.py
python -m pytest tests/test_antihype_ci_gate.py tests/test_recsys_eval.py tests/test_recsys_models.py tests/test_daily_new_this_week_ci_cd.py tests/test_workflow_sha_pins.py -q
```
Expected: All PASS, `ok: true`.

---

### Task 5: Production Deploy (GitHub + Vercel + GitHub Pages) & Live Sync Verification

**Files:**
- Update: `working.md` (local-only, never committed/pushed)

- [ ] **Step 1: Push verified commits to `origin/main` (after user confirmation)**

Verify `git status` excludes `working.md` and untracked local Colab scratch files, then push:
```bash
git push origin main
```

- [ ] **Step 2: Verify Vercel Production environment variables & deployment status**

Using `vercel-plugin_vercel` MCP (`list_deployments`, `filter_project_envs` — names only, never printing values):
- Confirm `DATABASE_URL`, `NEON_AUTH_URL`, `GEMINI_API_KEY_1`/`2`, `NVIDIA_API_KEY`, and `NEXT_PUBLIC_VERCEL_API_URL` are present in Production (and flag optional `UPSTASH_REDIS_REST_URL`/`TOKEN` if still unlinked).
- Wait for the new Production deployment on `https://home-theatre-ai.vercel.app` to reach `state: "READY"`.

- [ ] **Step 3: Run live production HTTP & CORS probes**

Verify against `https://home-theatre-ai.vercel.app`:
- `GET /` -> `200` (`CineQ`)
- `GET /api/health/cache/` -> `200` (`neonConfigured: true`, boolean-only)
- `GET /api/profile/state/` (unauth) -> `401`, `Cache-Control: no-store`
- `OPTIONS /api/profile/events/` & `OPTIONS /api/profile/impressions/` (allowed origin `https://anjanikumarkarlapati.github.io`) -> `204` + `Access-Control-Allow-Credentials: true`; evil origin -> `403`
- `POST /api/profile/events/` & `POST /api/profile/impressions/` (unauth) -> `401`
- `GET /api/profile/stream/` (unauth) -> `401`
- `GET /api/similar/?tmdbId=579974` -> `200`

- [ ] **Step 4: Run live end-to-end Sync verification & confirm GitHub Actions green**

1. Sign in on `https://home-theatre-ai.vercel.app` (and optionally open a second tab or `https://anjanikumarkarlapati.github.io/home-theatre-ai/`): toggle a movie into My List and rate a title -> confirm `POST /api/profile/events/` returns `200` with `acked_ids`, `PUT /api/profile/state/` increments `sync_rev`, `SyncStatusPill` shows `0` pending, and the second tab receives `sync_update` via `/api/profile/stream/` and reflects the change.
2. Confirm GitHub Actions workflows (`CI (unit)`, `Deploy Next.js to GitHub Pages`, `CD (live smoke)`, and manual dispatch of `India OTT Feed Update`) complete `success`.
3. Record deployed SHAs, Vercel deployment ID, Neon migration `020` status, and live probe outcomes in local `working.md`.
