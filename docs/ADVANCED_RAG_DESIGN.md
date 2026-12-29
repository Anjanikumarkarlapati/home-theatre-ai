# CineQ Advanced RAG Architecture & Benchmark Report

> Status: Current hybrid & agentic RAG pipelines audited, patched, and benchmarked offline against the 1,350-title catalog (`2026-12-28`). Live Neon `pgvector` round-trips were not probed from this environment; SQL/RRF/self-critic paths were verified via unit tests and mock cursors.

## 1. Current Catalog & RAG Status

Catalog snapshot (`web/public/data/catalog.json`, updated per `@classifiers-data` enrichment): **1,350** movies (**0** pre-2000 titles, **0** unreleased titles, **1,080** (`80.0%`) on Indian OTT; language counts `te` original `439` / slice `483`, `hi` `404`, `en` `383`, `ta` `101`, `ml` `23`). Enriched metadata coverage (post-enrichment #12):

| Field | Coverage | Notes |
| --- | --- | --- |
| `overview` | `1,350 / 1,350` (`100.0%`) | Drives TF-IDF plot vectors and GIN `search_tsv` |
| `cast` | `1,342 / 1,350` (`99.4%`) | Comma-separated strings |
| `director` | `1,340 / 1,350` (`99.3%`) | `62` multi-director entries |
| `poster_url` | `1,300 / 1,350` (`96.3%`) | TMDB HTTPS artwork |
| `runtime` | `1,273 / 1,350` (`94.3%`) | Powers `weeknight_sub2h` and runtime constraints (`+1` after #12) |
| `keywords` | `861 / 1,350` (`63.8%`) | Powers Similar plot/theme precision (`+1` after #12) |
| `collection_id` / `collection_name` | `254 / 1,350` (`18.8%`) | `55` multi-title collections at audit (`+1` title after #12) |

### Subsystem Inventory

| System | Path | Retrieval & Safety | Status |
| --- | --- | --- | --- |
| Agentic 4-step RAG | `recsys_models/agentic_rag.py` | Intent parser + dense cosine + cached TF-IDF + ensemble prior + `self_critique` | Patched: constraint-aware retrieval, full `blake2b` cache key, fast substring anchor pre-check, generic single-word anchor guard, `"short ... film"` runtime regex |
| Neon Hybrid RAG (Python) | `backend/services/hybrid_rag.py` | `pgvector halfvec(768)` + GIN `search_tsv` `ts_rank_cd` + RRF (`k=60`) + positive-only centroid + `AgenticSelfCritic` | Verified offline; zero-ML eager import safe (`numpy` imported lazily) |
| Neon Hybrid RAG (TS) | `web/lib/server/movieHybridRag.ts` | Mirrors Python RRF (`k=60`, `denseWeight=1.15`, `lexicalWeight=0.85`) over `@neondatabase/serverless` | Parameterized `langScope` dub isolation, `excludedIds`, and `is_released` filtering |
| Smart Movie Search | `backend/services/movie_search.py` | Case/diacritic/phonetic/acronym/fuzzy scan + optional hybrid `search_tsv`/vector + Gemini + TMDB | Patched: `year >= 2000` filter, exact person outranks fuzzy title, precompiled regexes + ASCII fast-path + exact char-bag edit-distance lower bound |
| Concierge RAG | `backend/routers/recommendations.py` | Merges `AgenticRAGRecommender` + `_retrieve_concierge_hybrid_rag` | Verified: DB + event dislikes blocked, `SAVEPOINT`-guarded centroid/dislikes, `hybrid_rrf` metadata preserved |
| Similar Movies (TS + Global TMDB) | `web/lib/similarMovies.ts`, `web/lib/server/globalSimilarService.ts` | `CatalogFastIndex` 6 axes + franchise graph + TMDB v4 Bearer global expansion | Patched: real franchise breakdown, formatted underscore moods, polarity refinement, `eyJ` Bearer check, cached TMDB candidate `director` lookup |
| Similar Movies (FastAPI) | `backend/routers/catalog.py` | LRU-cached multi-signal ranker with static JSON fallback | Patched: parses comma-separated `cast`/`keywords`, `collection_id`, multi-director sets |

### RecSys Runtime Invariants Fixed

- `recsys_models/ensemble.py`: hot-path (`train_models=False`) LinUCB cache miss returns neutral `0.5` instead of synchronously fitting (`linucb._theta is None`).
- `recsys_models/state_store.py`: `load_model_state` selects `event_count, state_meta` inside a `SAVEPOINT` with fallback to the 5-column legacy schema.
- `recommender.py`: `MIN_RELEASE_YEAR`, `DEFAULT_DIRECTOR_CAP`, and all 6 `rank_surface` configs (`weights`, `max_per_director`, `strict_max_runtime`) read directly from `recsys_contract.CONTRACT`.
- Zero-ML isolation verified in a clean Python subprocess importing `backend.services.hybrid_rag`, `backend.routers.recommendations`, and `recsys_models.state_store`: `eager_ml_loaded: []`.

## 2. Offline Benchmark Numbers

Measured locally on Windows Python 3.14 and Node v24 against `web/public/data/catalog.json` (`1,350` movies):

| Benchmark | Before | After | Safety / Recall |
| --- | --- | --- | --- |
| `AgenticRAGRecommender` (12 te/hi/en queries) | cold `362.84 ms`, warm avg `85.76 ms`, warm p95 `107.15 ms` | cold `695.84 ms`*, warm avg **`31.36 ms`**, warm p95 **`38.99 ms`** (2.7x faster) | Tight recall: `n=1 -> 10` (Telugu Netflix `<140m`), `n=3 -> 10` (Telugu Aha horror). `pre2k=0`, `unrel=0`, `disliked=0`, `hallu=0`, `constraint_fails=5 -> 0` |
| `AgenticRAGRecommender` adversarial critique | - | - | Drops hallucinated, pre-2000, unreleased, excluded (`accepted=[4]`, `passed=False`) |
| `hybrid_rag.py` (`build_or_tsquery` + `RRF k=60`, 1000x) | - | **`0.033 ms/call`** (`33.48 ms` total) | `AgenticSelfCritic` drops pre-2000, unreleased, disliked, dub leak, hallucinated ID, >2/director |
| `movie_search.py` (12 title/typo/person queries) | `998.59 ms` avg (contended); `2,094.17 ms` avg uncontended pre-opt | **`612.30 ms` avg** (`350.10–806.06 ms`, 3.4x faster) | `R@1`: `12/12`, `R@5`: `12/12` (`prabhas` fixed from `Prahaar` to `Chatrapathi`), `pre-2000 leaked: 1 -> 0` |
| `ensemble.py` hot-path LinUCB miss | `53.06 ms`, `linucb_trained=True` (bug) | `linucb_vals={0.5}`, `linucb._theta is None` | Zero synchronous fit during serving (`211.01 ms` measured under concurrent CPU load) |
| `catalog.py` `rank_similar_catalog_movies(414906)` | - | `90.59 ms` cold index | Top 3: `Mercy`, `Zodiac`, `The Dark Knight` |
| `similarMovies.ts` `CatalogFastIndex` (40 anchors) | `p95=41.90 ms`, `timeline=26.78 ms`, 12-anchor median `29.94 ms` | `firstBuild=798.64 ms`, `warmRebuild=651.50 ms`, `allMode p50=19.86 ms`, `p95=30.48 ms`, repeat `p95=0.063 ms` | `genre: 10.64 ms`, `cast: 0.74 ms`, `director: 0.47 ms`, `vibe: 18.65 ms`, `era: 10.58 ms`, `timeline: 15.13 ms` (after `EFFECTIVE_POLARITY_CACHE`, `MOOD_LABEL_CACHE`, zero-alloc keyword loop, and precomputed `directorListLower[0]`; `similarLoopAndScrollBubble` 4/4 pass `<25 ms`) |
| `similarMovies.ts` Search + Home RecSys | - | `anchorSearchAvg=1.30 ms`, `nearbySearchAvg=51.31 ms`, `homeRecSys=17.09 ms`, `all4Surfaces=76.87 ms` | Uncontended Vitest run (`speedAndAccuracyBenchmark.test.ts` 5/5 pass) |

*\*Cold `AgenticRAGRecommender` run overlapped with parallel Vitest execution; warm latency dropped from `85.76 ms` to `31.36 ms`.*

## 3. Advanced RAG Roadmap

```mermaid
flowchart LR
    Q["User Query / Reel Clue"] --> RW["1. Query Rewrite & HyDE"]
    RW --> D["Dense halfvec(768)"]
    RW --> L["GIN search_tsv (BM25-style)"]
    RW --> V["Visual-Still Embedding Branch"]
    RW --> G["2. GraphRAG (Franchise / Director / Cast)"]
    D --> F["3. Weighted RRF (k=60)"]
    L --> F
    V --> F
    G --> F
    F --> CE["4. Cross-Encoder / Rubric Reranker"]
    CE --> SC["5. Self-Critique & Citation Grounding"]
    SC --> OUT["Verified Ranked Results + OTT Proof"]
```

### 3.1 Query Rewriting & HyDE
- Expand terse/transliterated queries (`"bahuabli"`, `"hi nana"`, Hinglish/Telugu-English mixes) into canonical English plot hypotheses (HyDE) and structured filters (`lang`, `platform`, `max_runtime`, `mood`, `anchor_ids`) before dense embedding.
- Cache normalized query rewrites in Redis/Neon keyed by `(normalized_query, lang_scope)` so repeated searches skip LLM hops.

### 3.2 RRF + Cross-Encoder & Visual-Still Fusion
- Fuse four orthogonal branches with rank-calibrated RRF (`k=60`):
  1. `halfvec(768)` plot/synopsis embeddings (`catalog_embeddings`).
  2. Postgres GIN `search_tsv` lexical rank (`ts_rank_cd` with title weight A, people/genres/keywords B, overview C).
  3. Visual-still embeddings (`catalog_visual_embeddings`) for screenshot/Instagram Reel clue matching.
  4. Light GraphRAG neighborhood score (Section 3.3).
- Rerank top `40` fused candidates using a latency-bounded cross-encoder or rubric LLM tier (`gemini-decision-2` / local ONNX MiniLM cross-encoder only if latency stays `<150 ms`), keeping RRF as deterministic fallback.
- Replace linear `movie_search.py` scans (`612 ms`) with a per-catalog pre-normalized inverted trigram index mirroring `web/lib/catalogIndex.ts` to reach `<15 ms` server search.

### 3.3 GraphRAG Over Franchise, Director & Cast
- Materialize an in-memory adjacency graph from enriched `catalog.json` (`collection_id`, multi-director edges, top-6 cast edges, shared rare keywords `df <= 20`).
- Use 1-hop/2-hop Personalized PageRank seeded from user 4–5★ anchors and query entities to boost hidden multi-hop connections (e.g., cinematographer/franchise/co-star bridges) without pulling unrelated popular films.
- Keep `franchise` hard-locked to `year >= 2000`, `is_released`, and `media_type == "movie"`.

### 3.4 Citation & Self-Critique Grounding
- Keep `AgenticSelfCritic` (`hybrid_rag.py`) and `self_critique` (`agentic_rag.py`) as mandatory post-rerank gates enforcing zero hallucinated IDs, `year >= 2000`, `is_released`, zero disliked/ignored leakage, Telugu-dub isolation to `te`, and `max_per_director = 2`.
- Require every LLM-generated explanation to reference only verified `tmdb_id`, `platforms`, and `runtime` fields passed in the grounded JSON context; reject ungrounded titles/URLs and fall back to deterministic explanations.

### 3.5 Evaluation Metrics & Gates

| Metric | Definition | Target Gate |
| --- | --- | --- |
| `Recall@20` | Fraction of golden relevant IDs in top-20 fused candidates (`te`/`hi`/`en`) | `>= 0.85` |
| `NDCG@10` | Graded relevance ranking quality vs. lexical-only baseline | `+>= 0.05` lift |
| `MRR@10` | First relevant result rank for title/person/typo queries | `>= 0.85` |
| `Disliked / Pre-2000 / Unreleased / Hallucination Leakage` | Rate of banned items surviving self-critique | **`0.0%`** (hard fail) |
| `Constraint Compliance` | Adherence to explicit `lang`, `platform`, and `max_runtime` filters | **`100.0%`** (hard fail) |
| `Latency p95` | Warm local RAG (`AgenticRAGRecommender`), Neon RRF, TS `allMode` | `<45 ms` / `<60 ms` / `<50 ms` |
| `Closed-loop CTR & Dwell` | Impression-linked online metrics via `offline_eval.py` | Auto-rollback to `stage0-v1` on regression |

## 4. Known Test Gaps & Operational Risks

- `web/__tests__/universalShareRecognition.test.ts` covers RRF and actor corroboration in `movieHybridRag.ts` but does not assert `langScope` dub-isolation SQL or `excludedIds` filtering clauses.
- `web/__tests__/pendingShareAndGlobalSimilar.test.ts` does not assert `Authorization: Bearer` header preference for `eyJ` TMDB v4 tokens or `/movie/{id}/credits` candidate `director` hydration in `globalSimilarService.ts`.
- `tests/test_recsys_serving_architecture.py` does not explicitly assert `linucb._theta is None` on a `train_models=False` cache miss, and `tests/test_model_state_and_gates.py` does not assert `event_count`/`state_meta` loading on 7-col vs 5-col fallback in `state_store.py`.
- No live Neon `pgvector` benchmark was run in this worker; production recall and HNSW crossover threshold (`K >= 10,000`) remain pending live DB verification.
- `movie_search.py` remains `612 ms` avg on CPU due to linear per-query scanning; building a cached normalized index is the next highest-ROI speedup.
