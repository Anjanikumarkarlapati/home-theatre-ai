# CineQ Research & Platform Intelligence Synthesis (2026-12-29)

Concise engineering synthesis of 2025-2026 RAG, recommender-system, Neon Postgres, and production-platform evidence mapped directly to CineQ / Home Theatre AI subsystems.

## 1. Verification Channels

| Channel | Scope Verified |
| --- | --- |
| `agent-reach` CLI | 40+ 2025-2026 research papers and engineering docs via Exa search, GitHub reference implementations (`biloskurskyi/rag-retrieval-lab`, `Recluse/HyperMnesia`, `wagnerfjr/lab-rag-bm25-vector-hybrid-rerank`, `killer1panda/hybrid-search-rag-rerank`), and YouTube transcript extraction (`youtube.com/watch?v=Aw7iQjKAX2k`). |
| `scrapling` (`v0.5.1`) | Targeted article extraction on Neon Realtime internals (`neon.com/docs/realtime/how-it-works`), *Beyond the Reranker* (`arxiv.org/abs/2606.28367`), Core Web Vitals CLS (`web.dev/articles/optimize-cls`), and Android TV typography (`developer.android.com/design/ui/tv/guides/styles/typography`). |
| Sandboxed `blood-browser` | Hardened read-only Docker crawl of public Neon Realtime docs (`neon.com/realtime`, `neon.com/docs/realtime/overview`). |
| Context7 Live Docs | Version-pinned queries across Next.js (`16.5.3`), React (`19.0.0`), FastAPI (`0.163.2`), Neon, Upstash Redis, and Tailwind CSS (`4.1.0`). |

---

## 2. Advanced & Hybrid RAG

Baseline: `docs/ADVANCED_RAG_DESIGN.md` (1,350 titles; warm `AgenticRAGRecommender` 31.36 ms; `movie_search.py` 612 ms linear scan; `hybrid_rag.py` RRF `k=60` + `AgenticSelfCritic`).

| Technique | Verified Source | Key Evidence | CineQ Implementation Action |
| --- | --- | --- | --- |
| Reranker Dominance + Per-Source Calibration (SSCC) | *Beyond the Reranker* (Singh et al., Jun 2026) — https://arxiv.org/abs/2606.28367 | Cross-encoder reranking accounts for nearly all heterogeneous retrieval quality (`nDCG@10` drops `0.644 -> 0.034` if multi-source HyDE/graph pools merge unreranked). Beyond reranking, only HyDE query expansion and per-source calibrated thresholding (SSCC) yield reliable gains; naive learned routers underperform fixed pipelines. | Retain deterministic `halfvec(768)` + GIN `search_tsv` RRF (`k=60`) fallback; apply SSCC per-source thresholds across plot, visual-still, and entity-graph branches; run latency-bounded (`<150 ms`) rubric/cross-encoder rerank over top-40 (`recsys_models/agentic_rag.py`, `backend/services/hybrid_rag.py`, `web/lib/server/movieHybridRag.ts`). |
| Dual Hybrid + Corrective RAG (CRAG) | *Higress-RAG* (https://arxiv.org/abs/2602.23374), *Engineering the RAG Stack* (https://arxiv.org/pdf/2601.05264), *Hybrid KG+RRF+Grounded Eval* (https://arxiv.org/abs/2609.01617), *BM25 to CRAG* (https://arxiv.org/html/2604.01733) | Bounded corrective re-retrieval lifts recall on under-constrained or noisy queries without breaking hard domain invariants. | Upgrade `AgenticSelfCritic` to a 1-step CRAG retry when post-filter pool `< K` or calibrated confidence `< tau` (relax soft mood filter while preserving `year>=2000`, `is_released`, disliked, and dub-isolation invariants). |
| Popularity-Selective GraphRAG | *K-RagRec* (ACL 2025, https://aclanthology.org/2025.acl-long.1317.pdf), *SubGCache* (https://arxiv.org/html/2505.10951v2), *CacheRAG* (https://arxiv.org/html/2604.26176v1) | Restrict multi-hop KG subgraph traversal to cold/tail/niche anchors and cache subgraphs to avoid paying graph latency on head titles. | Materialize a 1-2 hop Personalized PageRank index over the existing 8,727-node entity graph (`collection_id`, multi-director, top-6 cast, rare keywords `df<=20`) for tail anchors and multi-hop Concierge prompts. |
| Semantic & Prefix Caching | Gemini Context Caching (Dec 2026, https://docs.cloud.google.com/gemini/platform/models/capabilities/context-caching), Redis LangCache (https://redis.io/docs/latest/develop/ai/langcache/), *Domain-Specific Semantic Caching* (https://arxiv.org/html/2504.02268) | Placing static system instructions/taxonomies at the start of every prompt unlocks 90%-95% implicit Gemini input token discounts; normalized + semantic Redis caches cut repeat RAG latency. | Pin static prompt prefix first in `llm_router.py` and `muse_agent.py` (never prepend dynamic user IDs or timestamps); cache normalized RAG queries by `(norm_query, lang_scope, filters)` with cosine `>=0.93`. |
| `pgvector 0.8.x` Halfvec & Filtered HNSW | Neon `pgvector` docs (https://neon.com/docs/extensions/pgvector), Filtered Halfvec Benchmark (https://github.com/pinecone-io/pg_pinecone/blob/main/bench/vector/REPORT-halfvec-filtered.md), Zenodo Benchmark (https://doi.org/10.5281/zenodo.24282172), Aurora `pgvector 0.8.0` (https://aws.amazon.com/blogs/database/supercharging-vector-search-performance-and-relevance-with-pgvector-0-8-0-on-amazon-aurora-postgresql/) | FP16 `halfvec` matches FP32 recall within `0.002` at 50% RAM; filtered HNSW starves recall unless `hnsw.iterative_scan` is enabled. | Keep exact scan at current 1,350-title scale (`recall=1.000`, `<5 ms`); when catalog reaches `>=10K` titles, migrate to `halfvec` HNSW with `SET LOCAL hnsw.iterative_scan = relaxed_order; SET LOCAL hnsw.max_scan_tuples = 20000;`. |

---

## 3. RecSys Classifiers, Calibration & Similar-Item Retrieval

Baseline: `docs/RECOMMENDATION_RESEARCH.md` & `docs/CLASSIFIER_AND_DATA_ACCURACY.md` (`audit_classifier` F1 `0.900`; pure text-student F1 `0.673`; `social_mood_gold` `0.580` across 19 titles).

| Area | Verified Source | Key Evidence | CineQ Implementation Action |
| --- | --- | --- | --- |
| Per-Slice Probability Calibration | *Isotonic Layer* (Feb 2026, https://arxiv.org/abs/2603.06589), *MLPlatt* (Jan 2026, https://arxiv.org/pdf/2601.08345), *UAC-SR* (Dec 2026, https://www.mdpi.com/2227-7390/14/23/4472), *ACM TORS Calibration Survey* (Mar 2026, https://dl.acm.org/doi/10.1145/3789266) | Field-level calibration (`F-ECE@M`) eliminates overconfident probability saturation across slices. | Replace saturated Bernoulli NB text-student with L2 Logistic Regression + Platt/temperature calibration in `telugu_classifier.py`; track per-slice `F-ECE@10` (`te`/`hi`/`en`/`ta`/`ml` + mood) in `recsys_eval.py`. |
| Cold-Start Popularity Debiasing | *Inherited Popularity Bias in Cold-Start Recommendation* (ACM RecSys 2025, https://dl.acm.org/doi/10.1145/3705328.3748035), *Aligning Recs with User Popularity Preferences* (Apr 2026, https://arxiv.org/html/2604.01036), *Adaptive Debiased CL* (https://link.springer.com/article/10.1007/s44443-026-01012-x) | Cold items whose embedding norm mimics head items dominate cold-start recall; shrinking vector magnitude variance while holding mean constant improves Gini diversity at minimal NDCG cost. | Apply unit-norm / magnitude-variance scaling to item vectors (`recsys_models/_features.py`, `candidate_retrieval.py`, `two_tower_ncf.py`) and user-adaptive tail weighting in `recommender.py`. |
| Multilingual Indic Entity Matching | *PI-Indic-Align* (Jan 2026, https://arxiv.org/abs/2601.10205), *LLM Entity Matching Calibration* (https://arxiv.org/html/2509.19557v2), *Sutradhar Film Finder* (https://github.com/venkathub/sutradhar-film-finder) | Transliteration/diacritic variants and dub-vs-remake collisions degrade Indian cinema search precision. | Separate **dub** (same `tmdb_id`, isolated to `te` scope) from **remake** (distinct `tmdb_id` linked via `story_key`); replace 612 ms `movie_search.py` linear scan with cached inverted trigram + Indic transliteration index (`<15 ms` target). |
| Similar-Item Ranking & Sequel Control | *Hybrid TF-IDF+SBERT+MMR* (IEEE Mar 2026, https://ieeexplore.ieee.org/document/11453883/), *SmartCine DPP* (https://github.com/ArinSrini/SmartCine), *Story-Key Sequel Collapse* (https://github.com/cine-labs/cine-rec-engine/blob/main/cine_rec_engine/find_similar.py) | Dedicated franchise strips plus MMR/DPP caps prevent sequels from crowding non-franchise recommendations. | Render **Franchise / Universe** (`collection_id`, chronological) as a separate strip in `SimilarPodiumView.tsx`; enforce `same_collection <= 1` and `max_per_director = 2` MMR in `similarMovies.ts` non-franchise mode. |

---

## 4. Neon Postgres PG17 vs PG18/19 Realtime & RLS-Safe Sync

Verified sources:
- https://neon.com/docs/postgresql/postgres-version-support
- https://neon.com/docs/realtime/quickstart
- https://neon.com/docs/changelog/2026-12-24
- https://neon.com/docs/realtime/guides/queries
- https://neon.com/realtime

Findings:
1. **Version incompatibility**: Neon supports Postgres 14-19 (`18.7` default; `19.0` Nov 2026). Neon Realtime runs **only on Postgres 18 and 19**; CineQ's current PG17 cluster is unsupported.
2. **Critical RLS blocker**: Neon Realtime Beta rejects live queries on any table with Row-Level Security (`error: upstream_rejected`), prohibits IP Allow / Private Networking, and permanently enables project-wide `wal_level=logical`.
3. **Recommended CineQ sync architecture (keep RLS strict)**:
   - Use monotonic `sync_version` + Hybrid Logical Clock `(wall_ms, counter, device_id)` per mutation.
   - Serve conditional ETag / cursor polling or SSE backed by Upstash Redis version keys (`sync:v:{uid}`) so idle clients hit Redis `O(1)` without waking Neon compute.
   - Use `BroadcastChannel("cineq-sync")` for 0 ms same-origin cross-tab updates.
   - Defer Neon Realtime until GA supports RLS (or scope strictly to non-RLS public catalog/trending tables after a planned PG18/19 upgrade).

---

## 5. Production-Scale Web, API & TV Platform Checklist

Grounded in Context7 docs, `web.dev/articles/optimize-cls`, `developer.android.com/design/ui/tv/guides/styles/typography`, and 2026 scale benchmarks (https://webcoderspeed.com/blog/scaling/backend-performance-checklist-2026, https://sandaruwan.dev/blog/how-to-build-scalable-web-applications.html):

| Category | Verified Best Practice | CineQ Subsystem Mapping |
| --- | --- | --- |
| Redis Caching & Rate Limiting | Upstash REST auto-pipelining + sliding window with in-memory `ephemeralCache: new Map()` DoS shield + `allkeys-lru` + stampede lock/SWR TTLs | `web/lib/server/distributedStore.ts`, `web/lib/server/rateLimit.ts`, `backend/cache.py` |
| DB Pooling, Indexing & N+1 | Neon HTTP `sql.transaction()` + `UNNEST` batching for stateless Vercel routes; `psycopg_pool` + `executemany` in FastAPI; composite indexes on hot sort predicates | `backend/db.py`, `backend/routers/{profiles,events}.py`, `web/lib/server/profileStateService.ts`, `neon/migrations/019_*` |
| Compression, CDN & Static Export | `output: 'export'` disables `next.config` `headers()` and Image Optimization: enable AVIF/WebP on Vercel (`unoptimized: isStaticExport`), static-export CSP `<meta>` in `layout.tsx`, and Nginx `gzip_comp_level 6` + `gzip_static on` + `Vary: Accept-Encoding` | `web/next.config.ts`, `vercel.json`, `web/vercel.json`, `web/app/layout.tsx`, `docker/nginx*.conf` |
| Search Debounce & Code Splitting | `150-250 ms` debounce + `AbortController` + React 19 `useDeferredValue`; `next/dynamic(..., { ssr: false })` for heavy modals/views | `AppleSearchView.tsx`, `SmartSearchBox.tsx`, `web/app/page.tsx` |
| Optimistic UI, Skeletons & Empty States | Dimension-matched `aria-busy` skeletons; actionable retry/clear-filter empty states; undo toast on destructive toggles | `SimilarPodiumView.tsx`, `MovieRail.tsx`, `GenreShowcaseModal.tsx`, `web/app/page.tsx` |
| CLS Prevention & Lazy Loading | Target `CLS <= 0.1`: explicit `width`/`height` or `aspect-[2/3]` on every `<img>`, `loading="lazy" decoding="async"` below fold, mobile `w342` sizing, `next/font/google` (`display: "swap"`) | `MovieCard.tsx`, `HeroSpotlight.tsx`, `web/app/layout.tsx`, `web/app/globals.css` |
| 10-Foot TV Edition UX | Android TV typography scale (`>=18 px` metadata floor), 5% overscan safe margins, high-contrast D-pad focus halo, zero `backdrop-filter` on TV GPU | `.ht-tv-mode` / `?tv=1` in `web/app/globals.css`, `HeroSpotlight.tsx`, `TopNavBar.tsx`, `PairPhoneModal.tsx` |
| Resilience, Security & Infra | Strip spoofable `X-Vercel-Forwarded-For` at Nginx; trust proxy IPs via `--forwarded-allow-ips` + `HT_TRUST_PROXY=true`; block `/.env`/`.git`/scanners; disable proxy buffering on SSE; enforce K8s secrets, TLS `rediss://`, `preStop` hooks, portable Ingress annotations, and 100% SHA-pinned CI workflows | `docker/nginx*.conf`, `*Dockerfile`, `docker-compose*.yml`, `k8s/**/*.yaml`, `.github/workflows/*.yml` |
