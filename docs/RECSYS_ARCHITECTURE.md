# Recommendation System Architecture

Home Theatre AI combines a static-friendly TV/web client with a FastAPI personalization backend on Neon Lakebase Postgres 17 and a modular Python ensemble (`recsys_models`). This document describes the data flow, model families, cold-start gates, latency/memory budgets, security boundaries, and current tooling constraints.

## System Data Flow

```mermaid
flowchart TD
    Client["Client (index.html / Android TV WebView)"] -->|"HTTPS + Bearer HT_API_TOKEN"| API["FastAPI (/api/v1)"]
    API --> Profiles["Profiles / Events / Catalog Routers"]
    API --> RecRouter["Recommendations & Concierge Router"]
    Profiles --> DB["Neon Lakebase Postgres 17"]
    RecRouter -->|"1. Verify profile & load user_events"| DB
    RecRouter -->|"2. Parameterized catalog_movies query"| DB
    RecRouter -->|"3. Exact halfvec(768) scan (K < 10,000)"| Vec["catalog_embeddings (pgvector)"]
    Vec -.->|"Savepoint fallback if missing"| RecRouter
    RecRouter --> Pipeline["PersonalRecSysPipeline (recsys_models.ensemble)"]
    Pipeline --> Gate{"Cold-Start Gate (event count)"}
    Gate -->|"< 3 events"| Cold["Calibrated Priors + MMR"]
    Gate -->|"3-14 events"| Warm["Two-Tower/NCF + LinUCB + Hard Negs"]
    Gate -->|">= 15 events"| Full["Full Ensemble + Seq (LSTM/SASRec) + Meta-Ranker"]
    Pipeline --> Rag["Agentic RAG Concierge (optional Gemini 3.8 Flash)"]
    Pipeline -->|"Upsert top-N"| Persisted["public.profile_recommendations"]
    Persisted --> DB
    RecRouter -->|"Ranked JSON + trace + model_scores"| Client
```

### Request Flow

1. **Generate (`POST /api/v1/profiles/{profile_id}/recommendations/generate`)**
   - Authenticates via `require_api_token` (constant-time `hmac.compare_digest` when `HT_API_TOKEN` is configured).
   - Verifies `profile_id` exists in `public.profiles` (`404` otherwise).
   - Loads append-only `public.user_events` ordered by `created_at ASC` to preserve temporal order.
   - Queries `public.catalog_movies` with parameterized `WHERE` clauses (`lang`, `platform`, `max_runtime`, hard `LIMIT 10000`).
   - Performs an exact `halfvec(768)` scan of `public.catalog_embeddings` inside a Postgres `SAVEPOINT`; falls back cleanly to catalog-only scoring if `pgvector` or embeddings are absent.
   - Executes `PersonalRecSysPipeline.recommend(...)` and upserts top-N ranked rows into `public.profile_recommendations` (optionally replacing prior rows).
2. **Concierge (`POST /api/v1/profiles/{profile_id}/concierge`)**
   - Validates bounded natural-language `query` (`1..400` chars), filters, `top_k` (`1..50`), and `use_llm` (default `false`).
   - Runs `PersonalRecSysPipeline.recommend(..., query=query, use_llm=use_llm)` grounded strictly to retrieved catalog IDs.
   - Returns grounded picks, `parsed_constraints`, `critique_trace`, `active_models`, `model_version`, and `latency_ms`.

## Model Families and Budgets

Exact `halfvec(768)` vector scans are used intentionally without HNSW while catalog size stays below `K = 10,000` movies (~1,302 unique titles currently in `.catalog_cache.json`).

| Model Family | Primary Inputs | Cold-Start Gate | Role in Pipeline | Target Latency / Memory Budget |
| :--- | :--- | :--- | :--- | :--- |
| **Two-Tower + NCF** | Profile interaction vectors, movie metadata, `halfvec(768)` embeddings | `>= 3` events | Dense retrieval and non-linear user-item affinity scoring | `< 15 ms` score / `< 8 MB` RAM |
| **LSTM / RNN** | Chronological watch/like/rate event sequence | `>= 15` events | Captures short-term session and mood transitions | `< 10 ms` score / `< 6 MB` RAM |
| **SASRec Transformer** | Self-attention over recent interaction history | `>= 15` events | Captures long-range multi-session taste shifts | `< 15 ms` score / `< 10 MB` RAM |
| **IRGAN / CFGAN Hard Negatives** | Dislikes, skips, low ratings, unclicked exposed items | `>= 3` events | Supplies informative negative samples to sharpen ranking margins | Offline / fit step (`< 100 ms`) |
| **XGBoost / HistGBDT Meta-Ranker** | Base model scores, popularity priors, freshness, language/platform match | `>= 15` events | Combines heterogeneous signals (`HistGradientBoostingRegressor` fallback when `xgboost` is unavailable) | `< 15 ms` score / `< 12 MB` RAM |
| **LinUCB Bandit** | Candidate context vectors, ridge state (`profile_model_state`) | `>= 3` events | Balances exploitation and controlled exploration across rails | `< 5 ms` score / `< 2 MB` RAM |
| **Calibrated MMR** | Ranked scores, genre/mood/language distributions | All stages (`< 3`, `3-14`, `>= 15`) | Enforces list diversity and prevents single-genre collapse | `< 5 ms` rerank / `< 2 MB` RAM |
| **Agentic RAG (+ Gemini 3.8 Flash optional)** | User query, parsed constraints, catalog subset, critique trace | All stages (when `query` provided) | Natural-language constraint parsing, candidate grounding, self-critique (`use_llm=false` deterministic default) | `< 25 ms` deterministic; network-bound when `use_llm=true` |

Total CPU target per profile at `K ~ 1,300`: `< 2 s` fit (warm/full) and `< 50 ms` deterministic scoring without LLM calls.

## Database Tables Touched

| Table | Purpose |
| :--- | :--- |
| `public.profiles` | Existence check and primary-profile invariants |
| `public.user_events` | Chronological implicit/explicit interaction stream |
| `public.catalog_movies` | Filterable catalog metadata (`genres`, `moods`, `platforms`, `director`, JSONB `metadata` for `keywords`, `cast`, `runtime`, `overview`) |
| `public.catalog_embeddings` | Optional L2-normalized `halfvec(768)` embeddings (`gemini-embedding-001`) |
| `public.profile_recommendations` | Persisted top-N ranked snapshot per profile |
| `public.profile_model_state` | Reserved for persisted Ridge / LinUCB state (`linucb_a`, `linucb_b`, `ridge_w`) |

## Catalog Seeding

`backend/seed_catalog.py` upserts `.catalog_cache.json` into `public.catalog_movies`, storing top-level searchable columns plus `keywords`, `cast`, `runtime`, `overview`, `release_date`, `mood_scores`, `edge_score`, `is_dub`, `is_family_safe`, and `is_released` inside `metadata` JSONB. If `.embedding_cache.json` exists locally, `seed_embeddings_from_cache(...)` hashes each movie via `embeddings.build_item_text`, validates finite `768`-dim vectors, L2-normalizes them, and upserts them into `public.catalog_embeddings` inside a savepoint.

## Security Boundaries

- **Authentication**: Both `/api/v1/profiles/{profile_id}/recommendations/generate` and `/api/v1/profiles/{profile_id}/concierge` are mounted under `api_deps = [Depends(require_api_token)]`. Bearer tokens are compared with `hmac.compare_digest`.
- **SQL Injection Defense**: Every SQL query uses `%s` placeholders via `psycopg` 3. Dynamic `WHERE` clauses assemble only static SQL fragments with bound parameters; `max_runtime` guards JSONB regex casting (`^[0-9]+$`) before `::int`.
- **Input Validation**: `profile_id` enforces `^[a-zA-Z0-9_-]+$` (`1..64` chars). Pydantic v2 bounds `query` (`max_length=400`), `lang` (`max_length=12`), `platform` (`max_length=60`), `top_k` (`1..100` generate, `1..50` concierge), and `max_runtime` (`1..600`).
- **Secret Handling**: Gemini calls (when `use_llm=true`) must pass keys via the `x-goog-api-key` header, never URL query strings or client code. FastAPI `psycopg.Error` handlers suppress raw SQL, DSNs, and stack traces from HTTP responses.
- **No Untrusted Deserialization**: Vector text parsing strips brackets and parses floats directly without `eval`, `exec`, or `pickle`.
- **Graceful Degradation**: Missing `pgvector` extension or empty `catalog_embeddings` triggers a `SAVEPOINT` rollback and falls back to catalog-only ranking without aborting the request transaction.

## Unavailable Tooling Notes

- **`people-data` MCP**: Not connected in this environment, so external cast/crew enrichment was not queried through it. Catalog seeding relies strictly on fields already present in `.catalog_cache.json`.
- **`coderabbit-secure` MCP**: Hosted CodeRabbit MCP is unavailable in this environment. Security review is performed locally via static audit rules covering SQL parameterization, auth enforcement, Pydantic bounds, header-based secret handling, and error suppression.


## 2026-12-30 RecSys, ReACT Harness & Client Embeddings Sync (`egm-lite`)
- **Offline + Online Semantic Similar Movie Prediction**: `tools/export_web_catalog.py` exports quantized int8 `web/public/data/embeddings.bin` directly from Neon `catalog_embeddings` (`halfvec(768)` -> unit-L2 int8, `max_cos_err < 0.002`). `web/lib/clientEmbeddings.ts` computes `<2ms` in-browser cosine similarity boosts (working offline & on GitHub TV Pages), fused with live `/api/similar` `pgvector` `semanticBoostById` inside `SimilarPodiumView.tsx` -> `rankSimilarMovies()`.
- **ReACT Adaptive User Behavior Retrieval (AUBR) Custom "For You" Harness**: `web/lib/decisionClient.ts` (`retrieveRelevantUserReactions`) dynamically retrieves top recency/overlap-weighted 4–5★ loved anchors and 1–2★ disliked counter-examples for each candidate batch and sends them to `/api/recs/decision-rerank/`, which pins a static rubric prefix (Gemini implicit prefix caching) and scores `fit_`, `alike_`, `cat_`, and `veto_` rubrics. `web/lib/tasteEngine.ts` adds `extractMultiInterestClusters()` + optional `semanticBoostById` fusion for balanced multi-interest Home feeds.
- **Calibrated Classifier & Hybrid RAG**: `telugu_classifier.py` uses an L2-regularized temperature-calibrated `LogisticRegression` student (reducing extreme saturation `88.8% -> 7.1%`, social gold F1 `0.580 -> 0.605`); `recsys_models/agentic_rag.py` adds NFKD/Indic vowel-folded anchor matching, SSCC score calibration, 1-step CRAG retry, semantic cache, and popularity-selective 1–2 hop GraphRAG.
