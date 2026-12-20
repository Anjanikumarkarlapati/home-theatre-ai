# Home Theatre AI — 2026-12-19 RecSys, Global 2000+ Hygiene, Mobbin UI/UX & CI/CD PRD

Architecture plan: `docs/plans/2026-12-19-recsys-architecture-and-ui-redesign.md`
Research log: `docs/RECOMMENDATION_RESEARCH.md` (§8)

## Phase 1: Research & Data Collection
- [x] Task 1: Run `agent-reach` (`web`, `github`, `site:reddit.com` + `search_web` fallback) covering hybrid recsys/MMR, implicit+explicit feedback fusion, cross-device streaming UI/UX, and missing 2024-2026/2000+ Telugu/Hindi/English titles; append §8 to `docs/RECOMMENDATION_RESEARCH.md` and write `docs/plans/2026-12-19-recsys-architecture-and-ui-redesign.md` -> verify: `python -c "from pathlib import Path; assert '2026-12-19 Agent Reach Architecture & Recsys Research' in Path('docs/RECOMMENDATION_RESEARCH.md').read_text(encoding='utf-8'); assert Path('docs/plans/2026-12-19-recsys-architecture-and-ui-redesign.md').exists()"`

## Phase 2: Global `year >= 2000` Removal & Data Hygiene
- [x] Task 2: Enforce `MIN_RELEASE_YEAR = 2000`, `is_modern_release(movie, min_year=2000)`, and `filter_modern_releases(movies, min_year=2000)` across ALL languages (`te`, `hi`, `en`, `ta`) in `recommender.py`, `genre_expansion.py`, `agent_reach_sources.py`, `telugu_classifier.py`, and `generate_feed.py`, removing the 63 pre-2000 cached movies (`hi`: 47, `te`: 16) and any pre-2000 seed entries -> verify: `python -m pytest tests/test_recommender.py tests/test_genre_expansion.py tests/test_agent_reach_sources.py tests/test_telugu_classifier.py -q`

## Phase 3: Model, Diversity & Prediction Upgrade
- [x] Task 3: Upgrade `recommender.py` with calibrated Bayesian quality, freshness decay, TF-IDF cosine similarity, `mmr_rerank(candidates, lambda_param=0.72, limit=...)`, and `evaluate_catalog_model(movies)` offline evaluation (`ndcg_at_10`, `genre_coverage`, `language_balance`, `diversity_score`, `pre_2000_count == 0`, `outlier_count`), keeping backward-compatible exports -> verify: `python -m pytest tests/test_recommender.py -q`
- [x] Task 4: Upgrade client-side **Movies for You** engine in `generate_feed.py` / `index.html` with slow/fast recency half-life (`~180d` explicit vs `~14d` implicit), hard negative suppression for 1-2 star / "Not for me", cold-start metadata fallback, and concise anchor explanations -> verify: `python -m pytest tests/test_taste_home.py tests/test_rating_alike.py -q`

## Phase 4: New Movie Updates (Strictly `year >= 2000`)
- [x] Task 5: Add missing acclaimed 2024-2026 and 2000+ Telugu, Hindi, and English titles from `docs/RECOMMENDATION_RESEARCH.md` §8.4 into `genre_expansion.py` / `agent_reach_sources.py` (fixing mis-tagged years such as `(500) Days of Summer` if present), refresh `.catalog_cache.json` and rebuild `index.html` -> verify: `python -m pytest tests/test_genre_expansion.py tests/test_agent_reach_sources.py -q`

## Phase 5: Mobbin UI/UX Redesign & Bug Fixes
- [x] Task 6: Apply Mobbin-grounded cross-device modal/shelf redesign (TV `1280x720` 10-foot safe zone & focus ring, desktop `1280x800+` dialog, tablet `768x1024` split layout, mobile `390x844` bottom sheet & >=44px touch targets) in `generate_feed.py` / `index.html` -> verify: `python -m pytest tests/test_tv_nav_and_mobile_polish.py -q`
- [x] Task 7: Fix going-back-after-rating bug (preserve caller card focus and rail/page scroll offset when rating inside modal and dismissing/pressing Back) and stabilize home animations (GPU `transform`/`opacity` only, no replay flicker on re-render, `prefers-reduced-motion` support) -> verify: `python -m pytest tests/test_ui_rating_and_animations.py -q`

## Phase 6: Playwright Cross-Device Verification
- [x] Task 8: Run Playwright suites across TV (`1280x720`), desktop (`1280x800+`), tablet (`768x1024`), and mobile (`390x844`) covering rating + back-navigation focus/scroll restoration, home animation stability, zero pre-2000 titles across all languages, and zero horizontal overflow -> verify: `python -m pytest tests/test_ui_rating_and_animations.py tests/test_taste_home.py tests/test_rating_alike.py tests/test_tv_nav_and_mobile_polish.py -q`

## Phase 7: CI/CD Improvements
- [x] Task 9: Update `.github/workflows/*.yml` with concurrency groups, pip + Playwright caching, all-language `year >= 2000` gate, `recommender.evaluate_catalog_model` quality gate, explicit Playwright test list with `if: failure()` artifact upload, and minimal `contents: read` permissions -> verify: `python -c "import glob, yaml; [yaml.safe_load(open(f, encoding='utf-8')) for f in glob.glob('.github/workflows/*.yml')]; print('YAML OK')"`

## Phase 8: Final Verification & Git Push
- [x] Task 10: Run full test suite, verify zero pre-2000 movies across `index.html` and `.catalog_cache.json`, confirm clean git status (no `working.md` or secrets staged), commit, and push to `origin/main` -> verify: `python -m pytest tests -q`

---

## Completed Baseline (2026-12-16)
- [x] Task 1: Document 2026-12-16 Reddit/blog/cross-device research in `docs/RECOMMENDATION_RESEARCH.md` and verify `docs/plans/2026-12-16-english-ux-design-thesis.md` -> verify: `python -c "from pathlib import Path; assert Path('docs/plans/2026-12-16-english-ux-design-thesis.md').exists()"`
- [x] Task 2: Remove pre-2000 English (`lang_code == 'en'`) movies from English catalog/expansion/rails and seed *Definitely, Maybe* (2008), *The Girl Next Door* (2004), and Reddit-backed 2000s+ feel-good romance & hidden-gem English titles in `generate_feed.py` / `genre_expansion.py` -> verify: `python -m pytest tests/test_genre_expansion.py tests/test_generate_feed.py -q`
- [x] Task 3: Add outlier detection, strict English/Telugu data segregation, and category/hidden-gem model validation across `recommender.py`, `genre_expansion.py`, and `telugu_classifier.py` with unit tests -> verify: `python -m pytest tests/test_recommender.py tests/test_telugu_classifier.py tests/test_genre_expansion.py -q`
- [x] Task 4: Rebuild `index.html` (`HT_RENDER_ONLY=1 python generate_feed.py`) and add Playwright tests covering English feel-good romance, `>= 2000` English filter, hidden gems, and cross-device viewports (TV `1280x720`, laptop `1280x800`, tablet `768x1024`, mobile `390x844`) -> verify: `python -m pytest tests/test_taste_home.py tests/test_taste_home_build.py -q`
- [x] Task 5: Unify UI test routing with `@pytest.mark.ui` (fixing `tests/test_search.py` CI gap), align `weekly-update.yml` cron to `30 18 * * *` (00:00 IST), add English/year/romance CI gates, run full `pytest tests -q`, and push to `origin/main` -> verify: `python -m pytest tests -q`

---

## 2026-12-19b — Single-Profile RecSys, Laptop UI Scaling, Design Thesis & Unslop (Ralph Loop + Swarm)
- [x] Task 11: Stage 0 single-profile RecSys Tasks 1-8 (`650ae6e`..`9a57e36`: catalog integrity, Gemini header+cache, uncapped `ProfileStore`, `embeddings.py`+golden set, RRF+max-sim+LinUCB+calibrated MMR, SQL migration, `+` UI modal, `recsys_eval.py`, rebuilt `index.html`) -> verify: `python -m pytest tests/test_recsys_eval.py tests/test_catalog_integrity_fixes.py tests/test_gemini_enrich_cache.py tests/test_profile_store_migration.py tests/test_embeddings.py tests/test_stage0_engine.py tests/test_sync_and_impressions.py tests/test_plus_data_ui.py tests/test_recommender.py tests/test_genre_expansion.py tests/test_telugu_classifier.py -q` (93 passed)
- [x] Task 12 (`@ui-auditor` -> `@ui-fixer` -> `@ui-fixer-2`): Measure laptop (`1280x800`, `1366x768`, `1440x900`), mobile (`390x844`), and Smart TV (`1280x720` `HomeTheatreTV`), tighten oversized laptop scaling & apply `unslop-ui` + `unslop` polish (Matinee Charcoal & Vermilion tokens on `#ht-plus-*`), rebuild `index.html` via `HT_RENDER_ONLY=1` (`3d90589`, `5292ee1`) -> verify: `63 passed` across 8 impacted suites (`#39`)
- [x] Task 13 (`@design-thesis`): Create `docs/DESIGN_THESIS.md` (`5eae190`) synthesizing product direction, postures, existing Figma spec (`mtV0ffSLpu7Ngin3LxgZyV`, live read pending Figma sign-in), before/after scaling matrix, and 9-pass `unslop-ui` blueprint (`unslop.exe --stdin --deterministic` 0 diffs, 0 buzzwords) -> verify: `python -c "from pathlib import Path; assert Path('docs/DESIGN_THESIS.md').exists()"`
- [x] Task 14 (`@ui-verifier` -> `@coordinator`): Independent Playwright + pytest + `sloplint` + diff security verification (`#39`); append `progress.txt`, mark Tasks 12-15 `[x]` in `PRD.md`, commit cleanly (excluding `working.md` and `graphify-out/`), and push `main` to `origin/main` -> verify: `git status --short && git log -n 1 --oneline`
- [x] Task 15 (`@rec-guard` -> `@ui-fixer` -> `@ui-verifier`): Hard-block unreleased/future (`release_date > today` or `"TBA"`) and pre-2000 (`year < 2000` + verified TMDB `region="IN"` re-release IDs `{289, 509, 694}`) titles in BOTH Python (`recommender.py`, `genre_expansion.py`, `social_pulse.py`, `finalize_catalog` — `e89516d`) AND client JS (`pickTasteHome`, `for_you`, `findSimilar`, `rollForTonight` — `3d90589`, `5292ee1`), and increase personal anchor weighting when user ratings exist -> verify: `1,302` unique IDs, `0` future, `0` pre-2000, `0` `{289, 509, 694}`, `63 passed` (`#39`)

---

## 2026-12-21 — Multi-Model Personal Profile RecSys + Agent Reach + REA (Swarm + Ralph Loop)
- [x] Task 31 (`@researcher`): Fresh Agent Reach multi-platform research (Netflix/NVIDIA/Google/HF blogs, YouTube, GitHub RecSys repos, Reddit user pain points) + official API docs -> append §10 to `docs/RECOMMENDATION_RESEARCH.md` -> verify: `docs/RECOMMENDATION_RESEARCH.md` lines 335–463, 53 unique verified URLs (`context7` MCP unavailable to worker, substituted with Exa/`search_web` official docs; `people-data` MCP not connected)
- [x] Task 32 (`@rea-analyst`): Static APK & `index.html` exposure audit -> `docs/REA_APP_ANALYSIS.md` -> verify: 174 lines, strict Observations / Inferences / Unknowns / Actionable Improvements (`rea-agents@7.2.0` hit Node `v24.13.1` vs `^24.22.1` engine gate; Python `zipfile`/AXML/X.509/HTML/JS fallback used)
- [x] Task 33 (`@ml-architect`): Implement `recsys_models/` multi-model personal profile suite (`two_tower_ncf.py`, `sequential_rnn.py`, `sasrec_transformer.py`, `gan_hard_negatives.py`, `gbdt_ranker.py`, `agentic_rag.py`, `ensemble.py`) + unit/ablation tests (`tests/test_recsys_models.py`) -> verify: `python -m pytest tests/test_recsys_models.py -q` -> `12 passed in 51.11s`
- [x] Task 34 (`@backend-data`): Wire multi-model + Agentic RAG endpoints into FastAPI + Neon `pgvector` (`backend/routers/recommendations.py`, `backend/main.py`, `backend/schemas.py`, `backend/seed_catalog.py` catalog enrichment) + `tests/test_recsys_api.py` -> verify: `python -m pytest tests/test_recsys_api.py tests/test_fastapi_backend.py -q` -> `11 passed, 1 warning`
- [x] Task 35 (`@backend-data`): Write `docs/RECSYS_ARCHITECTURE.md` (Mermaid architecture diagrams, data flow, model ensemble & cold-start gating, Neon `pgvector` schema mapping, latency/memory budgets, unavailable MCP notes) -> verify: `docs/RECSYS_ARCHITECTURE.md` (86 lines, quoted-label Mermaid `flowchart TD`)
- [x] Task 36 (`@verifier`): Multi-perspective review (correctness/temporal leakage, latency/memory benchmark on `.catalog_cache.json`, local security audit replacing unavailable CodeRabbit/people-data MCPs), full `pytest tests -q` verification -> verify: `295 passed, 3 failed (pre-existing untouched UI/catalog tests), 1 warning in 776.10s`; 3 real bugs in `recsys_models/` caught & fixed (#12/#13)
