# Single-Profile SQLite (`sqlite3`) Architecture Plan

**Goal:** Replace loose JSON caches and remove external Postgres dependencies (`Supabase`/`Neon`) with a single, zero-config, ACID, Python-stdlib **`sqlite3`** database (`data/recsys.db`) serving **1 profile (`primary`)**, **`K = 1,323+` movies**, FTS5 lexical retrieval, `int8` vector storage, append-only event sourcing, and temporal evaluation logging.

**Target Hosting Reality:** `home-theatre-ai` is a static GitHub Pages site + Android TV WebView (no Python in the browser). Therefore **SQLite owns the Python build/ML/eval/analytics layer**, while the browser uses uncapped `ProfileStore` (local JSON/`IndexedDB`) bridged cleanly via idempotent `Export/Import JSON` (plus an optional local-LAN Python API if live TV writes are ever wanted).

---

## Architecture Flow

```mermaid
flowchart LR
  subgraph Client["TV WebView / Mobile / Desktop (Static GitHub Pages)"]
    UI["+ UI Modal & Taste Home"]
    PS["ProfileStore (uncapped localStorage / IndexedDB)"]
    EMB_SLICE["embeddings.q8.bin (~1.0 MB)"]
    UI --> PS
    EMB_SLICE --> UI
  end

  subgraph Bridge["Idempotent Sync Bridge (Zero Cloud Auth)"]
    EXP["+ Export JSON (client_event_id)"]
    LAN["Optional Local Python API (LAN + Bearer Token)"]
  end

  subgraph DB["Python stdlib sqlite3: data/recsys.db (WAL Mode)"]
    CAT["catalog_items + catalog_fts (FTS5)"]
    VEC["catalog_embeddings (int8 BLOB + scale)"]
    CACHE["enrichment_cache (Gemini hash cache)"]
    EV["user_events (append-only) -> profile_item_state"]
    IMP["impressions (exposures, clicks, skips)"]
    MOD["profile_model_state (Ridge + Cholesky-LinUCB)"]
    EVAL["eval_runs (temporal CV history)"]
  end

  subgraph Pipeline["Build & ML Scripts"]
    GF["generate_feed.py / embeddings.py"]
    REC["recommender.py (RRF + Max-Sim + LinUCB + Cal. MMR)"]
    EVS["recsys_eval.py (Stage 1 GBDT gate)"]
  end

  PS --> EXP --> EV
  PS -.optional live mode.-> LAN -.-> EV
  GF <--> CAT
  GF <--> VEC
  GF <--> CACHE
  CAT --> REC
  VEC --> REC
  EV --> REC
  IMP --> EVS
  REC --> MOD
  EVS --> EVAL
  MOD --> UI
  CAT --> UI
  VEC --> EMB_SLICE
```

---

## Engine Configuration & Pragmas (`recsys_db.py`)

Run on every connection open:

```sql
PRAGMA journal_mode = WAL;        -- concurrent readers + fast atomic writes
PRAGMA synchronous = NORMAL;      -- safe with WAL, avoids fsync stalls
PRAGMA foreign_keys = ON;         -- enforce referential integrity
PRAGMA busy_timeout = 5000;       -- prevent transient lock errors
PRAGMA temp_store = MEMORY;
```

- **Migrations:** integer `PRAGMA user_version` (v1, v2, ...) executed inside `BEGIN IMMEDIATE ... COMMIT` — zero ORM or Alembic dependency.
- **Backups:** `VACUUM INTO 'data/backups/recsys-YYYYMMDD.db'` (consistent snapshot even during reads).
- **Security & Privacy:** **Add `data/recsys.db`, `data/recsys.db-wal`, `data/recsys.db-shm`, and `data/backups/` to `.gitignore`.** Never commit personal watch/rating history to a public GitHub repo.

---

## Schema (9 Tables + 1 FTS5 Virtual Index)

| Table | Primary Key | Key Columns | Purpose |
|---|---|---|---|
| `profiles` | `id` (`'primary'`) | `display_name`, `created_at_ms`, `updated_at_ms` | Seeded with 1 row (`'primary'`); FK target so multi-profile later needs zero migration. |
| `catalog_items` | `tmdb_id` | `media_type` (`'movie'`), `title`, `original_title`, `release_date`, `year CHECK >= 2000`, `lang_code`, `is_lang_verified`, `is_dub`, `runtime`, `vote_average`, `vote_count`, `bayesian_score`, `popularity`, `ott_access CHECK IN ('Stream','Rent','Buy','Unknown')`, `director`, `cast_names`, `overview`, `genres_json`, `moods_json`, `keywords_json`, `platforms_json`, `fan_consensus_json`, `why`, `real_buzz_mentions`, `buzz_source`, `content_hash`, `updated_at_ms` | Replaces `.catalog_cache.json` as single canonical catalog store. |
| `catalog_fts` | FTS5 (`rowid = tmdb_id`) | `title`, `original_title`, `director`, `cast_names`, `keywords`, `overview` (with INSERT/UPDATE/DELETE triggers) | Instant `<1ms` lexical retrieval arm for `RRF (k=60)`. |
| `catalog_embeddings` | `tmdb_id` (FK) | `provider`, `dims`, `content_hash`, `scale REAL`, `vec_q8 BLOB`, `updated_at_ms` | Replaces `.embedding_cache.json`; stores `int8` vectors directly (`1,323 × 768 B ≈ 1.02 MB`, exact NumPy cosine scan `<1ms`, zero C-extension dependency). |
| `enrichment_cache` | `content_hash` | `prompt_version`, `model`, `payload_json`, `created_at_ms` | Replaces `.gemini_cache.json` cleanly; avoids re-billing unchanged movies. |
| `user_events` | `id` (`AUTOINCREMENT`) | `client_event_id TEXT UNIQUE`, `profile_id` (FK), `event_type CHECK IN (...)`, `tmdb_id`, `value`, `meta_json`, `device_class`, `source`, `created_at_ms` | **Immutable append-only event log.** Idempotent JSON imports via `INSERT OR IGNORE` on `client_event_id`; zero truncation cap. |
| `profile_item_state` | `(profile_id, tmdb_id)` | `stars CHECK 1..5`, `stars_ts_ms`, `liked`, `watched`, `ignored`, `watchlist`, `last_event_ms` | Materialized current state updated inside the same transaction as `user_events` for O(1) ranking lookups. |
| `impressions` | `id` (`AUTOINCREMENT`) | `profile_id` (FK), `surface`, `position`, `tmdb_id`, `score`, `model_version`, `is_explore`, `clicked`, `skipped`, `shown_at_ms` | Exposure/click/skip log required for unbiased temporal CV and the Stage 1 GBDT gate (`>=500` impressions, `>=50` negatives). |
| `profile_model_state` | `profile_id` (FK) | `model_version`, `feature_dim`, `ridge_w_json`, `linucb_a_json`, `linucb_b_json`, `n_updates`, `updated_at_ms` | Stores fitted Stage 0 Ridge weights + `Cholesky-LinUCB` matrix (~15 KB JSON row). |
| `eval_runs` | `id` (`AUTOINCREMENT`) | `model_version`, `mode CHECK IN ('real','fixture_only')`, `n_events`, `n_impressions`, `ndcg_at_k`, `hit_rate_at_k`, `rating_mae`, `rating_spearman`, `calibration_kl`, `ild`, `catalog_coverage`, `pop_lift`, `created_at_ms` | Tracks model quality over time and blocks regressions before deploying `index.html`. |

### Core Indexes

```sql
CREATE INDEX IF NOT EXISTS idx_catalog_lang_year ON catalog_items (lang_code, year DESC);
CREATE INDEX IF NOT EXISTS idx_events_profile_time ON user_events (profile_id, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_state_profile_stars ON profile_item_state (profile_id, stars) WHERE stars IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_impressions_profile_time ON impressions (profile_id, shown_at_ms DESC);
```

---

## Implementation Steps (Next PR / When Approved)

1. **Create `recsys_db.py`:** stdlib `sqlite3` wrapper, WAL pragmas, `user_version=1` migration DDL + FTS5 triggers, `upsert_catalog`, `import_profile_json(path)` (idempotent `user_events` + transactional `profile_item_state` rebuild), `save_embeddings` / `load_embeddings`, `save_model_state`, `log_eval_run`, and `backup_db`.
2. **Add dual-read/write migration CLI (`python recsys_db.py migrate-caches`):** one-shot import of existing `.catalog_cache.json`, `.gemini_cache.json`, and `.embedding_cache.json` into `data/recsys.db` (keep JSON fallback for CI compatibility until verified).
3. **Wire `generate_feed.py` + `embeddings.py` + `recsys_eval.py`:** read/write `data/recsys.db`, emit `catalog_fts` BM25 arm into `rrf_fuse`, export fitted `profile_model_state` into `index.html` and `embeddings.q8.bin`.
4. **Update `.gitignore`:** add `data/recsys.db*` and `data/backups/`.
5. **Verify with `tests/test_recsys_db.py`:** WAL mode, FK/CHECK rejection (e.g. `year=1999`, `stars=6`), FTS5 search hit for `"RRR"` / `"Interstellar"`, idempotent double JSON import (0 duplicate events), transactional `profile_item_state` consistency, `int8` BLOB round-trip cosine error `<0.01`, and `VACUUM INTO` backup restore.

---

## Honest Trade-Offs & Upgrade Trigger

- **Why this beats Supabase/Neon right now:** Zero sign-in, zero network latency, zero cost, zero third-party outage risk, native Python stdlib (`sqlite3`), built-in FTS5 full-text search, and single-file atomic backups.
- **Limitation:** Does not automatically sync TV ↔ phone ratings in the background while hosted solely on GitHub Pages (requires `+ Export JSON` → `python recsys_db.py import-json`, or running an optional local-LAN Python server on your PC).
- **Exact migration trigger:** If you later want always-on cloud sync across devices with no PC running, the **exact same 9-table SQLite DDL** lifts almost 1:1 into **Turso (libSQL)** or **Cloudflare D1** — no Postgres rewrite needed.
