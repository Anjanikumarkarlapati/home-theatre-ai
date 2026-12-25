# Home Theatre AI — Hybrid RAG, Vector DB & Agentic RecSys System Design

> Status: Implemented & wired to live Neon Postgres (`pgvector 0.8.7`, `halfvec(768)`, 1,302 `catalog_movies`) — 2026-12-24.

## 1. End-to-End Architecture

```mermaid
flowchart LR
    U["User Query / Persona (TV, Phone, Laptop)"] --> NLU["Intent & Constraint Parser (gemini-helium / deterministic)"]
    NLU --> EMB["Query Embedding (gemini-embedding-001, 768d L2)"]
    NLU --> FTS["Lexical Query (websearch_to_tsquery)"]

    subgraph NEON["Central Neon Postgres (pgvector 0.8.7)"]
        CE["catalog_embeddings (halfvec(768))"]
        CM["catalog_movies (1,302 rows + search_tsv GIN)"]
        PR["profile_ratings / profile_movie_lists / share_history"]
        PR --> CENT["User Taste Centroid (pos - alpha*neg)"]
    end

    EMB --> DENSE["Dense Branch (cosine <=>, exact scan K<10k)"]
    CENT --> DENSE
    CE --> DENSE
    FTS --> LEX["Lexical Branch (ts_rank_cd BM25-style)"]
    CM --> LEX

    DENSE --> RRF["Reciprocal Rank Fusion (k=60)"]
    LEX --> RRF

    RRF --> CRITIC["Agentic Self-Critic (year>=2000, released, zero-dislike, lang/dub scope, diversity)"]
    CRITIC --> DEC["Gemini Decisions API (gemini-decision-2: rubric score + dislike-veto noul)"]
    DEC --> OUT["Ranked Carousel + Grounded Explanations"]
```

## 2. Database & Vector Layer (Neon Postgres)
- **`public.catalog_movies`**: 1,302 rows with `search_tsv tsvector` maintained by `neon/migrations/009_hybrid_rag_fts_index.sql` (weights: `title` = A, `director` + `genres` + `moods` + `cast` = B, `overview` = C) and GIN index `idx_catalog_movies_search_tsv`.
- **`public.catalog_embeddings`**: `halfvec(768)` L2-normalized `gemini-embedding-001` vectors keyed by `tmdb_id` + SHA-256 `content_hash` (idempotent incremental refreshes via `tools/populate_neon_embeddings.py`).
  - **Storage math**: `1,302 × 768 × 2 bytes ≈ 2.0 MB` (`halfvec`). Exact cosine scan takes `<5 ms` — zero HNSW recall loss while `K < 10,000` (switch to HNSW `halfvec_cosine_ops` once `K >= 10,000`).
- **Central Google Profile State** (strictly isolated from `^guest[-_]` device-local guests):
  - `profiles` (`account_type='google'`, `auth_provider='google'`, `chk_profiles_no_guest_id`)
  - `profile_ratings`, `profile_movie_lists` (`like`, `dislike`, `ignored`, `watched`, `watchlist`), `profile_in_progress`, `profile_pending_shares`, `profile_share_history`
  - **Write safety**: `PUT /profiles/{id}/state` uses non-destructive `ON CONFLICT ... DO UPDATE` upserts (timestamp-guarded on ratings), and client hydration always runs `mergeProfileData(remote, local)`.

## 3. Retrieval & Fusion Math
1. **Dense Vector Score**: `s_dense = 1 - (embedding <=> q_vec)` where `q_vec = normalize(w_q * v_query + w_u * v_user_centroid)`.
   - `v_user_centroid = normalize(Σ w_pos * v_i - α * Σ w_neg * v_j)` using exponential recency decay over `profile_ratings` (4–5★ positive, 1–2★ negative), `like`, `watchlist`, and `dislike`.
2. **Lexical Score**: `s_lex = ts_rank_cd(search_tsv, websearch_to_tsquery('simple', query))`.
3. **Reciprocal Rank Fusion (RRF)**:
   `RRF(d) = 1 / (60 + rank_dense(d)) + 1 / (60 + rank_lex(d))`
4. **Ensemble Prior** (existing `recsys_models/ensemble.py`): Two-Tower NCF + SASRec + LSTM + GAN hard negatives + GBDT/LinUCB + Muse cross-language bridge + MMR diversity.

## 4. Modern GenAI & Agentic AI Stack
| Stage | Component | Model / Mechanism | Safety / Invariant |
|---|---|---|---|
| **Voice Capture** | `useGeminiVoiceMic.ts` + `/api/nlp/transcribe` | `gemini-3.5-transcribe` (`v1beta`) | `AudioContext.resume()`, zero-gain sink, 5 MB/MIME allowlist, 15 req/min IP limit |
| **Intent Parsing (NLU)** | `/api/nlp/nlu` + `agentic_rag.py` | `gemini-helium` / deterministic regex | Word-boundary `(?<!\w)...(?!\w)` for short tokens (`te`, `aha`, `RRR`) |
| **Hybrid Retrieval** | `backend/services/hybrid_rag.py` | `pgvector halfvec(768)` + GIN `tsvector` + RRF | Parameterized SQL (`%s`), `SAVEPOINT` fallback, zero hallucinated IDs |
| **Agentic Self-Critic** | `AgenticSelfCritic` | Deterministic verifier loop | Enforces `year >= 2000`, `is_released`, zero disliked/ignored leakage, Telugu-dub isolation to `te`, director cap |
| **Calibrated Reranker** | `/api/recs/decision-rerank` | `gemini-decision-2` (`v1beta`) | Zero-output-token batch rubric `score` + dislike-veto `noul`, 30 req/min IP limit |
| **Grounded NLG** | `/api/nlp/nlg` + `agentic_rag.py` | Streaming grounded summary | Cites only verified catalog IDs and real OTT availability |
| **Social Link Vision** | `/api/resolve-shared-link` | OG/oEmbed + Gemini Vision fallback | Strict HTTPS host allowlist, auto-add + history (no options modal), image bytes never stored |

## 5. Offline Evaluation & Latency Budgets
- **Retrieval targets**: `Recall@20 >= 0.85` on `data/golden_retrieval_te_hi_en.json`, `NDCG@10` lift over lexical-only baseline, zero disliked-item leakage (`0.0%`).
- **Latency budget**: Vector + FTS RRF `<40 ms` (Neon warm), `AgenticSelfCritic` `<5 ms`, `gemini-decision-2` batch rerank `~150–400 ms` non-blocking progressive refinement.

## 6. Previous Google Account Data Recovery Note
- Live Neon audit (`2026-12-24`) confirmed `neondb` had **0** ratings/list/event rows for the two real Google Auth users (`Prudhvi Reddy`, `Anjani Kumar`) because `NEXT_PUBLIC_API_BASE_URL` was unset on Vercel/local builds — their past ratings never left browser `localStorage`.
- Both Google accounts are now provisioned in `public.profiles` (`g_0a11340193334ad9`, `g_a0d1229c26394ad9`), destructive `DELETE`-then-`INSERT` wipes in `profiles.py` are replaced with non-destructive upserts, and client hydration always merges local + remote state.
- Any past ratings still stored in a user's laptop/phone `localStorage` will merge into Neon once `NEXT_PUBLIC_API_BASE_URL` is configured on Vercel (or a direct Next.js `/api/profile/state` Neon route is enabled).
