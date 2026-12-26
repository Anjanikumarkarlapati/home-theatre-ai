# Database Durability & Zero-Data-Loss Design

User ratings, watchlists, likes, dislikes, watched history, custom items, and pending shares MUST survive every code change, rebuild, redeploy, and failed migration.

> **Neon Free Plan Note:** `winter-scene-97280118` (`main` / `br-tiny-forest-bivdwpkl`) currently has `history_retention_seconds = 21600` (**6 hours** of PITR rollback history). The layers below extend recoverability permanently beyond that 6-hour window.

## Defense-in-Depth Architecture

```mermaid
flowchart TD
    Dev["Local / Dev Work"] --> Branch["Neon Dev Branch (never main)"]
    Branch --> SafeMig["tools/neon_safe_migrate.py (--audit / --dry-run)"]
    SafeMig --> Ledger["public.schema_migrations (SHA-256 ledger)"]
    App["Web / TV / FastAPI Clients"] --> Queue["Single-Flight Save Queue + CRDT Tombstones"]
    Queue --> WipeGuard["Server Mass-Wipe Circuit Breaker (HTTP 409 on >=3 -> 0)"]
    WipeGuard --> Tables["Live User Tables (profile_ratings, profile_movie_lists, ...)"]
    Tables --> Audit["BEFORE UPDATE/DELETE Trigger -> public.profile_state_audit_log"]
    Tables --> Guard["ht_guard_google_profile_delete (blocks accidental CASCADE wipe)"]
    Tables --> Backup["tools/backup_postgres_s3.sh (off-Neon encrypted dump)"]
```

## Five Protection Layers

| Layer | Mechanism | What It Stops |
|---|---|---|
| **1. Branch Isolation** | Develop and test schema migrations on a Neon branch (`neon branches create --name dev-...`); pytest blocks `*.neon.tech` unless `HT_LIVE_NEON_TESTS=1` ([conftest.py](../tests/conftest.py)). | Dev/test runs touching production user rows. |
| **2. Forward-Only Safe Migrator** | [neon_safe_migrate.py](../tools/neon_safe_migrate.py) tracks SHA-256 checksums in `public.schema_migrations` and blocks `DROP TABLE`, `TRUNCATE`, `DROP SCHEMA`, `DELETE FROM public.profiles`, and unguarded `DELETE`s. | Destructive resets, reordered/mutated migrations, missing prod confirmation. |
| **3. Mass-Wipe Circuit Breaker** | `detectSuspiciousMassWipe` in [profileStateService.ts](../web/lib/server/profileStateService.ts) and [profiles.py](../backend/routers/profiles.py) rejects silent `>= 3 -> 0` clears of `ratings`, `watchlist`, or `watched` with HTTP `409` unless `confirmMassClear: true` is sent. | Buggy client sending an empty payload and wiping a user's library. |
| **4. Append-Only Recovery Log** | Migration [015_data_durability_and_dev_safety.sql](../neon/migrations/015_data_durability_and_dev_safety.sql) attaches `ht_archive_user_data()` triggers across all 8 user-owned tables (`profile_ratings`, `profile_movie_lists`, `custom_items`, `profile_pending_shares`, `profile_in_progress`, `profile_share_history`, `profile_addons`, `profiles`) into `public.profile_state_audit_log` with **no FK cascade** to `profiles`. | Accidental single-row or multi-row overwrites/deletes beyond 6-hour PITR. |
| **5. Google Cascade Guard + Backups** | `ht_guard_google_profile_delete` blocks `DELETE FROM public.profiles` for Google accounts without `SET LOCAL ht.allow_google_profile_delete = 'true'`. Encrypted off-Neon dumps run via `tools/backup_postgres_s3.sh`. | One-line `CASCADE` wiping all 13 child tables or Neon account outage. |

## Safe Workflow for Every Future Change

1. **Audit SQL locally (no DB needed):**
   ```powershell
   python tools/neon_safe_migrate.py --audit
   ```
2. **Create a Neon dev branch & snapshot before production DDL:**
   - Test the new migration file on the dev branch first.
   - Create a manual Neon snapshot of `main` before applying production DDL.
3. **Never edit an applied migration** — create the next numbered file (`016_...sql`), additive only (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`).
4. **Apply only with explicit prod confirmation:**
   ```powershell
   python tools/neon_safe_migrate.py --apply --confirm-prod
   ```
5. **Client Guest Data Protection:** Guest accounts live in browser `localStorage` only; signing in with Google from Guest Settings sets `ht_pending_guest_google_transfer` and merges all ratings, watchlist, watched, likes, dislikes, and custom items into the Google account on Neon.

## Instant SQL Recovery Recipes (`public.profile_state_audit_log`)

### Restore a deleted rating
```sql
INSERT INTO public.profile_ratings (profile_id, tmdb_id, media_type, stars, source, rated_at, updated_at)
SELECT
  (old_row ->> 'profile_id'),
  (old_row ->> 'tmdb_id')::int,
  COALESCE(old_row ->> 'media_type', 'movie'),
  (old_row ->> 'stars')::smallint,
  'audit_restore',
  COALESCE((old_row ->> 'rated_at')::timestamptz, now()),
  now()
FROM public.profile_state_audit_log
WHERE table_name = 'profile_ratings'
  AND operation = 'DELETE'
  AND profile_id = 'USER_EMAIL_HERE'
ORDER BY changed_at DESC
LIMIT 1
ON CONFLICT (profile_id, tmdb_id) DO NOTHING;
```

### Restore deleted watchlist items
```sql
INSERT INTO public.profile_movie_lists (profile_id, tmdb_id, media_type, list_type)
SELECT DISTINCT
  (old_row ->> 'profile_id'),
  (old_row ->> 'tmdb_id')::int,
  COALESCE(old_row ->> 'media_type', 'movie'),
  (old_row ->> 'list_type')
FROM public.profile_state_audit_log
WHERE table_name = 'profile_movie_lists'
  AND operation = 'DELETE'
  AND profile_id = 'USER_EMAIL_HERE'
  AND (old_row ->> 'list_type') = 'watchlist'
  AND changed_at >= now() - interval '7 days'
ON CONFLICT (profile_id, tmdb_id, list_type) DO NOTHING;
```

## Live Verified User Data Baseline (`2026-12-26`)

| Account | Ratings | Likes | Dislikes | Watched | Watchlist | Ignored |
|---|---:|---:|---:|---:|---:|---:|
| `account-a@example.com` (redacted) | 16 | 12 | 3 | 8 | 18 | 0 |
| `account-b@example.com` (redacted) | 7 | 7 | 0 | 6 | 1 | 0 |
| `account-c@example.com` (redacted) | 1 | 1 | 0 | 1 | 0 | 3 |
