# Classifier & Data Accuracy Report

Measured on `c:\Users\anjan\Desktop\TV\home-theatre-ai` (`build_day=2026-12-22`, IST verification date `2026-12-28`). Zero fabricated movie metadata, zero live anti-bot bypasses, zero secrets logged.

## 1. Catalog Audit (`web/public/data/*.json`)

| Metric | Before | After | Notes |
| --- | ---: | ---: | --- |
| `catalog.json` total movies | 1,350 | 1,350 | Zero duplicates, `year >= 2000`, `is_released === true`, `adult === false` |
| `data/tmdb_metadata_cache.json` entries | 1,349 | 1,350 | Fetched last uncached title `1084244` (`Toy Story 5`) in `1.2s`; 45 entries are TMDB 404 (44 synthetic `9000001+` + `1815727 Pallavi`) |
| `missing_runtime` | 78 | 77 | 45 are 404/synthetic IDs; 32 real TMDB entries have no runtime on TMDB |
| `missing_keywords` | 490 | 489 | Remaining 489 have empty keywords in TMDB |
| `with_collection_id` / `collection_name` | 253 | 254 | `+1` (`Toy Story 5`) |
| `missing_director` / `missing_cast` | 10 / 8 | 10 / 8 | 100% of `cast` values are normalized `str` |
| `missing_poster` | 50 | 50 | 44 are 404/synthetic IDs; 6 real TMDB entries have no poster |
| `pre2000` / `not_released` / `adult` | 0 / 0 / 0 | 0 / 0 / 0 | All gates hold |
| `not_ott_available` | 270 | 270 | Theatrical / pre-OTT / unmapped titles excluded from OTT-only shelves |
| `underrated_gems` (count / non-OTT) | 31 / 0 | 31 / 0 | Strictly OTT-available |
| `new_this_week` (count / non-OTT / chrono) | 12 / 0 / `true` | 12 / 0 / `true` | Dates `2026-12-11` -> `2026-10-02` (`fallback_used=true`, 30d window) |
| `daily_picks_count` / `daily_picks_seed` | 20 / `2026-12-22` | 20 / `2026-12-22` | Synced to `build_day`; `active_ist_festival = christmas` (`["te", "hi"]`; `2026-12-28` IST returns `null` because window ends Dec 26) |
| `buzz_source` (`unavailable` / `curated` / `reddit_curated`) | 0 / 0 / 51 (`1,299 "none"`) | 1,261 / 38 / 51 | Fixed stale pre-fix export where `1,299 "none"` entries still carried heuristic `x_buzz`/`ig_buzz`/`reddit_wom`/`social_score` |
| `unavailable` with non-null `social_score` / `x_buzz` / stale note | 1,299 / 1,299 / 82+ | 0 / 0 / 0 | Honest Bayesian-only `match_pct = clamp(round(bayesian * 10.5), 60, 96)` |

### Language Slices

| Slice | Count | Missing Runtime | Missing Keywords | With Collection | Buzz Unavailable / Curated |
| --- | ---: | ---: | ---: | ---: | ---: |
| `catalog-te.json` | 483 (was 484) | 57 | 293 | 44 | 403 / 80 |
| `catalog-hi.json` | 404 | 5 | 140 | 75 | 400 / 4 |
| `catalog-en.json` | 383 (was 382) | 2 | 8 | 130 | 378 / 5 |
| `catalog-dubs.json` | 134 | 13 | 66 | 10 | 82 / 52 |

Note on `catalog-te.json` `484 -> 483` (`catalog-en.json` `382 -> 383`): movie `499371` (`Titanic`, 2026, `lang_code: "en"`, no `telugu_dubbed` tag) previously leaked into `catalog-te.json` with a stale `dub_lang: "te"` field; `tools/export_web_catalog.py` now keeps it in `catalog-en.json`.

### MiroFish Persona Loop (`tools/mirofish_persona_loop.py --rounds 5`)

- `node_count`: `8,723 -> 8,727` (`movie_count=1,350`, `director_nodes=1,017`, `actor_nodes=3,443`, `genre_nodes=17`, `platform_nodes=12`, `keyword_nodes=2,884 -> 2,888`, `telugu_dub_count=45 -> 52`)
- `overall_score`: `100/100`, `all_personas_converged`: `true`, `failed_checks`: `[]`

## 2. Classifier Accuracy & Speed (`rules` Cold-Runner Tier)

Evaluated via `tools/audit_classifier.py` and offline 5-fold deterministic holdout on `.catalog_cache.json` (`1,069` movies, `HT_CLASSIFIER=rules`):

| Probe | Before | After | Details |
| --- | ---: | ---: | --- |
| `tools/audit_classifier.py` | PASS (`0.898`) | **PASS (`0.900`)** | Per-mood fresh-vs-cached F1: `comedy=0.893`, `thriller=0.907`, `adventure=0.910`, `romance=0.950`, `family=0.878`, `horror=0.964`, `edge_of_seat=0.797` |
| Seed anchors (raw classifier) | `100/100` (100%) | **`100/100` (100%)** | All 100 catalog-present curated anchors hit their bucket |
| Raw rail keep-ratio (pre-stamping) | 83%-100% | 83%-100% | `comedy=85/88`, `thriller=84/86`, `edge_of_seat=39/39`, `adventure=89/95`, `romance=95/97`, `family=73/88`, `horror=62/68` |
| External `social_mood_gold` XY holdout (19 titles) | `0.580` | **`0.580`** | `edge_of_seat=0.833`, `horror=0.667`, `romance=0.667`, `family=0.625`, `comedy=0.571`, `adventure=0.500`, `thriller=0.200`; misses are multi-label community tags (`Dookudu`, `Anukokunda Oka Roju`, `Race Gurram`, `Kshanam`, `Brochevarevarura`) |
| Blended internal holdout (214 movies, vs heuristic teacher) | `P=0.996 / R=0.816 / F1=0.897` (prior build `classifier-model.json`) | `P=0.997 / R=0.750 / F1=0.857` | Disclosed caveat: teacher uses `genre_prior + keyword_prior`, which `classify()` also blends in |
| Pure text-student holdout (193 movies, `text_scores` only) | not separated | **`P=0.541 / R=0.887 / F1=0.673`** | Measured without genre/keyword priors for honest generalization visibility |
| `audit_classifier` runtime | `25,206 ms` | **`11,396 ms`** (`2.21x` faster) | Precompiled `_HORROR_TERM_RES`, `_TENSION_EDGE_RES`, `_TELUGU_POS_RES`, `_TELUGU_NEG_RES` |
| `TeluguClassifier.fit()` runtime | `15,416 ms` | **`8,451 ms`** (`1.82x` faster) | Same regex precompilation |
| Inference across 1,069 movies | `13,822 ms` (`12.93 ms/movie`) | **`6,818 ms`** (`6.38 ms/movie`, `2.03x` faster) | Identical accuracy across all gates |

### Code Fixes Applied

- `telugu_classifier.py`: replaced fragile `endswith(...)` heuristic in `_word_re()` with explicit `_PREFIX_STEMS` (`investigat`, `smuggl`, `interrogat`, `obsess`, `stalk`, `abduct`, `kidnap`, `impersonat`, `entangle`, `exorcis`). Verified all 10 inflections match (`0.34`/`0.68`) while `award`/`person`/`glove` stay `0.0`. Precompiled regex tables for `2.0x`–`2.2x` speedup.
- `social_pulse.py`: widened `extract_squashed_mentions()` token window from `6` to `8` so multi-word curated titles like `Aadarsha Kutumbam House No: 47 - AK47` match; trimmed leading spaces on 2 `CURATED_SOCIAL_BUZZ` badges (`godavari`, `goodachari`). Short-title uppercase gating stays intact (`MAD` matches if keyed, lowercase `mad` and `418` skipped).
- `genre_expansion.py`: fixed `_title_ok()` substring bug (`"rating"` -> `(?<!\w)(?:imdb|ratings?|http|www\.)`) so valid titles like `"Operating Room"` and `"Celebrating Love"` are kept while `"IMDb rating: 8.5"` and `"Top Rating"` are still rejected.
- `gemini_enrich.py`: stripped whitespace before lowercasing `entry["language"]`, preserved existing `item["is_dub"]` when `entry["is_dub"] is None`, and normalized case when counting language corrections.
- `tools/export_web_catalog.py`: normalized stale `buzz_source: "none"` entries to `"curated"` (38 `CURATED_SOCIAL_BUZZ` matches) or `"unavailable"` (1,261 titles with `x_buzz`/`ig_buzz`/`reddit_wom`/`social_score = null`, Bayesian-only `match_pct`, and cleaned heuristic chatter note).
- `tools/seed_visual_embeddings.py`: switched `fetch_tmdb_still_urls()` to prefer `Authorization: Bearer` for v4 tokens (URL-encoded `?api_key=` fallback only for v3 keys).
- `agent_reach_sources.py`: audited; left `len(needle) < 4` guard intact as required by `test_extract_mentions_is_word_bounded_and_deterministic`.

## 3. OTT Redirect & Host Verification

Static validation across ALL `1,459` `actions` and `deeplinks` in `web/public/data/catalog.json`:
- `bad_schemes`: `0` (all `web_url` values use `https://`; all `launch_url` values use `_SAFE_LAUNCH_SCHEMES`)
- `action_host_mismatches`: `0`
- `deeplink_host_mismatches`: `0`
- `ott_pick_bad`: `0`

Live bounded hop-by-hop check (`allow_redirects=False`, max 5 hops, strict HTTPS per hop, no CAPTCHA/anti-bot bypass) across all 13 unique `(platform, host)` pairs:

| Platform | Sample Host | Hops | Final Status | Final Host | Loop / Unsafe Hop |
| --- | --- | ---: | ---: | --- | --- |
| Amazon Prime Video | `app.primevideo.com` | 2 (`302 -> 200`) | 200 | `www.primevideo.com` | false / false |
| Amazon Prime Video | `www.primevideo.com` | 1 | 200 | `www.primevideo.com` | false / false |
| Apple TV | `tv.apple.com` | 1 | 200 | `tv.apple.com` | false / false |
| JioHotstar | `www.hotstar.com` | 1 | 200 | `www.hotstar.com` | false / false |
| Lionsgate Play | `lionsgateplay.com` | 1 | 200 | `lionsgateplay.com` | false / false |
| MUBI | `mubi.com` | 2 (`302 -> 200`) | 200 | `mubi.com` | false / false |
| Netflix | `www.netflix.com` | 2 (`301 -> 200`) | 200 | `www.netflix.com` | false / false |
| SonyLIV | `www.sonyliv.com` | 0 | `ReadTimeout` (3/3 samples at 12s) | `www.sonyliv.com` | false / false |
| Sun NXT | `www.sunnxt.com` | 1 | 200 | `www.sunnxt.com` | false / false |
| Vi Movies & TV | `moviesandtv.myvi.in` | 1 | 200 | `moviesandtv.myvi.in` | false / false |
| YouTube | `www.youtube.com` | 1 | 200 | `www.youtube.com` | false / false |
| ZEE5 | `www.zee5.com` | 1 | `403` (bot-wall/WAF, not bypassed) | `www.zee5.com` | false / false |
| aha | `www.aha.video` | 1 | 200 | `www.aha.video` | false / false |

## 4. Remaining Known Gaps

- `tools/enrich_catalog_metadata.py` still passes `?api_key=` for 32-char v3 `TMDB_API_KEY` (`.env` holds a v3 key; upgrading `.env` to a TMDB v4 Read Access Token switches both `enrich_catalog_metadata.py` and `seed_visual_embeddings.py` exclusively to `Authorization: Bearer`).
- `44` synthetic `9000001+` entries and `1815727` (`Pallavi`) have no TMDB record (`404`); `32` real TMDB entries lack runtime and `6` lack posters upstream.
- `generate_feed.py` still emits `"buzz_source": str(social.get("buzz_source") or "none")` if `index.html` is rebuilt with a legacy social dict; `export_web_catalog.py` normalizes it cleanly.
- `social_mood_gold` only contains 19 community titles (`thriller` F1 is `0.200` on that small slice); expanding `tests/data/raw/` would reduce variance.
- `SonyLIV` timed out (likely WAF/geo-block outside India) and `ZEE5` returned HTTP `403` (WAF/bot protection); both are host-verified valid `https://` links and were not bypassed.
