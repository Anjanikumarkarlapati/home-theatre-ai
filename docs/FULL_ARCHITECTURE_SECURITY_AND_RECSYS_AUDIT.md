# Home Theatre AI — Full Architecture, Backend, CORS, Database, Security & RecSys Audit

**Date:** 2026-12-24  
**Baseline Scanned:** `94c2a90` + uncommitted local edits (`backend/routers/profiles.py`, `backend/services/hybrid_rag.py`, `neon/migrations/009_hybrid_rag_fts_index.sql`, `web/app/api/recs/decision-rerank/route.ts`, `web/lib/shareMatcher.ts`, `web/lib/server/sharedLinkResolver.ts`, `web/lib/platformAdapter.ts`, `web/lib/hlcSync.ts`, `web/public/sw.js`)  
**Default NotebookLM Workspace:** `Research` (`notebooks/c378d730-701a-4956-9f96-d109304d1b64`)

> **Honest NotebookLM & Audit Note:** All research sources and this report are uploaded to the default **`Research`** notebook (`notebooks/c378d730-701a-4956-9f96-d109304d1b64`). Because `ask_notebook` Q&A currently returns `"Asking notebooks is currently available only to early-access users."`, every finding below is directly verified against live repo files, SQL schemas, diffs, and 2025–2026 primary sources.

---

## 1. Critical Bugs & Architectural Drift Caught (Live Code Scan)

| Severity | Finding | Exact File & Line | Impact & Exact Fix |
| --- | --- | --- | --- |
| **CRITICAL** | **`hybrid_rag.py` crashes with `KeyError: 0` on pooled DB connections** | `backend/services/hybrid_rag.py:174, 207, 237–238` vs `backend/db.py:53, 86` | `db.py` sets `row_factory=dict_row`, while `hybrid_rag.py` indexes `row[0]`, `row[1]`, `row[13]`. Use dict keys (`row["tmdb_id"]`, `row["cos_sim"]`, `row["metadata"]`). |
| **CRITICAL** | **`is_dubbed` & `audio_languages` columns missing from schema** | `backend/services/hybrid_rag.py:135, 137, 140, 229` vs `neon/schema.sql` & `neon/migrations/002..009` | Zero migrations define `is_dubbed` or `audio_languages`. Every call triggers Postgres `UndefinedColumn (42703)` (silently swallowed by `SAVEPOINT` fallback, returning 0 results!). Add migration columns or read `metadata->>'is_dub'`. |
| **HIGH** | **`hybrid_rag.py` is completely unwired (orphaned)** | `backend/services/hybrid_rag.py` | Grep across all of `backend/` confirms zero callers in `catalog.py`, `recommendations.py`, or `nlp.py`. Wire `retrieve_hybrid_candidates()` into `/catalog/smart-search` and `/profiles/{id}/concierge`. |
| **HIGH** | **Live Neon role has `BYPASSRLS=true`, `0/15` tables have RLS** | `docs/DATABASE_SECURITY_PLAN.md:13, 40` | Runtime role can bypass any future RLS policy, and Free plan shows no confirmed snapshot / independent encrypted backup. Provision non-owner `ht_runtime` (`NOBYPASSRLS`) + encrypted daily `pg_dump` before multi-household writes. |
| **HIGH** | **`NEXT_PUBLIC_API_BASE_URL` unset on Vercel/local builds** | `docs/HYBRID_RAG_VECTOR_RECSYS_DESIGN.md:67–69` | Real Google Auth users' ratings stayed trapped in browser `localStorage` (`0` rows in Neon for `Prudhvi Reddy`, `Anjani Kumar`). Configure `NEXT_PUBLIC_API_BASE_URL` or add a server-side Next.js `/api/profile/state` Neon bridge. |
| **MEDIUM** | **Flat centroid weights & negative subtraction in `hybrid_rag.py`** | `backend/services/hybrid_rag.py:64–100` | Omits exponential recency decay, ignores `'ignored'` list rows, and subtracts `dislike_alpha * Σ neg` inside the positive retrieval vector (risks pushing away an entire genre). Use positive-only centroid for recall + hard blocklist & `gemini-decision-2` dislike-veto (`noul`) at rerank. |
| **MEDIUM** | **Unsafe JSONB boolean cast** | `backend/services/hybrid_rag.py:165, 197` | `(m.metadata->>'is_released')::boolean` raises `22P02` on malformed strings. Use `COALESCE(lower(m.metadata->>'is_released') NOT IN ('false','0','no'), true)`. |
| **MEDIUM** | **Static Vercel CORS header lacks `Vary: Origin` / credentials** | `vercel.json:32–42` & `web/vercel.json:32–42` | Hardcodes `Access-Control-Allow-Origin: https://home-theatre-ai.vercel.app` with no `Vary: Origin` or `Access-Control-Allow-Credentials`. Breaks preview origins (`*.vercel.app`) and cross-origin cookie flows if Vercel serves API routes directly. |
| **MEDIUM** | **HSTS & 413 header mismatch in FastAPI** | `backend/main.py:86, 145–148` | `HSTS` uses `31536000` (1 yr, no `preload`) vs Vercel `63072000; includeSubDomains; preload`. `RequestBodyLimitMiddleware` runs outside `add_security_headers`, so chunked `413` responses omit `nosniff`/`CSP`/`Cache-Control`. |
| **LOW** | **Stale docs vs current code** | `SECURITY.md`, `DATABASE_SECURITY_PLAN.md` | `GET /api/v1/auth/profiles` is already removed from `backend/routers/auth.py`, and `android-tv-app/` was deleted from `main` in `a14118c` (though **the historical keystore in Git history remains compromised until rotated**). |

---

## 2. Backend Cross-Relationship & Service Architecture Map

```mermaid
flowchart TD
    subgraph Clients["Client Surfaces"]
        Web["Next.js 16 (web/)\nVercel / GH Pages"]
        Mob["Mobile PWA / Share Target\n(Android / iOS Shortcuts)"]
        TV["Smart TVs\n(spatialNav.ts + platformAdapter.ts)"]
    end

    subgraph NextAPI["Next.js Serverless API (web/app/api/)"]
        N1["/api/nlp/{nlu,nlg,transcribe,tts}"]
        N2["/api/recs/decision-rerank\n(gemini-decision-2 + dislike veto)"]
        N3["/api/resolve-shared-link\n(6 platforms + Gemini Vision)"]
        N4["/api/share/match"]
    end

    subgraph FastAPI["FastAPI Backend (/api/v1)"]
        MW["CORSMiddleware -> RequestBodyLimit\n-> Security Headers -> Exception Handlers"]
        RAuth["auth.py (login/google/refresh/logout/pair)"]
        RProf["profiles.py (CRUD + non-destructive PUT /state)"]
        REvt["events.py (events/batch, impressions/batch)"]
        RCat["catalog.py (/search, /smart-search)"]
        RRec["recommendations.py (/generate, /concierge, /retrain)"]
        RNlp["nlp.py + assistant.py"]
        AuthDeps["auth_deps.py + auth_tokens.py\n+ auth_passwords.py (Argon2id)"]
        Cache["cache.py (HybridCache: Redis / LRU)"]
        Runtime["recsys_runtime.py"]
        HRag["services/hybrid_rag.py\n(UNWIRED — fix dict_row + is_dubbed!)"]
        Search["services/movie_search.py"]
    end

    subgraph Data["Storage & ML Layers"]
        RecSys["recsys_models/\n(TwoTowerNCF, LSTM, SASRec, GAN,\nLinUCB, HistGBDT, AgenticRAG)"]
        Neon["Neon Postgres 17 (pgvector 0.8.7)\n(db.py pool: prepare_threshold=None)"]
        Local["Browser localStorage\n(Guest ^guest[-_] ONLY)"]
    end

    Clients --> NextAPI
    Clients --> MW
    Clients -.->|"Guest only"| Local
    MW --> RAuth & RProf & REvt & RCat & RRec & RNlp
    RAuth & RProf & REvt & RCat & RRec & RNlp --> AuthDeps
    RCat --> Search & Runtime
    RRec --> Runtime & RecSys
    RAuth & RProf & REvt & RCat & RRec --> Neon
    AuthDeps & RCat --> Cache
    HRag -.->|"MISSING WIRE"| RCat
    HRag -.->|"MISSING WIRE"| RRec
```

### Key Cross-Layer Observations
- **Duplicated NLP / AI Logic**: Both Next.js (`web/app/api/nlp/*`) and FastAPI (`backend/routers/nlp.py`) expose `/nlu`, `/nlg`, `/transcribe`, `/tts`. Consolidate shared prompt schemas, rate limits, and model constants so static-export mode (`GH Pages`) and server mode (`Vercel` + `FastAPI`) cannot drift.
- **Unwired Hybrid RAG**: `backend/services/hybrid_rag.py` sits isolated beside `backend/services/movie_search.py`. Once `dict_row` + `is_dubbed` bugs are fixed, unify them behind one `search_and_retrieve()` contract.
- **Missing `NEXT_PUBLIC_API_BASE_URL` Bridge**: Client sync queue (`web/lib/syncQueue.ts`) silently stays local when `NEXT_PUBLIC_API_BASE_URL` is unset — add an explicit status badge / diagnostic in profile settings when a Google user is unsynced.

---

## 3. CORS, Headers & Edge Config Audit

| Layer | Current Config | Hardening Recommendation |
| --- | --- | --- |
| **`backend/main.py` CORS** | `allow_origins=cfg.cors_origins`, `allow_credentials=True`, explicit methods & headers (`Authorization`, `Content-Type`, `X-Requested-With`), `max_age=600`. No wildcard `*`. | Strong baseline. Keep `allow_credentials=True` paired strictly with explicit origin allowlist (`HT_CORS_ORIGINS`), never `*`. |
| **`vercel.json` & `web/vercel.json`** | Both now match (verified empty diff!). Sets `nosniff`, `DENY`, `no-referrer`, `COOP: same-origin`, `CORP: same-origin`, `HSTS: 63072000; includeSubDomains; preload`, strict CSP. | Add `Vary: Origin` if dynamically reflecting origins, and scope `Access-Control-*` headers specifically to `/api/(.*)` rather than static assets. Do **not** set static `Access-Control-Allow-Origin` on routes that may serve cookies from multiple approved origins. |
| **FastAPI Security Headers** | `HSTS` is 1 year without `preload`; `413` from `RequestBodyLimitMiddleware` bypasses `add_security_headers`. | Move security headers outside `RequestBodyLimitMiddleware` (pure ASGI wrapper), upgrade HSTS to `max-age=63072000; includeSubDomains; preload`, and keep `Cache-Control: no-store` on all personal/auth routes. |
| **CSPs & `connect-src`** | Allows `*.neon.tech`, `*.supabase.co`, `wss://*.supabase.co`, `*.onrender.com`, `*.railway.app`, `*.fly.dev`, `*.run.app`. | Keep locked; verify `script-src 'unsafe-inline'` can later tighten via Next.js nonce CSP when moving off static export. |

---

## 4. Database, PgBouncer, RLS & Backup Architecture

- **Connection Pooling (`backend/db.py`)**: Uses `psycopg_pool.ConnectionPool(min_size=1, max_size=8, kwargs={"row_factory": dict_row, "prepare_threshold": None, "connect_timeout": 10})` — **`prepare_threshold=None` is critical and correctly set** for Neon PgBouncer transaction pooling! Use the **pooled** URL (`-pooler...`) for API traffic and the **direct** URL strictly for migrations (`002..009`).
- **RLS + PgBouncer Safety Invariant**: Before enabling multi-household RLS:
  1. Provision separate roles: owner/migration role, non-owner `ht_runtime` (`NOBYPASSRLS`, `NOSUPERUSER`), `ht_catalog_writer` (catalog tables only), and read-only backup role.
  2. Inside every authenticated transaction, execute **`SELECT set_config('app.current_household_id', %s, true)`** (`is_local = true` / `SET LOCAL`) — **never** session-level `SET`, which leaks tenant context across pooled PgBouncer connections!
  3. Enable `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` on all user/household tables (leaving shared public `catalog_movies` / `catalog_embeddings` readable).
- **Schema Parity Needed for `009_hybrid_rag_fts_index.sql`**:
  - Add `original_title` (weight `'A'`) to `search_tsv` trigger so native/transliterated titles match reliably.
  - Add `is_dubbed BOOLEAN NOT NULL DEFAULT FALSE` and `audio_languages TEXT[] NOT NULL DEFAULT '{}'` (or rewrite `hybrid_rag.py` to query `metadata->>'is_dub'` safely).
  - Add `propensity DOUBLE PRECISION CHECK (propensity IS NULL OR (propensity > 0 AND propensity <= 1))` to `public.impressions` for unbiased offline SNIPS/DR evaluation.
- **TLS & Backups**: Upgrade `DATABASE_URL` from `sslmode=require` to `sslmode=verify-full` after verifying CA roots; schedule daily encrypted `pg_dump | age` backups via `tools/backup_postgres_s3.sh` to an external private bucket + quarterly isolated branch restore drills (current Free Neon plan lacks verified snapshots/schedules).

---

## 5. Security Audit Summary (OWASP ASVS / API Top 10)

### Verified Strengths
- **Auth & Password Storage**: Argon2id hashing (`backend/auth_passwords.py`), JWT `iss`/`aud`/`exp` validation, HttpOnly/Secure/SameSite refresh cookies + rotation + CSRF dependency on state-changing auth routes.
- **SQL & Deserialization Safety**: Strict `%s` parameterization everywhere, allowlisted profile column updates, zero `pickle`, JSONB-only bandit state hydration.
- **SSRF & AI Key Hygiene**: `sharedLinkResolver.ts` enforces strict HTTPS host allowlists, blocks IP literals, manually re-validates redirect hops, omits cookies, caps bytes/timeouts. Gemini keys pass via `x-goog-api-key` header (never query string).
- **Guest Isolation**: Enforced at both client (`getProfileStorageMode`) and DB (`chk_profiles_no_guest_id` rejecting `^guest[-_]`).

### Open Hardening Items
1. **Rotate compromised historical keystore** (still present in Git history even after `android-tv-app/` deletion in `a14118c`).
2. **Add SRI integrity hashes** to pinned external scripts in `remote.html` (`@supabase/supabase-js@2`).
3. **Fail closed on Redis auth rate-limit loss** in production (`backend/cache.py` currently warns and falls back to per-process memory, which weakens rate limits across multiple replicas — prefer shared DB limiter `004_rate_limit_and_security.sql` as fallback!).
4. **Update stale docs**: Remove resolved `/auth/profiles` enumeration finding from `DATABASE_SECURITY_PLAN.md` and remove deleted `android-tv-app/` paths from `SECURITY.md` (keeping historical keystore warning!).
5. **Automated secret scanning & action pinning**: Add `gitleaks` / secret scan + SHA-pinned GitHub Actions to CI.

---

## 6. Next-Level Recommendation System & Hybrid GraphRAG Roadmap

Building directly on the live `pgvector 0.8.7` + `halfvec(768)` + `search_tsv` stack and the research papers already synced in `Research`:

1. **Fix & Wire Hybrid RAG First**: Fix `dict_row` + `is_dubbed` in `backend/services/hybrid_rag.py` and call it from `catalog.py` (`/smart-search`) and `recommendations.py` (`/concierge`). Keep exact `halfvec(768)` scan while `K < 10,000` (`~2.0 MB` RAM, `<5 ms`); add `hnsw (embedding halfvec_cosine_ops)` + `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` once `K >= 10,000`.
2. **Lightweight Postgres GraphRAG (Zero New Infra)**: You don't need Neo4j yet at `K = 1,302`. Add a simple SQL edge expansion CTE over `(director, cast, franchise/collection, genre, mood)` so multi-hop queries (*"thrillers by directors who worked with this lead actor"*) join straight with `halfvec(768)` + `search_tsv` RRF!
3. **Dual-Horizon Recency Decay + Positive-Only Centroid**: Replace flat weights in `compute_user_taste_centroid()` with `short_term (half_life=5d)` vs `long_term (half_life=120d)` completion-weighted utility (`watched_full > 5★ > like > watchlist > share > click`). Keep negatives out of the positive embedding centroid — apply hard dislike blocklist + `gemini-decision-2` dislike-veto `noul` at rerank!
4. **Cross-Encoder / Calibrated Reranking (`SCaLR` + `LLM4Rerank` + `BGE-Reranker-v2-M3`)**: Anchor `gemini-decision-2` zero-output-token rubric scores to deterministic pointwise priors; enforce director/franchise spacing (`LLM-as-MMR`). Optionally benchmark `bge-reranker-v2-m3` offline for Telugu/Hindi/Malayalam/Tamil/English mixed queries.
5. **Contextual Bandit Calibration & Cold-Start Lift**: Add `hour_bucket`, `is_weekend`, and `device_class` (`tv`, `mobile`, `desktop`) to `LinUCBScorer` (Spotify pattern), and boost fresh (`<= 30d`) releases via residual content scores (Pinterest *Warmer for Less*, `arXiv:2512.17277`).
6. **Counterfactual Offline Evaluation (`IPS` / `SNIPS` / `DR`)**: Add `propensity` to `public.impressions` (Schnabel et al., `arXiv:1602.05352`) and gate champion promotion on both Temporal CV `NDCG@10` and clipped SNIPS.
7. **Long-Term Generative Horizon**: Keep `SASRec` (`arXiv:1808.09781`) causal mask clean for future `HSTU` (`arXiv:2402.17152`) pointwise attention, `TIGER` (`arXiv:2305.05065`) Semantic IDs at `>100k` titles, `OneRec` (`arXiv:2502.18965`) unified generation, and Netflix Foundation Model / GenRec A-SFT alignment.

---

## 7. Prioritized Execution Order

- **P0 (Immediate Bug Fixes — High ROI)**:
  1. Fix `dict_row` + `is_dubbed` / `audio_languages` + safe boolean cast + positive-only recency-decayed centroid in `backend/services/hybrid_rag.py` and add a real unit test using `dict_row`.
  2. Wire `hybrid_rag` into `backend/routers/catalog.py` & `backend/routers/recommendations.py`.
  3. Set `NEXT_PUBLIC_API_BASE_URL` on Vercel (or confirm target backend URL) so Google Auth ratings persist across devices.
- **P1 (Database, CORS & Security Hardening)**:
  1. Draft `010_hybrid_rag_columns_and_propensity.sql` (`is_dubbed`, `audio_languages`, `original_title` in `search_tsv`, `propensity` on `impressions`).
  2. Tighten `vercel.json` / `web/vercel.json` (`Access-Control-*` scoped to `/api/(.*)`), move FastAPI security headers outside `RequestBodyLimitMiddleware`, bump HSTS to `63072000; includeSubDomains; preload`.
  3. Configure non-owner `ht_runtime` (`NOBYPASSRLS`) + encrypted daily `pg_dump` backups + `sslmode=verify-full`.
- **P2 (RecSys Quality & GraphRAG)**:
  1. Add SQL GraphRAG multi-hop director/cast expansion + context-aware `LinUCBScorer` + `SNIPS/DR` offline evaluation + model weight caching per `(profile_id, event_count, last_event_id)`.

---

## 8. Primary References

- [OWASP REST Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)
- [FastAPI CORS Documentation](https://fastapi.tiangolo.com/tutorial/cors/)
- [Neon Connection Pooling & PgBouncer Guide](https://neon.com/docs/connect/connection-pooling)
- [pgvector Documentation (`halfvec`, HNSW, Iterative Scans)](https://github.com/pgvector/pgvector)
- [Netflix Tech Blog — Foundation Model for Personalized Recommendation](https://netflixtechblog.com/foundation-model-for-personalized-recommendation-1a0bd8e02d39)
- [Meta HSTU (`arXiv:2402.17152`)](https://arxiv.org/abs/2402.17152) · [Kuaishou OneRec (`arXiv:2502.18965`)](https://arxiv.org/abs/2502.18965) · [Pinterest *Warmer for Less* (`arXiv:2512.17277`)](https://arxiv.org/abs/2512.17277) · [TIGER (`arXiv:2305.05065`)](https://arxiv.org/abs/2305.05065)
- [SASRec (`arXiv:1808.09781`)](https://arxiv.org/abs/1808.09781) · [BERT4Rec (`arXiv:1904.06690`)](https://arxiv.org/abs/1904.06690) · [DeepFM (`arXiv:1703.04247`)](https://arxiv.org/abs/1703.04247) · [Schnabel IPS/DR (`arXiv:1602.05352`)](https://arxiv.org/abs/1602.05352)
- [SCaLR (`arXiv:2411.09724`)](https://arxiv.org/abs/2411.09724) · [LLM4Rerank (`arXiv:2502.18150`)](https://arxiv.org/abs/2502.18150) · [SimTok (`arXiv:2504.08742`)](https://arxiv.org/abs/2504.08742) · [CD-CGCN (`arXiv:2508.11239`)](https://arxiv.org/abs/2508.11239)
