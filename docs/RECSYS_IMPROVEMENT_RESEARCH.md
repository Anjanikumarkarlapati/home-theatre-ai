# Recommendation System, Hybrid RAG & Vector DB Improvement Research

**Date:** 2026-12-24  
**Repo Baseline:** `94c2a90` + `docs/SYSTEM_DESIGN.md`  
**Default NotebookLM Workspace:** `Research` (`notebooks/c378d730-701a-4956-9f96-d109304d1b64`)  
**Ground Truth Inputs Analyzed:** GitHub commit arc (`415efdb` → `94c2a90`), `docs/RECSYS_ARCHITECTURE.md`, `docs/DEEP_RESEARCH_AND_ROADMAP.md`, `docs/RECOMMENDATION_RESEARCH.md`, `docs/ARCHITECTURE_PLAN.md`, `recsys_models/*.py`, `backend/routers/recommendations.py`, and `neon/schema.sql`.

> **NotebookLM Disclosure:** All sources below are synced into the default **`Research`** notebook (`notebooks/c378d730-701a-4956-9f96-d109304d1b64`). Live `ask_notebook` Q&A currently returns `"Asking notebooks is currently available only to early-access users."`, so synthesis was performed directly from live codebase inspection, git history, local `.md` docs, and verified 2025–2026 primary sources.

---

## 1. Project Evolution Audit (GitHub History `415efdb` → `94c2a90`)

| Phase | Key Commits | Architectural Milestone |
| --- | --- | --- |
| **Stage 0 Foundation** | `650ae6e`, `a81ae70`, `691cc7c`, `964d358`, `555ea5e`, `60918d6` | Unified `bayesian_quality`, uncapped event store, hash-cached multilingual embeddings, Stage 0 hybrid RRF + LinUCB + calibrated MMR, expanding-window temporal CV. |
| **Multi-Model & Vector DB** | `3cccea1`, `0e191f1` | Added `recsys_models/` (`TwoTowerNCF`, `LSTMSequenceEncoder`, `SASRecEncoder`, `AdversarialHardNegativeSampler`, `GBDTMetaRanker`, `AgenticRAGRecommender`), FastAPI backend, Neon Postgres 17 `halfvec(768)` exact scan. |
| **Hybrid Cache & UX** | `ad02adc`, `0a22193`, `610a8d2`, `5fb01cd` | Redis hybrid cache, full-DB/Gemini/TMDB smart search, Muse agent, `Dubbed Movies` (Telugu), `Bedtime & Wind-Down` rail, `007`/`008` Neon migrations. |
| **Current Gaps (`94c2a90`)** | Local audit | Python-side TF-IDF lexical retrieval (no Postgres `tsvector` + GIN), no `propensity` logging for counterfactual IPS/SNIPS eval, single-horizon event decay, stateless per-request refit of neural/GBDT stages, and no `pgvector 0.8+` iterative-scan migration trigger. |

---

## 2. Current Hybrid RAG + Vector DB Codebase Audit

### Strengths Already Shipped
- **Vector storage (`neon/schema.sql`)**: `public.catalog_embeddings` stores L2-normalized `halfvec(768)` embeddings (`gemini-embedding-001`), using **exact scan** intentionally while `K < 10,000` (`~1,302` titles — zero recall loss, `<15 ms`, no HNSW memory/recall penalty).
- **Safe fallbacks (`backend/routers/recommendations.py`)**: `SAVEPOINT`-guarded `halfvec(768)` scan falls back gracefully if `pgvector` or embeddings are absent. Parameterized `%s` SQL everywhere.
- **Multi-source retrieval (`recsys_models/candidate_retrieval.py`)**: Cheap O(N) `argpartition` funnel (~300 candidates) across taste vector dot-product, director/cast affinity, trending/Bayesian quality, and cross-language Muse novelty.
- **Agentic RAG (`recsys_models/agentic_rag.py`)**: 4-step deterministic loop (`parse_intent` → `hybrid_retrieve` → `self_critique` → `generate_explanations`) enforcing word-boundary regexes, `year >= 2000`, `is_released`, zero hallucinated IDs, zero disliked leakage, and optional `gemini-3.8-flash` via `x-goog-api-key` header.
- **Online Bandit Serialization (`recsys_models/ensemble.py`)**: Safe JSONB persistence (`ridge_w`, `linucb_a`, `linucb_b`) in `public.profile_model_state` (zero pickle).

### Concrete Architectural Gaps Found
1. **Split Lexical + Dense Hybrid Retrieval**: Lexical BM25/TF-IDF currently executes in Python (`TfidfVectorizer` inside `agentic_rag.py`). Moving lexical search into Postgres (`tsvector` + GIN) lets **one SQL round-trip** fuse `ts_rank_cd` + `halfvec(768)` cosine distance via **Reciprocal Rank Fusion (RRF)**.
2. **Missing `pgvector 0.8+` Iterative Scan Migration Path**: Once `K >= 10,000` (e.g., adding global catalogs/series/episodes), naive filtered HNSW under-returns rows. Plan `hnsw (embedding halfvec_cosine_ops)` + `SET hnsw.iterative_scan = 'relaxed_order'`.
3. **No Propensity Logging (`p_log`)**: `public.impressions` records `surface`, `position`, `tmdb_id`, `score`, `model_version`, `is_explore`, `clicked`, and `dwell_ms`, but lacks `propensity DOUBLE PRECISION` — blocking unbiased **SNIPS / Doubly Robust (DR)** offline policy evaluation.
4. **Single-Horizon Recency Decay (`recsys_models/_features.py:548`)**: One uniform decay scale conflates ephemeral late-night mood intent with multi-year cinema taste.
5. **Stateless Refit Latency**: `PersonalRecSysPipeline.recommend()` hydrates `LinUCB` state, yet neural (`TwoTowerNCF`, `LSTM`, `SASRec`) and `GBDTMetaRanker` weights refit statelessly on demand (~`474–774 ms` warm on CPU).
6. **Pre-filtered Anchor Loss**: When `lang`/`platform`/`max_runtime` filters are applied prior to retrieval, cross-language user anchors (e.g., a Telugu user who loved *Interstellar* or *Manjummel Boys*) can drop out of the taste vector construction.
7. **Cosine-Only Diversity Penalty**: Pure plot-embedding MMR can place two movies by the same director, franchise, or identical trope adjacent in the top 10.
8. **Missing Short-Form → Long-Form Adapter**: Shared Instagram Reels / YouTube Shorts / TikTok signals should apply damped genre/mood projection (`0.35–0.5x`) rather than overweighting raw short-form taps.

---

## 3. Past, Present & Future RecSys Research Lineage (Verified Sources)

| Era | Paper / Blog | Verified Link | Core Idea | Home Theatre AI Takeaway |
| --- | --- | --- | --- | --- |
| **Past (Foundations)** | **MMR** (Carbonell & Goldstein, 1998) | [CMU PDF](https://www.cs.cmu.edu/~jgc/publication/The_Use_MMR_Diversity_Based_LTMIR_1998.pdf) | Greedy relevance vs cosine redundancy reranking | Baseline diversity layer; upgrade to facet-level (director/franchise) redundancy |
| **Past (Foundations)** | **IPS / Doubly Robust** (Schnabel et al., 2016) | [arXiv:1602.05352](https://arxiv.org/abs/1602.05352) | Treats recommendations as causal treatments; debiasing offline eval with propensity weights | Add `propensity` column to `public.impressions` for SNIPS/DR gating |
| **Past (Foundations)** | **YouTube DNN** (Covington et al., 2016) | [Google Research](https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/) | Two-stage retrieval + weighted watch-time ranking | Exact `halfvec(768)` + weighted completion utility (`watched_full > rated_high > like`) |
| **Past (Foundations)** | **DeepFM** (Guo et al., 2017) | [arXiv:1703.04247](https://arxiv.org/abs/1703.04247) | Factorization Machines + MLP for sparse feature crosses | Lightweight interaction crosses (`lang × genre × device × hour`) in ranker |
| **Past (Sequential)** | **SASRec** (Kang & McAuley, 2018) | [arXiv:1808.09781](https://arxiv.org/abs/1808.09781) | Unidirectional causal self-attention for next-item prediction | Already in `recsys_models/sasrec_transformer.py` (keep causal mask strict) |
| **Past (Sequential)** | **BERT4Rec** (Sun et al., 2019) | [arXiv:1904.06690](https://arxiv.org/abs/1904.06690) | Bidirectional Cloze masking for sequence representations | Useful offline pretraining objective for sparse multi-device histories |
| **Present (Generative)** | **TIGER** (Rajput et al., 2023) | [arXiv:2305.05065](https://arxiv.org/abs/2305.05065) | Quantized **Semantic IDs** (RQ-VAE) for generative retrieval | Future compact tokenization path if catalog exceeds 100k titles |
| **Present (Generative)** | **Meta HSTU** (2024) | [arXiv:2402.17152](https://arxiv.org/abs/2402.17152) | Pointwise sequential transduction attention replacing softmax | Drop-in architecture research target as event volume scales |
| **Present (Reranking)** | **SCaLR** (Nov 2024) | [arXiv:2411.09724](https://arxiv.org/abs/2411.09724) | Pointwise-anchored calibration for listwise LLM reranking | Anchor `gemini-decision-2` batch scores to deterministic base prior |
| **Present (Reranking)** | **LLM4Rerank** (Feb 2025) | [arXiv:2502.18150](https://arxiv.org/abs/2502.18150) | Multi-objective auto-reranking (accuracy, diversity, fairness) | Per-rail rubric weights (*Bedtime* vs *Dubbed Movies* vs *Home*) |
| **Present (Generative)** | **Kuaishou OneRec** (2025) | [arXiv:2502.18965](https://arxiv.org/abs/2502.18965) / [arXiv:2506.13695](https://arxiv.org/abs/2506.13695) | Unifies retrieve-and-rank with generative model + RL alignment | Long-term blueprint; retain fast deterministic CPU funnel for `K < 10k` |
| **Present (Safety)** | **SimTok** (Apr 2025) | [arXiv:2504.08742](https://arxiv.org/abs/2504.08742) | Simulates short-video filter bubbles with LLM agents | Dampen high-frequency Shorts/Reels/TikTok clicks (`0.35–0.5x`) |
| **Present (Diversity)** | **CD-CGCN** (Aug 2025) | [arXiv:2508.11239](https://arxiv.org/abs/2508.11239) | Community-aware diversity mitigation against filter bubbles | Enforce `>= 20%` cross-cluster exploration via `LinUCBScorer` |
| **Future (Foundation)** | **Netflix Foundation Model & GenRec** (2025–2026) | [Netflix TechBlog](https://netflixtechblog.com/foundation-model-for-personalized-recommendation-1a0bd8e02d39) | Autoregressive sequence foundation model; 3 integration modes (**embeddings, subgraph, fine-tuning**); A-SFT alignment | Reuse frozen user/item embeddings across surfaces; align to satisfaction over raw CTR |
| **Future (Cold Start)** | **Pinterest *Warmer for Less*** (Dec 2025) | [arXiv:2512.17277](https://arxiv.org/abs/2512.17277) | Residual non-historical feature paths + score regularization for fresh items | Boost fresh (`<= 30d`) OTT releases without letting popularity priors bury gems |
| **Future (Vector/Hybrid)** | **pgvector 0.8+ Iterative Scans + `halfvec` + RRF** | [pgvector](https://github.com/pgvector/pgvector) / [Crunchy Data](https://www.crunchydata.com/blog/pgvector-0-8-0-iterative-index-scans) | FP16 `halfvec` + `hnsw.iterative_scan = 'relaxed_order'` + single-SQL BM25/RRF | Add `tsv tsvector ('simple')` + GIN now; enable HNSW iterative scan at `K >= 10k` |
| **Future (Calibration)** | **Spotify Contextual Bandit Calibration** | [Spotify Research](https://research.atspotify.com/) | Contextual bandits dynamically tune content mix by time & device | Add `hour_bucket`, `is_weekend`, `device_class` (`tv`/`mobile`/`desktop`) to `LinUCBScorer` |

---

## 4. Target Hybrid RAG + Vector DB + RecSys Architecture

```mermaid
flowchart TD
    Req["User Request / Surface\n(home / search / bedtime / dubbed / concierge)"] --> Ctx["Context Builder\n(device_class + hour_bucket + lang_lock)"]
    Ctx --> FullCat["Full Positive Anchor History\n(never pre-filtered by lang/OTT)"]

    subgraph Retrieval["Stage 1: Single-Round-Trip Hybrid Retrieval (Neon Postgres)"]
        FTS["Lexical Retriever\ntsvector + GIN (ts_rank_cd)"]
        Vec["Dense Vector Retriever\nhalfvec(768) exact (<10k)\nor HNSW + iterative_scan (>=10k)"]
        RRF["SQL Reciprocal Rank Fusion\n1 / (60 + rank_lex) + 1 / (60 + rank_vec)"]
        FTS --> RRF
        Vec --> RRF
    end

    FullCat --> Retrieval
    RRF -->|"Top 200-300 candidates"| HardFilter["Hard Safety & Negative Gates\n(year>=2000, is_released, dislike blocklist)"]
    HardFilter --> Ranker["Stage 2: Multi-Model Scorer\n(Dual-Horizon Decay + Cached Weights\nTwoTower/NCF + LSTM/SASRec + HistGBDT + Context-LinUCB)"]
    Ranker --> Rerank["Stage 3: Calibrated Reranker\n(Pointwise-Anchored gemini-decision-2\n+ Facet/Director/Franchise LLM-as-MMR)"]
    Rerank --> Log["Impression Logger\n(surface, position, score, is_explore, propensity p_log)"]
    Log --> Eval["Offline Gate\n(Temporal CV NDCG@10 + SNIPS/DR)"]
```

---

## 5. Prioritized 8-Point Upgrade Plan

| Priority | Upgrade | Exact Files / DB Changes | Binary Pass/Fail Acceptance Check |
| --- | --- | --- | --- |
| **P0** | **Postgres Hybrid `tsvector` + RRF SQL Retrieval** | New `neon/migrations/009_hybrid_fts_and_propensity.sql` adding generated `tsv` (`A`: title/original_title, `B`: director/cast/genres/moods, `C`: overview) + GIN index; add `hybrid_search_catalog()` in `backend/services/movie_search.py`. | Single SQL query returns fused lexical + `halfvec(768)` top-50 in `<25 ms` on exact matches (`RRR`, `MAD`, `12th Fail`) and semantic queries. |
| **P0** | **Log Propensity `p_log` for SNIPS / DR Eval** | Same `009` migration: `ALTER TABLE public.impressions ADD COLUMN IF NOT EXISTS propensity DOUBLE PRECISION CHECK (propensity IS NULL OR (propensity > 0 AND propensity <= 1));` + update `backend/routers/events.py` & `recsys_models/offline_eval.py`. | `offline_eval.py` computes clipped SNIPS & DR estimates cleanly with unit tests covering biased logging policies. |
| **P1** | **Dual-Horizon Exponential Recency Decay** | `recsys_models/_features.py` & `recsys_models/ensemble.py`: split event weights into `short_term` (`half_life = 5d`) and `long_term` (`half_life = 120d`), weighted by completion utility (`watched_full > 5★ > like > watchlist_add > share_add > click`). | Recent binge shifts `short_term` rails without erasing long-term favorites in ablation test. |
| **P1** | **Preserve Unfiltered Cross-Language Anchors** | `backend/routers/recommendations.py`: build user taste vector & `pos_ids` from full catalog before applying `lang`/`platform`/`max_runtime` candidate filters. | Filtering Telugu user to `lang=hi` still preserves Telugu anchor similarity signal. |
| **P1** | **Model Weight Cache per `(profile_id, last_event_id)`** | `backend/recsys_runtime.py` & `recsys_models/ensemble.py`: cache fitted score artifacts safely (zero pickle — JSONB or in-memory TTL dict keyed by `(profile_id, event_count, last_event_id)`). | Warm repeated `recommend()` drops from `~597 ms` to `<50 ms` deterministic CPU scoring. |
| **P2** | **Context-Aware `LinUCBScorer` Calibration (Spotify Pattern)** | `recsys_models/gbdt_ranker.py`: append `hour_bucket` (`morning`, `evening`, `bedtime`), `is_weekend`, and `device_class` (`tv`, `mobile`, `desktop`) features. | Bedtime TV context measurably raises calm/shorter picks vs weekday mobile afternoon context. |
| **P2** | **Facet-Level Diversity (`LLM-as-MMR`) + Cold-Start Residual Boost** | `recsys_models/ensemble.py` & `web/lib/decisionClient.ts`: cap max 1 same-director / same-franchise item in top 5; add fresh-release (`<= 30d`) residual score bonus (Pinterest *Warmer for Less*). | Zero back-to-back duplicate directors/franchises in top 10; fresh releases appear in top 20 without bypassing quality floors. |
| **P3** | **`pgvector 0.8+` HNSW + Iterative Scan Trigger (`K >= 10k`)** | Documented activation migration once `catalog_movies` crosses `10,000` rows: `CREATE INDEX ... USING hnsw (embedding halfvec_cosine_ops) WITH (m=16, ef_construction=64);` + `SET LOCAL hnsw.iterative_scan = 'relaxed_order';`. | Filtered recall@20 stays `>= 0.95` even with restrictive `lang` + `platform` filters. |

### Draft SQL Snippet (`neon/migrations/009_hybrid_fts_and_propensity.sql` — do NOT apply to live DB without approval)
```sql
ALTER TABLE public.catalog_movies
  ADD COLUMN IF NOT EXISTS tsv tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(director, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(overview, '')), 'C')
  ) STORED;

CREATE INDEX IF NOT EXISTS idx_catalog_movies_tsv
  ON public.catalog_movies USING gin (tsv);

ALTER TABLE public.impressions
  ADD COLUMN IF NOT EXISTS propensity DOUBLE PRECISION
  CHECK (propensity IS NULL OR (propensity > 0 AND propensity <= 1));
```
*(Uses `'simple'` text search config intentionally so Telugu/Hindi/Malayalam/Tamil/English transliterated tokens like `RRR`, `MAD`, `KGF`, `Premalu`, and `Manjummel` are not mangled by English stemming.)*

---

## 6. Primary Sources & References (Synced to `Research` Notebook)

- [Netflix Tech Blog — Foundation Model for Personalized Recommendation](https://netflixtechblog.com/foundation-model-for-personalized-recommendation-1a0bd8e02d39)
- [Meta AI — HSTU (*Actions Speak Louder than Words*, arXiv:2402.17152)](https://arxiv.org/abs/2402.17152)
- [Kuaishou — OneRec (arXiv:2502.18965)](https://arxiv.org/abs/2502.18965) & [Technical Report (arXiv:2506.13695)](https://arxiv.org/abs/2506.13695)
- [TIGER — Recommender Systems with Generative Retrieval (arXiv:2305.05065)](https://arxiv.org/abs/2305.05065)
- [Pinterest — *Warmer for Less* Cold-Start Recommendations (arXiv:2512.17277)](https://arxiv.org/abs/2512.17277)
- [SimTok — Filter Bubble Simulation (arXiv:2504.08742)](https://arxiv.org/abs/2504.08742)
- [CD-CGCN — Community-Aware Diversity (arXiv:2508.11239)](https://arxiv.org/abs/2508.11239)
- [SCaLR — Self-Calibrated Listwise Reranking (arXiv:2411.09724)](https://arxiv.org/abs/2411.09724)
- [LLM4Rerank — Multi-Objective Auto-Reranking (arXiv:2502.18150)](https://arxiv.org/abs/2502.18150)
- [SASRec — Self-Attentive Sequential Recommendation (arXiv:1808.09781)](https://arxiv.org/abs/1808.09781)
- [BERT4Rec — Bidirectional Sequential Recommendation (arXiv:1904.06690)](https://arxiv.org/abs/1904.06690)
- [DeepFM — Factorization-Machine Neural CTR (arXiv:1703.04247)](https://arxiv.org/abs/1703.04247)
- [Schnabel et al. — Recommendations as Treatments / IPS & DR (arXiv:1602.05352)](https://arxiv.org/abs/1602.05352)
- [YouTube DNN — Covington, Adams, & Sargin (2016)](https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/)
- [MMR — Carbonell & Goldstein (1998)](https://www.cs.cmu.edu/~jgc/publication/The_Use_MMR_Diversity_Based_LTMIR_1998.pdf)
- [pgvector Documentation — `halfvec`, HNSW & Iterative Index Scans (v0.8+)](https://github.com/pgvector/pgvector)
- [Crunchy Data — Iterative Index Scans in pgvector 0.8](https://www.crunchydata.com/blog/pgvector-0-8-0-iterative-index-scans)
- [Spotify Research — Calibrated Recommendations via Contextual Bandits](https://research.atspotify.com/)
