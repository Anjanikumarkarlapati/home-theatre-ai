# Single-Profile Personalized Recommendation System Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` (native single-session) or `/ralph-loop` (one `- [ ]` task per fresh-context iteration) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Do NOT execute before user review.

**Goal:** Build an accurate, zero-loss, single-profile (`profile_id = 'primary'`) personalized recommendation engine for `home-theatre-ai` tailored to a user with only a few rated movies across Telugu, Hindi, and English, while cleanly logging uncapped future signals (via `+` actions) for continuous improvement and gated ML upgrades.

**Architecture:** Fix data-loss, catalog-serialization, and scoring bugs first, then run a two-stage hybrid pipeline tuned for few-shot single-user data (`1` profile, `K = 1,324+` movies): (1) offline content-hash-cached multilingual embeddings (`gemini-embedding-001` MRL-768 vs `BAAI/bge-m3`, picked empirically on a `te`/`hi`/`en` recall benchmark) stored in Supabase `pgvector` + exported as a compact quantized slice for offline Android TV WebView dot-products; (2) exact-scan 4-arm hybrid retrieval merged with Reciprocal Rank Fusion (`RRF`, `k=60`) → Empirical Bayes / Ridge + L2 Logistic scorer with dual-timescale decay (`180d` explicit / `21d` implicit) and multi-modal max-sim anchor matching (so a few eclectic ratings don't average out) → `Cholesky-LinUCB` exploration (`d ≤ 36`) → calibrated `MMR` reranking with anti-popularity debiasing and honest explanations. `GAN`s, deep neural CF, multi-user CF (`SVD`/`ALS`/`EASE`), and unregularized GBDTs are explicitly excluded at current scale; a shadow-only Stage 1 `LightGBM`/`CatBoost` gate unlocks only after `≥500` impression-logged rows with `≥50` explicit negatives/skips.

**Tech Stack:** Python 3.11+ (`numpy`, `scipy`, `pytest`, optional `google-genai` / `sentence-transformers` for benchmark), vanilla JS in `generate_feed.py` (`index.html` single-file GitHub Pages + Android TV WebView), Supabase Postgres + `pgvector` (new project — NOT `Whyline`, `agritech-sensing`, or `volunteer-system`), GitHub Actions CI (`weekly-update.yml`, `ci.yml`, `ui-tests.yml`).

**Spec:** Informed by verified swarm audits (`#5`, `#6`, `#7`, `#11` in conversation `25a718da-e7d9-4fa6-943a-0898e0c38c2c`), [RECOMMENDATION_RESEARCH.md](file:///C:/Users/anjan/Desktop/TV/home-theatre-ai/docs/RECOMMENDATION_RESEARCH.md), and user decisions: **exactly 1 active profile (`primary`)**, **`+` buttons wherever new data must be stored**, **best-fit stack for few ratings**, **developer-blog-verified Stage 0 architecture**.

---

## Discovery Summary (Baseline Facts)

- **No synced user data exists yet:** `home_theatre_ai/user_feedback.json` has `0` entries, `.env` has no Supabase URL/key, `voice-config.js` is broadcast-only, and `supabase_mcp` contains no Home Theatre AI project. All current ratings live exclusively on the user's device `localStorage` and are silently truncated at **60 likes + 60 ratings** (dropping newest high-ID TMDB movies first).
- **Catalog (`K = 1,324` movies, `0` TV series):** `te` 439 (33.2%), `hi` 409 (30.9%), `en` 391 (29.5%), leaked `ta` 84 (6.3%), leaked `ml` 1 (0.1%); 2026 alone = 618 (46.7%), 18 future `vc=0` releases; `vote_average == 0` on 255 items (`te` 29.6%, `ta` 51.2%); `director`/`cast` missing on 34% `en` / 31% `hi` vs 5% `te`; `0%` have `runtime`, `keywords`, `embeddings`, or `rotten_tomatoes`.
- **Why few-shot hybrid beats GANs / Neural / XGBoost today:** Research (`arxiv:2512.13001`, `arxiv:2606.29947`, `arxiv:2309.14046`, Spotify 2025, Eugene Yan, Shaped) confirms GANs collapse, deep CF and multi-user MF fail at `N = 1`, and GBDTs memorize noise at `≤120` rows. Frozen multilingual embeddings + max-sim anchors + regularized Ridge/LinUCB + calibrated MMR generalize from 1–10 ratings.

## Global Constraints

- **Single profile only:** `profile_id = 'primary'` across all stores and UI; zero multi-profile switcher UI. Schema carries `profile_id TEXT NOT NULL DEFAULT 'primary'` so future expansion needs no migration, but v1 exposes only 1 profile.
- **No silent data loss:** Zero item-count caps on likes, ratings, watched, ignored, watchlist, or timestamps; `device_class`/`deviceId` never splits ratings from `rating_ts`.
- **Catalog invariants:** `year >= 2000`; `bayesian_quality` single source of truth `m=55, C=6.6`; `CATALOG_LANGS = {"te","hi","en"}` with `ta`/`ml` either cleanly filtered or explicitly badged (never mislabeled Telugu).
- **Exact vector scan only:** Do NOT create HNSW indexes while `K < 10,000`; target quantized embedding artifact `≤ 1.2 MB` raw (`int8` + per-vector scale, 768 dims).
- **Compact feature vector:** `d <= 36` numeric features shared between Python offline scorer, `Cholesky-LinUCB`, and browser JS scorer.
- **Dual-timescale recency decay:** explicit ratings half-life `180d` (floor `0.55`); implicit likes/watches/launches/progress half-life `21d` (floor `0.35`).
- **Security invariants:** Never place `service_role` keys or API keys in `index.html`, `remote.html`, or URL query params (`gemini_enrich.py` moves to `x-goog-api-key` header). Supabase tables enforce RLS (`auth.uid()` owner-scoped) — never open anonymous write-all tables on GitHub Pages.
- **Honest evaluation:** Synthetic/fixture evals must be marked `fixture_only`; real personalization claims require expanding-window temporal CV on real timestamped `user_events` + `impressions`.
- **Do not touch unrelated Supabase projects** (`Whyline`, `agritech-sensing`, `volunteer-system`) or legacy `home_theatre_ai/` prototype.
- **Out of scope for this plan (track separately):** Android keystore rotation (`tv-release.keystore` in git history), 4-digit voice pairing TTL, `agentphone-webhook` constant-time secret check, full TV series catalog ingestion.

## Review Focus

1. **Corrupted or partial legacy `localStorage` migration:** Old `ht_likes_v2_*` / `ht_ratings_v2_*` with >60 items, missing `ht_rating_ts_v1` entries, or multiple device-prefixed keys must merge without dropping or overwriting newer ratings (pinned in Task 3).
2. **Eclectic few-shot taste (e.g., only 3 ratings: 5★ Sci-Fi thriller, 5★ Telugu family comedy, 1★ slow horror):** Centroid averaging would point into empty middle ground; `sim_pos_max` + `sim_pos_top3` + `sim_neg_max` must surface both liked clusters while suppressing the disliked one (pinned in Task 5).
3. **Cold regional movie (`te`, `vc=0`, missing `director`/`cast`, no OTT link):** Must not crash, must not receive fake `90%` social buzz or drop to `NaN`, and must still be eligible for the 2-slot exploration budget when embeddings/genres match (pinned in Tasks 2, 4, 5).
4. **Franchise lead-word collision & empty-title / punctuation-only titles:** `"The Dark Knight"` must never suppress `"The Departed"` or `"The Batman"`, while `"RRR"` / `"KGF 2"` / `"MAD"` must match social mentions and similarity cleanly (pinned in Tasks 1, 5).
5. **Unauthenticated / offline Android TV WebView with zero Supabase config:** App must render identically from local uncapped store + quantized embeddings slice when `supabaseUrl` is empty or offline, queue events locally, and flush idempotently when online + signed in (pinned in Tasks 3, 6, 7).

## File Structure

| File | Responsibility |
|---|---|
| `home-theatre-ai/recommender.py` | Single source of truth for `bayesian_quality(m=55, C=6.6)`, `lead_word` (article-stripped), `mmr_rerank`, `build_feature_vector(d<=36)`, `RidgeLinUCBScorer`, `calibrated_mmr_select`. |
| `home-theatre-ai/generate_feed.py` | Fix serialization bugs (`Documentary`, `ott_access`, `build_day`, `ta`/`ml` tagging, `runtime`/`vote_count`/`keywords`/`original_title`, `stamp_rail_moods` ordering, pre-2000 seed waste); wire `mmr_rerank`; embed updated uncapped JS store, `+` data actions, `Cholesky-LinUCB`, calibrated MMR, and honest match %. |
| `home-theatre-ai/social_pulse.py` | Separate real Reddit/curated mentions from synthetic formula scores; stop inflating `quality_score`; fix `agent-reach` CLI syntax and `len(key) >= 4` bug; unify `bayesian_quality` import. |
| `home-theatre-ai/gemini_enrich.py` | Move API key to `x-goog-api-key` header; pass `overview`/`director`/`cast` to prevent hallucination; add content-hash disk cache (`.gemini_cache.json`); propagate `why` across duplicates. |
| `home-theatre-ai/genre_expansion.py` | Unify `bayesian_quality` import; include `genre_expansion` in `just_added_pool` and `edge_pool`; stop skipping `detect_catalog_outliers`. |
| `home-theatre-ai/embeddings.py` *(new)* | Content-hash-cached multilingual embedding generator (`gemini-embedding-001` MRL-768 or `BAAI/bge-m3`), `te`/`hi`/`en` golden-set recall benchmark, quantized `int8` binary + index map exporter. |
| `home-theatre-ai/recsys_eval.py` *(new)* | Non-circular expanding-window temporal CV (`NDCG@10`, `HitRate@10`, `MAE`/`Spearman`, `Calibration KL`, `ILD`, `Catalog Coverage`, `Mean Popularity Lift`), embedding recall test, and Stage 1 GBDT shadow-gate checker. |
| `home-theatre-ai/supabase/migrations/20261219_single_profile_recsys.sql` *(new)* | Single-profile tables (`profiles`, `user_events`, `impressions`, `profile_model_state`, `catalog_embeddings`, `custom_items`) with `pgvector` `halfvec(768)` and owner-scoped RLS. |
| `home-theatre-ai/data/golden_retrieval_te_hi_en.json` *(new)* | 30 hand-curated `te`/`hi`/`en` query→relevant movie pairs for empirical embedding selection (no synthetic circularity). |
| `home-theatre-ai/tests/test_*.py` | Focused unit + Playwright tests pinning every bug fix, migration edge case, few-shot behavior, `+` UI flows (`390×844` & `1280×800`), and temporal eval gate. |
| `home-theatre-ai/.github/workflows/weekly-update.yml` | Cache `.gemini_cache.json` + `.embedding_cache.json`, run `recsys_eval.py` checks, export quantized embeddings, sync catalog if Supabase secrets present. |

---

### Task 1: Fix Catalog Serialization, Quality Math, Social Decoupling & Article-Stripping Bugs

**Files:**
- Modify: `home-theatre-ai/recommender.py` (centralize `bayesian_quality`, `lead_word`, `normalize_director_list`)
- Modify: `home-theatre-ai/social_pulse.py:552-893` (CLI fix, `len(key)>=2`, separate `real_buzz` vs synthetic formula)
- Modify: `home-theatre-ai/genre_expansion.py:632-642,671-714` (import shared `bayesian_quality`, remove duplicate)
- Modify: `home-theatre-ai/generate_feed.py:1242-1267,1940-2577,1023` (fix Documentary drop, fake `"Stream"`, `build_day` future skew, `ta`/`ml` handling, serialize `runtime`/`vote_count`/`keywords`/`original_title`/`media_type`, run `stamp_rail_moods` before `OTTRouter.fit()`, include `genre_expansion` in `just_added_pool`/`edge_pool`, prune pre-2000 seeds, remove `ranked` dead sort)
- Test: `home-theatre-ai/tests/test_catalog_integrity_fixes.py`

**Interfaces:**
- Produces:
  - `recommender.bayesian_quality(vote_average: float, vote_count: int, m: float = 55.0, C: float = 6.6) -> float`
  - `recommender.lead_word(title: str) -> str` (strips leading `the`/`a`/`an`, punctuation-safe)
  - `social_pulse.extract_social_mentions(text: str, catalog_titles: dict[int, str]) -> dict[int, int]` (matches `"RRR"`, `"MAD"`, `"KA"`, `"Oye"`, `"V"` with word boundaries)
  - Serialized `CATALOG` item fields include `runtime: int | None`, `vote_count: int`, `keywords: list[str]`, `original_title: str`, `media_type: str` (`"movie"`), `ott_access: str` (`"Stream" | "Rent" | "Buy" | "Unknown"`), `real_buzz_mentions: int`, `buzz_source: str` (`"curated" | "reddit" | "none"`), `is_lang_verified: bool`.

- [ ] **Step 1: Write failing tests in `home-theatre-ai/tests/test_catalog_integrity_fixes.py`**

```python
def test_documentary_genre_survives_serialization(): ...  # genre_id=99 -> genres contains "Documentary"
def test_missing_ott_access_is_not_inflated_to_stream(): ...  # ott_access None -> "Unknown", not "Stream"
def test_build_day_ignores_future_unreleased_titles(): ...  # future vc=0 > today cannot shift build_day
def test_quality_score_does_not_double_count_synthetic_social(): ...  # 0-buzz item equals pure bayesian+fresh+pop
def test_short_titles_match_social_mentions_with_word_boundaries(): ...  # "RRR" matches, "ARRRGH" does not
def test_lead_word_strips_articles(): ...  # lead_word("The Dark Knight") == "dark"
def test_bayesian_quality_single_source_zero_votes(): ...  # returns 6.6 consistently across modules
def test_ta_ml_items_not_silently_labeled_telugu(): ...  # is_lang_verified=False or filtered out of te rails
def test_required_metadata_fields_serialized(): ...  # runtime, vote_count, keywords, original_title, media_type present
```

- [ ] **Step 2: Run tests to confirm RED**

Run: `pytest home-theatre-ai/tests/test_catalog_integrity_fixes.py -v`
Expected: FAIL on all assertions reflecting current bugs.

- [ ] **Step 3: Implement minimal fixes across `recommender.py`, `social_pulse.py`, `genre_expansion.py`, `generate_feed.py`**

Use `agent-reach web search` syntax (or `feedparser` cleanly without invalid `agent-reach get rss.read`). Remove hardcoded IG/X/Reddit genre/year bonuses from `quality_score`; retain `real_buzz_mentions` separately. Run `detect_catalog_outliers` on `monthly` too and call `stamp_rail_moods` before `OTTRouter.fit()`.

- [ ] **Step 4: Run new + existing unit tests**

Run: `pytest home-theatre-ai/tests/test_catalog_integrity_fixes.py home-theatre-ai/tests/test_recommender.py home-theatre-ai/tests/test_generate_feed.py home-theatre-ai/tests/test_genre_expansion.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add recommender.py social_pulse.py genre_expansion.py generate_feed.py tests/test_catalog_integrity_fixes.py
git commit -m "fix(recsys): preserve genres/ott/metadata, decouple synthetic buzz, unify bayesian quality"
```

---

### Task 2: Harden `gemini_enrich.py` (Header Key, Context, Content-Hash Cache) & Backfill Missing Cast/Director

**Files:**
- Modify: `home-theatre-ai/gemini_enrich.py:25-31,82-216`
- Modify: `home-theatre-ai/generate_feed.py` (ensure `CatalogEnricher` backfills missing `director`/`cast` for `en`/`hi` and `why` propagation across duplicate section refs)
- Modify: `home-theatre-ai/telugu_classifier.py:992-1013` (propagate `why` across duplicates)
- Test: `home-theatre-ai/tests/test_gemini_enrich_cache.py`

**Interfaces:**
- Produces:
  - `gemini_enrich.enrich_batch(..., cache_path: str = ".gemini_cache.json")` sending `x-goog-api-key` header (zero `?key=` query param), embedding `overview`, `director`, `cast`, `original_language` in prompt, and caching by `sha256(title|year|overview|director|cast|prompt_version)`.

- [ ] **Step 1: Write failing tests in `home-theatre-ai/tests/test_gemini_enrich_cache.py`**

```python
def test_api_key_sent_in_header_not_url(): ...  # captured mock request has x-goog-api-key, no "key=" in URL
def test_prompt_includes_overview_director_cast(): ...
def test_content_hash_cache_skips_unchanged_items_and_propagates_why(): ...  # 2nd call hits 0 API calls; duplicate dicts both get why
def test_missing_overview_regional_cold_item_safe(): ...  # no crash, sets is_dub=None unless evidenced
```

- [ ] **Step 2: Run tests to confirm RED**

Run: `pytest home-theatre-ai/tests/test_gemini_enrich_cache.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement header auth, grounded prompt, `.gemini_cache.json`, duplicate propagation, and doc update (`gemini-3.8-flash` chain instead of stale `2.0` docstring)**

- [ ] **Step 4: Run tests to verify GREEN**

Run: `pytest home-theatre-ai/tests/test_gemini_enrich_cache.py home-theatre-ai/tests/test_telugu_classifier.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add gemini_enrich.py telugu_classifier.py generate_feed.py tests/test_gemini_enrich_cache.py
git commit -m "fix(enrich): header API key, grounded prompt, hash cache, duplicate propagation"
```

---

### Task 3: Fix Client 60-Item Truncation, Unify Single-Profile Uncapped Store & Add Safe Migration

**Files:**
- Modify: `home-theatre-ai/generate_feed.py:6568-6575,7105-7300` (replace capped `ht_likes_v2_*`/`ht_ratings_v2_*` + mismatched `ht_rating_ts_v1` with uncapped `ht_profile_events_v3` keyed to `profile_id: "primary"`, idempotent migration from ALL legacy `localStorage` keys)
- Test: `home-theatre-ai/tests/test_profile_store_migration.py` (Playwright JS test)

**Interfaces:**
- Produces (JS global helper module embedded in `index.html`):
  - `ProfileStore.PROFILE_ID === "primary"`
  - `ProfileStore.recordEvent(type, itemId, value, meta)` where `type ∈ {"rate","like","unlike","watch","unwatch","ignore","unignore","watchlist_add","watchlist_remove","ott_launch","search","skip"}`
  - `ProfileStore.getState()` returning `{ profileId: "primary", ratings: Map<id,{stars,ts}>, likes: Set<id>, watched: Set<id>, ignored: Set<id>, watchlist: Set<id>, progress: Array, launchCounts: Object, events: Array }` (uncapped!)
  - `ProfileStore.migrateLegacy()` reading all `ht_likes_v2_*`, `ht_ratings_v2_*`, `ht_rating_ts_v1`, `ht_ai_watched_v1`, `ht_ai_ignored_v1`, `ht_in_progress_v1`, `ht_ai_launch_v1`, keeping newest timestamp on conflict, preserving >60 items
  - `ProfileStore.exportJson() -> string` and `ProfileStore.importJson(raw: string) -> {added, skipped, errors}`
  - `ProfileStore.importCsv(csvText: string, source: "imdb"|"letterboxd") -> {matched, unmatched}` (maps by normalized title+year or IMDb/TMDB ID when present)

- [ ] **Step 1: Write failing Playwright test `home-theatre-ai/tests/test_profile_store_migration.py`**

Tests: (a) seeding 125 legacy ratings + 90 likes across two device keys keeps ALL 125/90 after `migrateLegacy()` (newest high-ID items survive!); (b) corrupted JSON or missing `ht_rating_ts_v1` falls back safely without throwing; (c) re-running `migrateLegacy()` is idempotent (no duplicate events); (d) `exportJson`/`importJson` round-trips identically; (e) `importCsv` matches `"RRR"` (2022) and `"The Dark Knight"` (2008) from sample IMDb/Letterboxd rows.

- [ ] **Step 2: Run test to verify RED**

Run: `pytest home-theatre-ai/tests/test_profile_store_migration.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `ProfileStore` in `generate_feed.py` client script and switch readers/writers from legacy keys to `ProfileStore`**

Keep legacy keys read-only during migration (never delete until verified snapshot exported or v3 flag written). Store `ht_profile_events_v3` capped only by browser quota error handling (with toast warning + export prompt if `QuotaExceededError`).

- [ ] **Step 4: Run test + existing taste Playwright tests**

Run: `pytest home-theatre-ai/tests/test_profile_store_migration.py home-theatre-ai/tests/test_taste_home.py home-theatre-ai/tests/test_rating_alike.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add generate_feed.py tests/test_profile_store_migration.py
git commit -m "feat(store): uncapped single-profile event store with legacy migration and CSV/JSON import"
```

---

### Task 4: Multilingual Embedding Pipeline, `te`/`hi`/`en` Recall Benchmark & Quantized Offline Slice

**Files:**
- Create: `home-theatre-ai/data/golden_retrieval_te_hi_en.json` (30 curated query → relevant catalog movie ID pairs: 10 `te`, 10 `hi`, 10 `en`, including regional themes & zero-vote cold titles)
- Create: `home-theatre-ai/embeddings.py`
- Test: `home-theatre-ai/tests/test_embeddings.py`

**Interfaces:**
- Produces:
  - `embeddings.build_item_text(item: dict) -> str` (title, original_title, year, lang, genres, moods, director, cast, keywords, overview)
  - `embeddings.compute_embeddings(items: list[dict], provider: str, dims: int = 768, cache_path: str = ".embedding_cache.json") -> dict[int, np.ndarray]` (L2-normalized float32 vectors, content-hash cached)
  - `embeddings.benchmark_retrieval(emb_map: dict[int, np.ndarray], golden_path: str, ks: tuple[int, ...] = (5, 10)) -> dict[str, float]` (per-language `te`/`hi`/`en` `Recall@5`, `Recall@10`, `MRR`)
  - `embeddings.export_quantized(emb_map: dict[int, np.ndarray], out_bin: str, out_idx: str) -> dict` (`int8` per-row scaled matrix + `{ids, dims, scales}` JSON; target `≤ 1.2 MB` raw for 1,324×768)
  - Client JS loader fetches `embeddings.q8.bin` + `embeddings.idx.json` lazily after first paint (gracefully degrades to metadata-only if absent/offline).

- [ ] **Step 1: Write failing tests in `home-theatre-ai/tests/test_embeddings.py`**

```python
def test_build_item_text_handles_missing_director_cast_overview(): ...
def test_quantized_roundtrip_cosine_error_below_0_01(): ...  # max |cos_f32 - cos_q8| < 0.01
def test_content_hash_cache_avoids_reembedding_unchanged_items(): ...
def test_artifact_size_budget_1324_x_768(): ...  # raw bin <= 1.2 MB
def test_benchmark_retrieval_reports_te_hi_en_separately(): ...
```

- [ ] **Step 2: Run test to verify RED**

Run: `pytest home-theatre-ai/tests/test_embeddings.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `embeddings.py` + create `data/golden_retrieval_te_hi_en.json` + run empirical benchmark comparing `gemini-embedding-001` (MRL 768 via `x-goog-api-key` header) vs `BAAI/bge-m3` (if local/HF available); record winning provider & `te`/`hi`/`en` scores in `docs/RECOMMENDATION_RESEARCH.md` before locking default**

- [ ] **Step 4: Run tests to verify GREEN**

Run: `pytest home-theatre-ai/tests/test_embeddings.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add embeddings.py data/golden_retrieval_te_hi_en.json tests/test_embeddings.py
git commit -m "feat(embeddings): hash-cached multilingual embeddings, te/hi/en benchmark, int8 slice"
```

---

### Task 5: Stage 0 Hybrid Engine (RRF + Few-Shot Max-Sim + Bayesian Ridge + Cholesky-LinUCB + Calibrated MMR)

**Files:**
- Modify: `home-theatre-ai/recommender.py` (add `build_feature_vector`, `compute_decay_weight`, `rrf_fuse`, `FewShotLinearBandit`, `calibrated_mmr_select`; keep `mmr_rerank` as single canonical helper)
- Modify: `home-theatre-ai/generate_feed.py` (wire exact JS mirror in `tasteHomeScore`, `forYouScore`, `findSimilar`, `pickTasteHome`, `rollForTonight`, `renderLibrary`; fix `dailyBoost` overwhelming `normRel` inside `bandWidth=0.10`; fix `setRating(1..2)` `"More like this"` bug; fix `getViewAllMovies` Set mutation; fix unsplit `director` & `te`-only dub block in `findSimilar`; unify `progress`/`ignoredIds` filtering; replace fake `58–99%` match floor with calibrated honest score + `"Because you rated <Anchor> 5★ · <shared>"` reason tag; reserve 2 of 13 Taste Home slots for LinUCB exploration / regional cold picks)
- Test: `home-theatre-ai/tests/test_stage0_engine.py` (Python + JS parity tests)

**Interfaces:**
- Produces:
  - `compute_decay_weight(age_days: float, kind: Literal["explicit","implicit"]) -> float` (`explicit`: `max(0.55, 0.5**(age/180))`; `implicit`: `max(0.35, 0.5**(age/21))`)
  - `build_feature_vector(item, profile_ctx, emb_map, idf_stats) -> np.ndarray` (`shape=(36,), float32`, zero NaNs even when metadata/embedding missing):
    - `[0..2]`: `sim_pos_max`, `sim_pos_top3`, `sim_neg_max` (multi-modal anchor matching!)
    - `[3..12]`: IDF-weighted genre & mood match scores (pos minus neg)
    - `[13..18]`: `lang_match`, `director_match` (split, L2-shrunk), `cast_match` (split, L2-shrunk), `keyword_match`, `decade_match`, `runtime_match`
    - `[19..24]`: `bayesian_quality_norm` (single count!), `fan_consensus_norm`, `log_pop_penalty`, `freshness`, `ott_pref_match`, `is_cold_regional`
    - `[25..35]`: compact mood/language basis indicators for calibration & LinUCB uncertainty
  - `rrf_fuse(rankings: list[list[int]], k: int = 60, top_n: int = 120) -> list[int]`
  - `FewShotLinearBandit(d: int = 36, lam: float = 10.0, alpha: float = 0.35)` with `.update(x, reward)`, `.predict(x) -> (mean, ucb)`, `.to_json()` / `.from_json()` (Cholesky solve; separate `rating` Ridge head + `implicit` L2-Logistic or reward-mapped update)
  - `calibrated_mmr_select(candidates, scores, sim_fn, target_mix, k=13, lambda_rel=0.68, cal_weight=0.18, pop_penalty=0.06, explore_slots=2) -> list[int]`

- [ ] **Step 1: Write failing tests in `home-theatre-ai/tests/test_stage0_engine.py`**

```python
def test_eclectic_three_ratings_surfaces_both_positive_clusters_suppresses_negative(): ...
    # 5* Sci-Fi thriller + 5* Telugu family comedy + 1* slow horror -> top 10 contains BOTH clusters, 0 horror
def test_dual_timescale_decay_matches_180d_explicit_21d_implicit(): ...
def test_cold_te_zero_vote_missing_credits_produces_finite_score_and_explore_eligible(): ...
def test_article_prefixed_titles_never_collide_in_mmr_or_similar(): ...
def test_daily_jitter_cannot_override_clearly_superior_top_pick(): ...
def test_disliked_movie_never_shows_more_like_this_or_high_match_pct(): ...
def test_python_js_feature_and_score_parity(): ...  # max diff < 1e-3 on fixture items
def test_calibrated_mmr_breaks_drama_monopoly_and_reduces_mean_popularity(): ...
```

- [ ] **Step 2: Run test to verify RED**

Run: `pytest home-theatre-ai/tests/test_stage0_engine.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement Stage 0 helpers in `recommender.py` and matching JS engine in `generate_feed.py`**

Pin `explore_slots = 2` on the 13-card Taste Home rail (clearly labeled `"Try something new"` / `"Hidden gem"`). Hard-suppress `watched` + `ignored` + `1–2★` rated IDs from discovery rails (never fall back to disliked items at fake `67% match`; show empty-state + `+` prompt if all filtered).

- [ ] **Step 4: Run tests (Python + existing Taste/Rating Playwright suites)**

Run: `pytest home-theatre-ai/tests/test_stage0_engine.py home-theatre-ai/tests/test_taste_home.py home-theatre-ai/tests/test_rating_alike.py home-theatre-ai/tests/test_taste_home_build.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add recommender.py generate_feed.py tests/test_stage0_engine.py
git commit -m "feat(recsys): Stage 0 hybrid RRF + few-shot max-sim + LinUCB + calibrated MMR"
```

---

### Task 6: Single-Profile Supabase Schema, Sync Client & Impression/Skip Logging

**Files:**
- Create: `home-theatre-ai/supabase/migrations/20261219_single_profile_recsys.sql`
- Modify: `home-theatre-ai/voice-config.js` (add optional empty `recsysSupabaseUrl` / `recsysAnonKey` placeholders — never commit real keys or service-role!)
- Modify: `home-theatre-ai/generate_feed.py` (add `SyncAdapter` with offline queue + owner-auth session + `ImpressionLogger` for rail exposure/click/scroll-past skips)
- Test: `home-theatre-ai/tests/test_sync_and_impressions.py`

**Interfaces:**
- Produces SQL tables (all RLS-enabled, `owner_id UUID` bound to `auth.uid()`):
  - `profiles` (`id TEXT PRIMARY KEY DEFAULT 'primary'`, `owner_id UUID`, `display_name TEXT`, `created_at`) — seeded with 1 row `'primary'`
  - `user_events` (`id UUID PK`, `profile_id TEXT DEFAULT 'primary'`, `owner_id UUID`, `event_type TEXT`, `tmdb_id INT`, `media_type TEXT DEFAULT 'movie'`, `value NUMERIC`, `meta JSONB`, `device_class TEXT`, `client_event_id TEXT UNIQUE`, `created_at TIMESTAMPTZ`)
  - `impressions` (`id UUID PK`, `profile_id TEXT DEFAULT 'primary'`, `owner_id UUID`, `surface TEXT`, `position INT`, `tmdb_id INT`, `score NUMERIC`, `model_version TEXT`, `is_explore BOOL`, `clicked BOOL DEFAULT FALSE`, `shown_at TIMESTAMPTZ`)
  - `profile_model_state` (`profile_id TEXT PK`, `owner_id UUID`, `model_version TEXT`, `ridge_w JSONB`, `linucb_a JSONB`, `linucb_b JSONB`, `updated_at TIMESTAMPTZ`)
  - `catalog_embeddings` (`tmdb_id INT PK`, `provider TEXT`, `dims INT`, `content_hash TEXT`, `embedding halfvec(768)`, `updated_at TIMESTAMPTZ`)
  - `custom_items` (`tmdb_id INT`, `profile_id TEXT DEFAULT 'primary'`, `owner_id UUID`, `payload JSONB`, `added_at TIMESTAMPTZ`, PRIMARY KEY `(profile_id, tmdb_id)`)
- Note: **Do NOT execute migration automatically** against any existing project. User creates a dedicated new Supabase project and supplies keys via `.env` / GitHub Secrets + magic-link sign-in.

- [ ] **Step 1: Write failing tests in `home-theatre-ai/tests/test_sync_and_impressions.py`**

Tests: (a) SQL migration parses cleanly and declares `ENABLE ROW LEVEL SECURITY` on all 6 tables + zero `USING (true)` write policies; (b) JS `SyncAdapter` works cleanly offline when URL is empty (0 console errors, queues events locally); (c) `ImpressionLogger` deduplicates same-session `(surface, tmdb_id)` and marks `clicked=true` on modal open; (d) retry flush uses `client_event_id` idempotency key.

- [ ] **Step 2: Run test to verify RED**

Run: `pytest home-theatre-ai/tests/test_sync_and_impressions.py -v`
Expected: FAIL.

- [ ] **Step 3: Write SQL migration + `SyncAdapter` + `ImpressionLogger`**

- [ ] **Step 4: Run test to verify GREEN**

Run: `pytest home-theatre-ai/tests/test_sync_and_impressions.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261219_single_profile_recsys.sql voice-config.js generate_feed.py tests/test_sync_and_impressions.py
git commit -m "feat(sync): single-profile Supabase pgvector schema, RLS, offline queue, impression logging"
```

---

### Task 7: `+` UI Controls (Add/Rate/Watchlist/Custom Movie/Import) & Single-Profile Progress Meter

**Files:**
- Modify: `home-theatre-ai/generate_feed.py` (UI buttons, Quick-Add modal, Import/Export modal, Profile Taste drawer — **1 profile only**, zero multi-user switcher!)
- Test: `home-theatre-ai/tests/test_plus_data_ui.py` (Playwright at `390×844` mobile AND `1280×800` desktop, plus TV D-pad focus check)

**Interfaces:**
- Consumes: `ProfileStore`, `SyncAdapter`, Task 5 reason tags & match %.
- Produces:
  - Header/FAB **`+` button**: opens Quick-Add sheet with tabs: (1) Search catalog or live TMDB (when key/proxy configured; else manual/catalog add) → Rate `1–5★` / Like / Watchlist / Watched / Not For Me → stores via `ProfileStore.recordEvent` + `custom_items`; (2) **`+` Import** (migrate legacy `localStorage`, JSON restore, IMDb/Letterboxd CSV upload).
  - Card-level **`+` Watchlist / Quick-Rate** affordance (accessible, `aria-label`, `>=44px` tap target on mobile, TV D-pad focusable).
  - Single-profile taste drawer showing: **1 profile (`My Profile`)**, exact stored counts (`N ratings · M likes · K watchlist · I impressions`), top learned genres/moods/directors/languages (human-readable weights!), **Export JSON**, **Sync status**, and **Model Stage progress bar** (`Stage 0: Few-Shot Hybrid` → `Stage 1 GBDT Gate: X / 500 impression-logged rows`).

- [ ] **Step 1: Write failing Playwright tests in `home-theatre-ai/tests/test_plus_data_ui.py`**

Tests at `390×844` and `1280×800`: (a) clicking `+` opens Quick-Add modal, rating a movie immediately persists across reload and updates Taste Home rail + honest reason tag; (b) zero horizontal overflow at `390×844`; (c) keyboard/D-pad focus reaches `+` and closes modal on `Escape`; (d) no multi-profile switcher appears; (e) importing sample CSV increments profile counts immediately; (f) console errors = 0.

- [ ] **Step 2: Run test to verify RED**

Run: `pytest home-theatre-ai/tests/test_plus_data_ui.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `+` controls, Quick-Add/Import modals, and single-profile Taste drawer in `generate_feed.py`**

Follow existing dark cinema visual tokens (`#ht-*` CSS variables) — no unrequested redesign.

- [ ] **Step 4: Run Playwright tests + capture screenshots at `390×844` & `1280×800` for visual check**

Run: `pytest home-theatre-ai/tests/test_plus_data_ui.py home-theatre-ai/tests/test_ui_smoke.py -v`
Expected: PASS, zero overflow, zero console errors.

- [ ] **Step 5: Commit**

```bash
git add generate_feed.py tests/test_plus_data_ui.py
git commit -m "feat(ui): add + data entry, CSV/JSON import, and single-profile taste progress drawer"
```

---

### Task 8: Non-Circular Temporal Evaluation Harness, CI Caching & Stage 1 Shadow Gate

**Files:**
- Create: `home-theatre-ai/recsys_eval.py`
- Modify: `home-theatre-ai/recommender.py` (mark legacy `evaluate_catalog_model` deprecated `fixture_only=True`)
- Modify: `home-theatre-ai/.github/workflows/weekly-update.yml` (persist `.gemini_cache.json` + `.embedding_cache.json` via `actions/cache`, run `embeddings.py` export + `recsys_eval.py` gate)
- Test: `home-theatre-ai/tests/test_recsys_eval.py`

**Interfaces:**
- Produces:
  - `recsys_eval.temporal_cv(events: list[dict], impressions: list[dict], scorer_fn, min_train: int = 5, k: int = 10) -> dict` returning `{ndcg_at_k, hit_rate_at_k, rating_mae, rating_spearman, calibration_kl, ild, catalog_coverage, pop_lift, mode: "real"|"fixture_only"}`
  - `recsys_eval.stage1_gate_ready(events: list[dict], impressions: list[dict]) -> tuple[bool, dict]` (returns `True` ONLY if `labeled_rows >= 500` AND `explicit_neg_or_skips >= 50` AND shadow `LightGBM`/`CatBoost` beats Stage 0 on `temporal_cv` `ndcg_at_k` without worsening `calibration_kl` or `ild` by `>0.02`)

- [ ] **Step 1: Write failing tests in `home-theatre-ai/tests/test_recsys_eval.py`**

```python
def test_temporal_cv_never_leaks_future_events_into_train(): ...
def test_metrics_report_calibration_ild_coverage_and_pop_lift(): ...
def test_stage1_gate_blocks_promotion_below_500_rows_or_50_negatives(): ...
def test_stage1_gate_rejects_model_that_hurts_calibration_even_if_ndcg_up(): ...
def test_zero_real_events_labels_run_fixture_only(): ...
```

- [ ] **Step 2: Run test to verify RED**

Run: `pytest home-theatre-ai/tests/test_recsys_eval.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `recsys_eval.py` and update `weekly-update.yml` caching + export**

- [ ] **Step 4: Run full targeted test suite**

Run: `pytest home-theatre-ai/tests/test_recsys_eval.py home-theatre-ai/tests/test_catalog_integrity_fixes.py home-theatre-ai/tests/test_gemini_enrich_cache.py home-theatre-ai/tests/test_embeddings.py home-theatre-ai/tests/test_stage0_engine.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add recsys_eval.py recommender.py .github/workflows/weekly-update.yml tests/test_recsys_eval.py
git commit -m "feat(eval): expanding-window temporal CV, CI embedding cache, and Stage 1 GBDT gate"
```

---

## Execution Order & Optional `/ralph-loop` Mapping

Tasks 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 are strictly sequential (each depends on the previous task's interfaces). Once approved, you can execute them either:
- **Native single-session** (`superpowers:executing-plans`), or
- **`/ralph-loop`** (append Tasks 1–8 as `- [ ] Task N -> verify: <pytest cmd>` in `home-theatre-ai/PRD.md`, one fresh subagent iteration per task).

## Optional Follow-Up (`/writing-skills`, Not Executed Yet)

Only after Stage 0 ships and real user events accumulate, consider authoring one reusable skill (`recsys-small-n-auditor`) via TDD (`writing-skills` Iron Law) covering temporal leakage checks, 60-item cap / truncation audits, synthetic-buzz detection, and `te`/`hi`/`en` embedding retrieval benchmarking. Skip creating it now to avoid untested skill overhead.

## Security & Verification Sign-Off (Planning Stage)

- Checked: zero code/DB files edited during discovery/planning; no secrets printed; unrelated Supabase projects left untouched; `gemini_enrich.py` query-param API key & RLS ownership baked into Tasks 2 and 6.
- Deferred / unverified before execution: exact Supabase Free-tier storage cap, Gemini Embedding API pricing, and live `te` recall score of `gemini-embedding-001` vs `BAAI/bge-m3` (resolved empirically in Task 4 before locking default).
- Pre-existing security items noted outside this plan's scope: tracked `android-tv-app/tv-release.keystore`, 4-digit voice pairing code TTL (`remote.html`), non-constant-time webhook check (`agentphone-webhook`).
