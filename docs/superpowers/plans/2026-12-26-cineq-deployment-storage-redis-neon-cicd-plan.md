# CineQ v4.0 — Comprehensive Storage, Cache/Redis, Neon Database, Round-Robin LLM, GitHub Push, CodeRabbit, CI/CD & Multi-Service Deployment Plan

> **For agentic workers (including small LLMs):** Follow every command, SQL statement, environment key name, and HTTP assertion verbatim. Never print secret values in terminal output. Stop and ask the user before running live `git push`, live Neon `--apply --confirm-prod`, or live Vercel Production promotion if any pre-flight check fails.

**Spec:** [`docs/superpowers/specs/2026-12-26-cineq-production-system-design.md`](../specs/2026-12-26-cineq-production-system-design.md)  
**Build Plan:** [`docs/superpowers/plans/2026-12-26-cineq-master-implementation-plan.md`](./2026-12-26-cineq-master-implementation-plan.md)

---

## 1. Service & Environment Topology Inventory

| Service | Resource Identifier | Production URL / Endpoint | Source of Truth Branch / Dir |
|---|---|---|---|
| **Vercel (Frontend + Serverless API)** | `prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z` (`team_rKwhtbCfvgVfJkvlgXf4AiOS`) | `https://home-theatre-ai.vercel.app` | `main` (`web/`) |
| **GitHub Repository & Actions CI/CD** | `Anjanikumarkarlapati/home-theatre-ai` | `https://github.com/Anjanikumarkarlapati/home-theatre-ai` | `main` (`.github/workflows/`) |
| **GitHub Pages (Smart TV Projection)** | `build_type: "workflow"` (`deploy-pages.yml`) | `https://anjanikumarkarlapati.github.io/home-theatre-ai/` | `web/out/` (`HT_STATIC_EXPORT=1`) |
| **Neon PostgreSQL 17 + Neon Auth** | Project `winter-scene-97280118`, Branch `br-tiny-forest-bivdwpkl` (`main`) | Region `aws-ap-southeast-1` (Pooled TLS `sslmode=require`) | `neon/migrations/001..016` |
| **Upstash Redis (Tier-L2 Cache & Rate Limit)** | Regional TLS Redis (`REST` for Vercel, `rediss://` for FastAPI) | `UPSTASH_REDIS_REST_URL` + `REDIS_URL` | `web/lib/server/distributedStore.ts` + `backend/cache.py` |
| **FastAPI RecSys Backend** | `backend/` (`Home Theatre AI / CineQ API v2.1`) | Configured via `NEXT_PUBLIC_API_BASE_URL` / internal service | `backend/` + `recsys_models/` |
| **CodeRabbit AI Review Gate** | `coderabbit_coderabbit` MCP + `.coderabbit.yaml` (protocol v2) | GitHub PR / Pre-push CLI & Remote MCP | `.coderabbit.yaml` |

---

## 2. Complete Storage, Caching, Redis & Neon Alignment Plan

### 2.1 End-to-End Storage Write & Read Path

1. **Anonymous Guest (`id` matches `^guest[-_]`):**
   - **Writes:** Browser `localStorage` (`ht_guest_v2` + `ht_hlc_crdt_v2`) ONLY.
   - **Hard Blocks:** Blocked at client (`isGuestProfile`), Next.js API (`GUEST_ID_RE`), and Neon Postgres (`chk_profiles_no_guest_id`).
   - **Upgrade Path:** 1-tap transfer into either **Google Account** (`linkGuestProfileToGoogle` -> `PUT /api/profile/state/` `syncMode: "merge"`) or **Cross-Browser Local Account** (`POST /api/auth/local-account/` -> `PUT /api/profile/state/` `syncMode: "merge"`).
2. **Cross-Browser Local Account (`id = 'local_' || lower(username)`, `account_type = 'household'`, `auth_provider = 'local'`):**
   - **Auth:** Argon2id password hash verified against `public.profiles.password_hash`; issues 180-day sliding `HttpOnly; Secure; SameSite=Lax` cookie `ht_local_session` + bearer token.
   - **Storage:** Syncs identically to Google accounts across Chrome, Safari, Brave, Edge, and installed PWAs on the same device (and across laptops/phones) via Neon `public.profiles` + all 8 user-owned child tables!
3. **Google Account (`id = google_email = lower(btrim(email))`, `account_type = 'google'`, `auth_provider = 'google'`):**
   - **Auth:** Cryptographic Neon Auth JWKS (`RS256`/`ES256`/`EdDSA`) exchanged into a **180-day sliding `HttpOnly; Secure; SameSite=Lax` bridge cookie (`ht_google_bridge`)** (or memory-only 24h `bridge_token` on Smart TV via QR pairing).
   - **Zero-Bleed Isolation (`S-1`):** Client sends `X-Expected-Profile-Email: <email>`; if cookie email != header email, server aborts with `HTTP 409`, clears `ht_google_bridge`, and returns zero user rows.
   - **Single-RTT Neon Write (`sql.transaction`):** `PUT /api/profile/state/` runs `detectSuspiciousMassWipe()` first (step 0 -> `HTTP 409` if `>=3` items would drop to `0` without `confirmMassClear`), then executes all upserts/deletes inside a single `@neondatabase/serverless` `sql.transaction([...])` batch protected by migration `015` `BEFORE UPDATE OR DELETE` archive triggers (`public.profile_state_audit_log`).

### 2.2 Exact Redis Configuration & Key Schema (`web/` & `backend/`)

Configure **one regional Upstash Redis database** (closest region to Vercel/Neon: `ap-southeast-1` Singapore or `ap-south-1` Mumbai) and expose:
- **On Vercel (`prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z`):**
  - `UPSTASH_REDIS_REST_URL` (`https://<endpoint>.upstash.io`)
  - `UPSTASH_REDIS_REST_TOKEN` (`<rest_token>`)
- **On FastAPI Backend (`backend/`):**
  - `REDIS_URL` (`rediss://default:<password>@<endpoint>.upstash.io:6379` — note `rediss://` TLS is mandatory when `HT_ENV=production` per `backend/cache.py:103`)

**Canonical Redis Key Budget & Eviction Policy (`maxmemory-policy: allkeys-lru` or `volatile-lru`):**
- `ht:w:rl:<route>:<client_ip>` — Sliding/fixed window rate limits (`TTL: 60s`):
  - `profile_state`: `60 req / 60s`
  - `google_session`: `60 req / 60s`
  - `local_account`: `15 req / 60s` (brute-force login shield)
  - `tvpair_start` / `tvpair_approve`: `20 req / 60s`
  - `tvpair_poll`: `60 req / 60s`
  - `nlp_nlu` / `nlp_nlg` / `decision_rerank`: `30 req / 60s`
  - `resolve_shared_link` / `share_match`: `25 req / 60s`
- `ht:w:rr:gemini:interactive`, `ht:w:rr:gemini:ranking`, `ht:w:rr:nim` — Atomic `INCR` round-robin cursors (`TTL: 86,400s`).
- `ht:cd:gem:<sha256_16>`, `ht:cd:nim:<sha256_16>` — Per-key `429` cooldown tombstones (`TTL: Retry-After` or `60s` NIM / `1800s` Gemini).
- `ht:j:cache:nlu:<sha256_24>` (`TTL: 300s`), `ht:j:cache:rerank:<sha256_24>` (`TTL: 600s`), `ht:j:cache:link:<platform>:<canonical_id>` (`TTL: 86,400s`).
- `ht:j:tvpair:<6CHAR>` (`TTL: 300s` pending, `120s` approved, atomically deleted via `GETDEL` on first poll after approval).
- `ht:v1:recs:<profile_id>:<surface>:<last_event_id>` (FastAPI `HybridCache`, `TTL: 600s` — eliminates stateless model refit latency!).

### 2.3 Exact Neon Migration `016` SQL (`neon/migrations/016_cineq_storage_local_accounts_and_catalog_ott.sql`)

```sql
-- Migration 016: Cross-browser local accounts (@username), custom username preservation,
-- catalog OTT freshness & TMDB franchise columns, and ephemeral L2 cache janitor.
-- Strictly additive, forward-only, and idempotent.

BEGIN;

-- 1. Cross-browser @username local accounts on public.profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS local_username TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_profiles_local_username_fmt'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_local_username_fmt
      CHECK (
        local_username IS NULL
        OR (
          account_type = 'household'
          AND auth_provider = 'local'
          AND local_username ~ '^[a-z0-9_.-]{3,32}$'
          AND id = ('local_' || local_username)
        )
      )
      NOT VALID;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_local_username
  ON public.profiles (local_username)
  WHERE local_username IS NOT NULL;

-- 2. Catalog franchise & OTT arrival tracking on public.catalog_movies
ALTER TABLE public.catalog_movies
  ADD COLUMN IF NOT EXISTS collection_id INTEGER,
  ADD COLUMN IF NOT EXISTS collection_name TEXT,
  ADD COLUMN IF NOT EXISTS ott_first_seen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_ott_available BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_catalog_movies_collection_id
  ON public.catalog_movies (collection_id)
  WHERE collection_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_catalog_movies_ott_freshness
  ON public.catalog_movies (lang_code, is_ott_available, ott_first_seen_at DESC NULLS LAST);

-- 3. Daily TTL janitor keeping Neon L2 ephemeral state tables compact (<5 MB)
CREATE OR REPLACE FUNCTION public.ht_prune_expired_ephemeral_state()
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_llm BIGINT := 0;
  v_link BIGINT := 0;
  v_pair BIGINT := 0;
  v_rate BIGINT := 0;
BEGIN
  DELETE FROM public.llm_distributed_state WHERE expires_at < now() - interval '1 hour';
  GET DIAGNOSTICS v_llm = ROW_COUNT;

  IF to_regclass('public.shared_link_cache') IS NOT NULL THEN
    DELETE FROM public.shared_link_cache WHERE expires_at < now() - interval '1 hour';
    GET DIAGNOSTICS v_link = ROW_COUNT;
  END IF;

  IF to_regclass('public.pairing_codes') IS NOT NULL THEN
    DELETE FROM public.pairing_codes WHERE expires_at < now() - interval '1 hour';
    GET DIAGNOSTICS v_pair = ROW_COUNT;
  END IF;

  IF to_regclass('public.auth_rate_limits') IS NOT NULL THEN
    DELETE FROM public.auth_rate_limits WHERE window_start < now() - interval '24 hours';
    GET DIAGNOSTICS v_rate = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object(
    'pruned_llm_state', v_llm,
    'pruned_shared_link_cache', v_link,
    'pruned_pairing_codes', v_pair,
    'pruned_auth_rate_limits', v_rate
  );
END;
$$;

COMMIT;
```

---

## 3. Distributed Round-Robin Rollout (Vercel Next.js + FastAPI Backend)

1. **Key Pool Environment Variables Supported:**
   - Gemini: `GEMINI_API_KEY_1`, `GEMINI_API_KEY_2`, optional `GEMINI_API_KEYS` (comma-separated `K3,K4,...`), and legacy `GEMINI_API_KEY`.
   - NVIDIA NIM: `NVIDIA_NIM_API_KEY` and optional comma-separated `NVIDIA_NIM_API_KEYS`.
2. **Algorithm (`nextRoundRobinIndex(poolName, poolSize)`):**
   - Calls `distributedIncrementWindow("rr:" + poolName, 86_400_000)` -> `(count - 1) % poolSize` when Redis is active (sub-2ms pipeline), or uses a crypto-seeded per-instance atomic counter `localCursor++ % poolSize` if offline, so concurrent cold starts never pile onto index `0`!
3. **Full Route Coverage:**
   - `/api/nlp/nlu/` -> Gemini RR (`interactive`) -> NIM RR (`nemotron-3.5-lightning-30b-a3b` guided JSON) -> deterministic `parseLocalNluQuery()`
   - `/api/nlp/nlg/` -> Gemini RR (`interactive`) -> NIM RR -> deterministic `buildHumanSearchReply()`
   - `/api/recs/decision-rerank/` -> Gemini RR (`ranking`) -> NIM RR -> local calibrated `tasteHomeScore` + MMR
   - `/api/share/match/` (text + vision) -> Gemini RR (`ranking`) -> NIM RR (`nemotron-3.5-lightning` / `nemotron-3.5-super-vl-120b`) -> heuristic / Pending Share Inbox
   - `backend/services/llm_router.py` (FastAPI `/concierge` & `agentic_rag.py`) -> Python Gemini RR (`x-goog-api-key`) -> Python NIM RR (`Authorization: Bearer`) -> deterministic retrieval explanation.

---

## 4. CodeRabbit Setup & Automated Review Gate (`/coderabbit-setup` — Verified Connected)

- **Verified Live Status (`2026-12-26`):**
  1. **Remote CodeRabbit MCP (`coderabbit_coderabbit`):** **CONNECTED & VERIFIED** as `Anjanikumarkarlapati` (`cr_admin`, org `c8a11f7a-90a9-4df9-99dc-2a734d206918`, region `us`).
     - Enrolled repository: `Anjanikumarkarlapati/home-theatre-ai` (`repository_id: "1477462681"`, `configuration_version: 3`, `complete: true`).
     - Active remote analyzers verified: `auto_review`, `slop_detection`, `gitleaks`, `trufflehog`, `semgrep`, `opengrep`, `actionlint`, `zizmor` (GitHub Actions security), `sqlfluff` & `squawk` (Postgres migration safety), `osvScanner`, `trivy`, `reactDoctor`, `eslint`, and `ruff`.
  2. **Local CodeRabbit CLI (`coderabbit`):** Currently **not installed** in local Windows `PATH` (optional standalone install instructions: https://docs.coderabbit.ai/cli). Remote MCP tools (`preview_repository_configuration`, `set_repository_configuration`, `list_pull_requests`, `get_pull_request_review_summary`, `list_pull_request_review_findings`, `list_security_findings`) work independently without local CLI installation.
- **Repository Configuration & Review Protocol:**
  - Remote repository configuration updates use `preview_repository_configuration` -> user approval -> `set_repository_configuration` on `repository_id: "1477462681"` (or local `coderabbit config --agent` protocol v2 if CLI is installed; never hand-edit `.coderabbit.yaml` without validation).
  - Pre-release review gate: run `security-audit` + `differential-review` locally before commit, and verify CodeRabbit PR/commit checks (`gitleaks`, `zizmor`, `squawk`, `semgrep`) report 0 blocking findings on GitHub (`repository_id: "1477462681"`).

---

## 5. Step-by-Step Multi-Service Production Rollout Sequence

### Stage 0 — Pre-Flight Environment & Secret Verification (Read-Only Check First)
1. **Verify Vercel Project Environment Variables (`prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z`):**
   - Run `filter_project_envs` (`decrypt: "false"`).
   - Confirm presence on `production` + `preview` targets of:
     - `DATABASE_URL` (present)
     - `HT_JWT_SECRET` (present, >=32 chars)
     - `HT_ENV=production` (present)
     - `HT_CORS_ORIGINS` (present: `https://home-theatre-ai.vercel.app,https://anjanikumarkarlapati.github.io`)
     - `NEXT_PUBLIC_NEON_AUTH_URL` & `NEON_AUTH_URL` (verify both server & public vars)
     - `NEXT_PUBLIC_VERCEL_API_URL=https://home-theatre-ai.vercel.app` (present)
     - `GEMINI_API_KEY_1` & `GEMINI_API_KEY_2` (present)
     - **`NVIDIA_NIM_API_KEY`** -> *Live audit note:* currently in local `.env` but **not yet visible** on `prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z` `filter_project_envs`! Verify if saved in Team Shared Env Vars and link/add to `prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z` (`production`, `preview`).
     - **`UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN`** -> Provision/link Upstash Redis to `prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z` (`production`, `preview`).
2. **Verify GitHub Actions Secrets (`Anjanikumarkarlapati/home-theatre-ai`):**
   - `gh secret list` (names only!) -> confirm `TMDB_API_KEY`, `GEMINI_API_KEY` (or `GEMINI_API_KEY_1`/`2`), `DATABASE_URL` (for daily 20-picks & catalog seed), `SIGNING_KEYSTORE_B64`, `SIGNING_STORE_PASS`, `SIGNING_KEY_PASS`.

### Stage 1 — Local Build, Test, Security & Static-Export Gate
Execute all 6 gates locally; **0 failures allowed** before touching Neon, GitHub, or Vercel:
1. `npm --prefix web run typecheck` -> exit `0`
2. `npm --prefix web test` -> `100%` Vitest suites pass
3. `python -m pytest tests -q` -> `100%` Python unit, security, durability, recsys, and workflow-SHA tests pass
4. `npm --prefix web run build` -> dynamic Vercel build exit `0`
5. Static GitHub Pages dry-run (`HT_STATIC_EXPORT=1`, `NEXT_PUBLIC_BASE_PATH=/home-theatre-ai`, `NEXT_PUBLIC_VERCEL_API_URL=https://home-theatre-ai.vercel.app`) -> exit `0` + verify `web/app/api/` restored intact
6. Multi-viewport Chromium Playwright suite (`360x800`, `390x844`, `768x1024`, `1280x800`, `1280x720 ?tv=1`, `1920x1080 ?tv=1`) + `npm audit --omit=dev --audit-level=high` (`0` vulnerabilities) + `git diff` secret regex scan (`0` hits).

### Stage 2 — Safe Neon Database Migration (`winter-scene-97280118`)
1. Audit SQL safety:
   `python tools/neon_safe_migrate.py --audit neon/migrations/016_cineq_storage_local_accounts_and_catalog_ott.sql` -> must exit `0` (`0` forbidden `DROP`/`TRUNCATE`/unguarded `DELETE`).
2. Ephemeral Neon Branch Drill:
   - Create ephemeral branch `test-mig-016` from `br-tiny-forest-bivdwpkl` (`main`).
   - Apply `016` on `test-mig-016`; test `@username` insert/login, custom `display_name` preservation, `catalog_movies` franchise/OTT columns, `ht_prune_expired_ephemeral_state()`, and verify `015` triggers (`ht_guard_google_profile_delete`, `ht_archive_user_data`) still fire.
   - Delete ephemeral branch `test-mig-016` after green verification.
3. Production Neon Apply (with user confirmation):
   - Record pre-migration row counts (`profiles`, `profile_ratings`, `profile_movie_lists`, `catalog_movies`, `catalog_embeddings`).
   - Run `python tools/neon_safe_migrate.py --apply --confirm-prod neon/migrations/016_cineq_storage_local_accounts_and_catalog_ott.sql`.
   - Re-verify row counts (`0` rows lost) and confirm `016` is logged in `public.schema_migrations`.

### Stage 3 — Git Hygiene, CodeRabbit Review & GitHub Push (`main`)
1. Verify untracked/ignored safety:
   - Ensure `.gitignore` contains `working.md`, `.env`, `.env.*` (except `.env.example`), `.catalog_cache.json`, `.gemini_cache.json`, `.embedding_cache.json`, `scratch/`, `.superpowers/`, `*.keystore`.
   - If `working.md` is tracked in Git index, run `git rm --cached working.md` (preserving local file on disk!).
2. Run CodeRabbit / differential security review over staged diff.
3. Create clean atomic commits on `main`, rebase safely over any daily CI catalog commit (`git pull --rebase --autostash origin main`), and push (`git push origin main`).

### Stage 4 — Vercel Production Deployment, GitHub Pages TV Sync & Daily CI/CD Verification
1. **Vercel Production Build & Alias Verification:**
   - Confirm Vercel deployment for the pushed `HEAD` SHA reaches **`READY`** and aliases `https://home-theatre-ai.vercel.app` (note: a fresh build after linking `NVIDIA_NIM_API_KEY` + `UPSTASH_REDIS_REST_*` is mandatory so serverless lambdas receive the new env vars).
   - Live HTTP Probes against `https://home-theatre-ai.vercel.app`:
     - `GET /` -> `200 OK` (contains `CineQ`, JSON-LD, `/logo.svg`)
     - `GET /manifest.webmanifest` -> `200 OK` (`name: "CineQ"`, `share_target.action` ends with `/share/`, `shortcuts.length === 4`)
     - `GET /api/health/cache/` -> `200 OK` (`activeTier: "redis"`, `nimConfigured: true`, `geminiKeyCount >= 2`)
     - `GET /api/profile/state/` (no auth) -> `401`, `Cache-Control: no-store`
     - `OPTIONS /api/nlp/nlu/` (`Origin: https://anjanikumarkarlapati.github.io`) -> `204` (`Access-Control-Allow-Origin: https://anjanikumarkarlapati.github.io`)
     - `POST /api/nlp/nlu/` -> `200` (`X-CineQ-LLM-Tier: gemini` or `nim`)
2. **GitHub Actions & GitHub Pages Smart TV Projection (`https://anjanikumarkarlapati.github.io/home-theatre-ai/`):**
   - Monitor `CI (unit)`, `UI tests (Playwright)`, `Backend CI & HTTPS Deploy Gate`, `Deploy Next.js to GitHub Pages`, and `CD (live smoke)` via `gh run list --limit 8` until 100% **`success`**.
   - Trigger `gh workflow run weekly-update.yml` once to populate `collection_id`/`collection_name`, `ott_first_seen_at`, OTT-only `new_arrivals`, `upcoming_ott`, `te`/`hi` auto-festival metadata, and 20 daily picks, and verify the automated commit triggers `deploy-pages.yml` cleanly.
   - Probe `https://anjanikumarkarlapati.github.io/home-theatre-ai/` (`200 OK`), `/home-theatre-ai/remote/` (`200 OK`), and `/home-theatre-ai/data/meta.json` (`200 OK`, `upcoming_ott` & `new_arrivals` disjoint).

### Stage 5 — Instant Rollback Runbook & Post-Deploy Memory Update
- **Vercel `<10s` Rollback:** Re-alias `https://home-theatre-ai.vercel.app` to prior `READY` deployment (`dpl_D42GLYn1UAfeik2EbdeDfKQzzFi7`) via Vercel dashboard/CLI if any production probe fails.
- **GitHub Pages Rollback:** Re-run prior green `deploy-pages.yml` workflow run.
- **Neon Zero-Loss Guarantee:** Migration `016` is 100% additive (nullable/defaulted columns + new indexes + helper function), so rolling back application code requires **zero** destructive SQL down-migration; `015` `public.profile_state_audit_log` + Neon PITR LSN restore protect every user row.
- **Memory & Knowledge Graph Sync (Mandatory Post-Deploy):**
  - Run `graphify update .`, `graphify save-result`, `graphify reflect`, update local-only `working.md`, and save final state in `claude-mem` `work_state_write` / `save_memory`.
