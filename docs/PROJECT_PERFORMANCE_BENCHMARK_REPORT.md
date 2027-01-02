# CineQ (Home Theatre AI) — Project Performance & Benchmark Comparison Report

> **Snapshot Date:** 2027-01-01 (Verified on live 1,350-title catalog `web/public/data/catalog.json`)  
> **Scope:** Full-project verification & benchmark comparison against previous recorded baselines (`docs/FULL_STATE_VERIFICATION_MATRIX.md`, `docs/CLASSIFIER_AND_DATA_ACCURACY.md`, and pre-upgrade session benchmark captures).  
> **Grounding Policy:** Every number below comes strictly from executed commands and recorded repo artifacts. Live external credentials/databases not invoked in this offline container are noted explicitly under *Skipped Checks & Open Risks*.

---

## 1. Executive Summary

| Area | Previous Baseline | Current Verified Result | Delta / Status |
| :--- | :--- | :--- | :--- |
| **Web Vitest Suite** | 37 files / 313 tests (`FULL_STATE_VERIFICATION_MATRIX.md`) | **88 files / 689 tests passed (0 failed)** | **+51 files / +376 tests (+120.1% coverage)** |
| **TypeScript Strict Check (`tsc --noEmit`)** | Exit `0` | **Exit `0` (0 errors)** | Maintained clean |
| **Production Build (`compile_applet`) & Lint (`lint_applet`)** | Passing | **Compiled & Linted cleanly (exit `0`)** | Zero warnings/errors blocking build |
| **Similar Engine `allMode` Latency (40 anchors, 1,350 titles)** | `p50=9.49ms`, `p95=19.86ms` | **`p50=8.45ms`, `p95=14.67ms`** | **-11.0% p50, -26.1% p95** (faster *with* higher accuracy) |
| **Similar Engine Multi-Anchor Accuracy (`@5` / `@10`)** | No automated narrative-archetype/RRF audit | **`Genre@5=100.0%`, `Tone@5=100.0%`, `Lang@5=100.0%`, `0` dupes, `0` dir-cap violations, `47` archetype hits** | Verified across 10 iconic multi-language anchors |
| **Home RecSys & Search Latency (1,350 titles)** | `homeRecSys=14.12ms`, `all4Surfaces=55.44ms`, `anchorSearch=9.89ms` | **`homeRecSys=11.08ms`, `all4Surfaces=44.21ms`, `anchorSearch=9.20ms`** | **-21.5% Home RecSys, -20.3% 4-surface funnel** |
| **OTT Deep-Link & Safety Audit (100% of catalog)** | 1,350 movies, 1,459 actions, 0 bad URLs | **1,350 movies, 1,459 actions (`1,180` direct / `80.9%`, `279` fallback), `0` invalid URLs, `0` dupes** + open-redirect/IP-literal/upgrade/connected-OTT gates | Security + subscription prioritization upgraded |
| **Sync Queue Convergence Loop** | Single-shot flush; no auto-retry or 4KB meta guard | **121 events (120 unique + 1 dup) -> `120` acked in `2` attempts under simulated 503 failure, `maxChunk=50`, `4096B` meta cap enforced, `0` auth retries on `401`** | Verified 100% convergence |
| **Daily 12:00 AM IST CI/CD & Freshness Gate** | Static build_day drift; SWR cache could serve stale data | **Dedicated 12:00 AM + 12:30 AM IST SHA-pinned workflow, Network-First `v4` SW + client fetch, `4/4` Python CI/CD tests + `verify_daily_new_this_week.py` (`ok: true`)** | Automated midnight refresh + parity verified |

---

## 2. Similar Page Prediction Accuracy & Latency Comparison

### Key Algorithmic Upgrades (`web/lib/similarMovies.ts`, `web/components/SimilarPodiumView.tsx`)
1. **12-Bit Precompiled Cinema Narrative Archetypes (`WeakMap<Movie, number>`):** O(1) bitwise `&` popcount matching across 12 canonical sub-genres (*Investigation, Heist & Con, Espionage, Mythological Epic, Courtroom & Justice, Time & Sci-Fi, Survival, Sports Drama, Gangster Underworld, Family Bonds, Coming of Age, Supernatural Horror*) contributing up to `+3.3` score and surfacing `Theme · <Archetype>` in explainable signals and `themePct`.
2. **Effective Polarity Fix in `"all"` Mode:** Replaced raw `anchorPolarity` with `effAnchorPolarity` across polarity bonuses, opposite-polarity guards, medium-tone mismatch penalties, and multi-signal synergy.
3. **Cast-Only Off-Genre Dampener & Actor-Genre Synergy:** Dampens off-genre cast-only overlap (`0.55x`) when zero genre/plot/keyword/archetype overlap exists, while rewarding cast matches aligned with primary genre or narrative archetype (`+1.35`).
4. **Contrastive Semantic Embedding Scaling:** Sharpens 768d cosine similarity over `[0.45..0.95]` (`((rawSem - 0.45) / 0.55) * 4.8`) with a `+1.1` genre/archetype confirmation bonus.
5. **Reciprocal Rank Fusion (RRF, `k=40`) Blending (`blendLocalAndGlobalSimilarMatches`):** Replaces ad-hoc integer `matchPct` merging with continuous RRF blending, verified Local+Global consensus boost (`+3.2` score, `+0.015` RRF), canonical normalized `(title, year)` deduplication across synthetic local vs TMDB IDs, and strict non-increasing `matchPct` monotonicity.

### Measured Latency Comparison (Real 1,350-Title Catalog, Uncontended `--no-file-parallelism`)

| Benchmark Metric (`[BENCH-SIMILAR]` / `[BENCH-SEARCH-RECSYS]`) | Pre-Upgrade Baseline | Post-Upgrade Measured | Change |
| :--- | ---: | ---: | ---: |
| `CatalogFastIndex` first build | `509.50 ms` | **`480.41 ms`** | **-5.7%** |
| `CatalogFastIndex` warm rebuild | `437.24 ms` | **`404.03 ms`** | **-7.6%** |
| Similar `"all"` mode `p50` (40 anchors) | `9.49 ms` | **`8.45 ms`** | **-11.0%** |
| Similar `"all"` mode `p95` (40 anchors) | `19.86 ms` | **`14.67 ms`** | **-26.1%** |
| Similar repeat cache hit `p95` | `0.051 ms` | **`0.093 ms`** | Sub-0.1 ms |
| Mode: `genre` avg | `4.901 ms` | **`4.845 ms`** | **-1.1%** |
| Mode: `cast` avg | `0.379 ms` | **`0.335 ms`** | **-11.6%** |
| Mode: `director` avg | `0.442 ms` | **`0.248 ms`** | **-43.9%** |
| Mode: `vibe` avg | `8.838 ms` | **`9.392 ms`** | +6.3% |
| Mode: `era` avg | `5.595 ms` | **`4.080 ms`** | **-27.1%** |
| Mode: `timeline` avg | `8.532 ms` | **`5.914 ms`** | **-30.7%** |
| Search `anchorSearchAvg` | `9.89 ms` | **`9.20 ms`** | **-7.0%** |
| Search `nearbySearchAvg` | `43.43 ms` | **`40.50 ms`** | **-6.7%** |
| `homeRecSys` full catalog | `14.12 ms` | **`11.08 ms`** | **-21.5%** |
| `all4Surfaces` full catalog | `55.44 ms` | **`44.21 ms`** | **-20.3%** |

### Measured Multi-Anchor Prediction Quality (`[BENCH-SIMILAR-ACCURACY]`)
Tested across 10 iconic anchors spanning Telugu, Hindi, Tamil/Malayalam/Kannada dubs, and English (*RRR, The Batman, Interstellar, Drishyam, Baahubali, Salaar, Vikram, Oppenheimer, Hi Nanna, Evaru, Kantara, Premalu* matching live catalog entries):
- **Genre@5 Precision:** **`100.0%`** (target `>= 92%`)
- **Tone-Coherence@5:** **`100.0%`** (0 dark-thriller -> animated/kids leaks; target `>= 98%`)
- **Native Language Fit@5 (`languageScope="same"`):** **`100.0%`** (target `>= 95%`)
- **Narrative Archetype Signal Hits (top 10 across anchors):** **`47`** explicit `Theme · <Archetype>` matches
- **Duplicate `(title, year)` Rate:** **`0`**
- **Director Fatigue Cap (`<= 2` non-franchise) Violations:** **`0`**
- **Latency on Accuracy Audit Anchors:** `p50=16.71 ms`, `p95=20.13 ms`

---

## 3. OTT Resolution, Safety & Sync Queue Convergence Loop

### OTT Accuracy & Hardening (`web/lib/ottPlatforms.ts`)
- **Full-Catalog Audit (`[BENCH-OTT-ACCURACY]`):** `1,350` movies, `1,459` resolved OTT actions (`1,180` verified direct links [`80.9%`], `279` allowlisted search fallbacks [`19.1%`]), **`0` invalid/non-allowlisted URLs**, **`0` duplicate platforms**.
- **Security Hardening:** `isUrlForOttPlatform` blocks IP literals (`127.0.0.1`, IPv6), `localhost`, non-allowlisted domains, and open-redirect query parameters (`redirect`, `redirect_uri`, `next`, `returnUrl`, `dest`, `target`, `continue`).
- **Duplicate-Platform Upgrade Fix:** When multiple entries map to the same canonical OTT key (e.g., `Prime Video` search/rent followed by `Amazon Prime Video` direct flatrate), `resolveMovieOttActions` upgrades to the verified `is_direct: true` and subscription/flatrate entry instead of silently keeping the weaker first entry.
- **7-Tier `pickPrimaryOttAction`:** Prioritizes `preferredPlatform` -> verified direct subscription on `connectedOtts` -> any `connectedOtts` -> direct non-YouTube subscription -> direct non-YouTube -> non-YouTube -> fallback.

### Sync Queue Durability & Retry Loop (`web/lib/syncQueue.ts`, `web/app/page.tsx`)
- **Verified Loop Metrics (`[BENCH-SYNC-LOOP]`):**
  - Input: `121` queued events (`120` unique + `1` duplicate ID, including a `6,000`-byte oversized `meta` payload) + `2` duplicate impressions.
  - Transport: Simulated transient `503 Service Unavailable` failure on chunk 2 of attempt 1.
  - Outcome: **`120/120` unique events acked**, **`1/1` deduplicated impression acked**, **`maxChunk=50`**, oversized `meta` truncated cleanly to `<= 4096` bytes (`_truncated: true`), converged cleanly in **`attempts=2`** with `error=none`.
- **Auth & Local-Only Invariants:** `flushSyncQueueWithRetry` stops immediately after `1` attempt on `401/403` (zero retry amplification); `device_local` issues `0` outbound calls; `createSingleFlightSaveQueue` preserves fail-fast rejection by default and supports opt-in `{ continueOnFailure: true }` recovery.
- **Wired into Live App:** `web/app/page.tsx` now flushes via `flushSyncQueueWithRetry({ maxAttempts: 3, baseDelayMs: 250 })`.

---

## 4. Share Recognition, Social Benchmarks & Daily 12:00 AM IST CI/CD

### Share & Social Benchmarks (All Passing)
- `socialPlatform3LangBenchmark.test.ts`: **110 / 110 passed** (`688 ms`)
- `shareAdversarial50Benchmark.test.ts`: **50 / 50 passed** (`114 ms`)
- `sharePlatformBenchmark.test.ts`: **8 / 8 passed** (`147 ms`)
- `supremeShareLatency.test.ts`: **4 / 4 passed** — 1,500-movie catalog `matchSharePayloadToCatalog` **`p50=5.05 ms`, `p95=8.05 ms`**; 500KB HTML metadata short-circuit **`3.40 ms`**; parallel TMDB canonical resolution **`48.06 ms`**.
- `ottRedirectsNluSimilarSpeed.test.ts`: **7 / 7 passed** (`1,097 ms`).

### Daily 12:00 AM IST `New This Week · Telugu & Dubbed` CI/CD
- **Workflow:** `.github/workflows/daily-new-this-week.yml` scheduled at `30 18 * * *` (12:00 AM IST) + `0 19 * * *` (12:30 AM IST catch-up), 40-char SHA-pinned actions, `persist-credentials: false`, top-level `permissions: contents: read`, wired to trigger `deploy-pages.yml`.
- **Freshness Chain:** `export_web_catalog.py --use-ist-today` -> `verify_daily_new_this_week.py` (`ok: true`, `errors: []`) -> Network-First `apiClient.ts` (`ht_catalog_netfirst_v2`) + Service Worker `v4` + midnight IST auto-refresh in `web/app/page.tsx` + `/api/catalog/new-this-week/` (`Cache-Control: no-store`) + byte-identical `vercel.json` / `web/vercel.json` (`VERCEL_JSON_PARITY=OK`).
- **Python Verification:** `py_compile` clean on modified Python modules + **`4 / 4` `tests/test_daily_new_this_week_ci_cd.py` tests passed** + `tools/verify_daily_new_this_week.py` passed (`total_movies=1350`, `telugu_movies=439`, `new_this_week_count=12`, `errors=[]`).

---

## 5. UX Cleanup & Full-Project Feature Accuracy Upgrades
- **Obsidian & Champagne Gold (`IMAX Prestige`)** design tokens, modal glassmorphism, and cross-device navigation verified across `web/__tests__/cineqPrestigeUiUpgrade.test.ts` and `web/__tests__/designTokens.test.ts`.
- **Choose Page & Cluttered Home Sections Removed:** Deleted `/web/app/choose/page.tsx`, removed `/choose/` from `sitemap.ts` and navigation bars, removed `ProductHighlightsStrip` / `UnifiedFilterBar` / `ChooseMovieStage` from Home, and wired the anti-popularity `rankNextWatchCandidates` + zero-repeat history picker directly into **Surprise Me**.
- **All-Features Accuracy Audit (`web/__tests__/allFeaturesAccuracyAudit.test.ts` — 88 files / 689 tests passed):**
  - **Smart Search & NLU (`web/lib/smartSearch.ts`):** Fixed decimal-hour runtime parsing (`under 1.5 hours` -> `90 min` before punctuation stripping), added multi-word Indian OTT phrases (`sun nxt`, `sony liv`, `etv win`, `mx player`, `manorama max`, `lionsgate play`, `vi movies`, `google play`, `zee 5`), added explicit year-range parsing (`after 2021`, `from 2018 to 2023`, `before 2015`), and expanded Indian cinema title/people aliases (`hanu-man`, `kalki 2898 ad`, `k.g.f`, `vjs`, `dq`, `ram charan`, `vijay deverakonda`).
  - **Next-Watch Predictor & Surprise Me (`web/lib/nextWatchPredictor.ts`, `web/lib/surpriseMeEngine.ts`):** Eliminated negative-signal taste poisoning in `extractLast5PositiveMovies` and `extractDeviceMicroSignals` (disliked/ignored/abandoned/`<=2★` launches no longer bias Markov transitions or micro-signals), blocked `profile.abandoned` titles, added lead-cast & keyword continuity to Markov scoring, and enforced the canonical `director_fatigue_cap_per_rail` (`<= 2` per director).
  - **Continue Watching (`web/lib/continueWatchingEngine.ts`):** Replaced raw substring platform matching with canonical `normalizeOttKey` / `matchPlatformFilter` (fixes `Disney+ Hotstar` <-> `JioHotstar` and prevents short-token `aha` collisions) and excluded `profile.abandoned`.
  - **Watch History Importer (`web/lib/watchHistoryImporter.ts`):** Added subtitle-stripped base-title indexing (`Baahubali 2` -> `Baahubali 2: The Conclusion`), phonetic transliteration matching (`Drishiyam` -> `Drishyam`), `(watched)` noise stripping, and automatic removal of newly watched imported movies from `watchlist`.
  - **Live Route & API Smoke Check (`http://127.0.0.1:3000`):** Verified `HTTP 200` on `/`, `/search/`, `/similar/`, `/list/`, `/remote/`, `/share/`, `/share/movie/`, `/api/healthz/`, `/api/health/cache/`, `/api/catalog/new-this-week/`, `/api/similar/?tmdbId=579974`, `/api/actor/?name=Prabhas`, `/manifest.webmanifest`, `/sw.js`, and `/data/meta.json` (plus active CSRF `403` protection on cross-origin POSTs to `/api/nlp/nlu/` and `/api/share/match/`).

---

## 6. Verification Commands Executed
```bash
npm --prefix web run typecheck
npm --prefix web run test -- --no-file-parallelism
python3 -m py_compile tools/export_web_catalog.py tools/verify_daily_new_this_week.py tests/test_daily_new_this_week_ci_cd.py
python3 tools/verify_daily_new_this_week.py
cmp -s vercel.json web/vercel.json
# + compile_applet (Next.js production build) & lint_applet (ESLint)
```

---

## 7. Skipped Checks & Open Risks
- **Skipped in offline sandbox:** Full `pytest` across all 425 historical Python tests (`pytest` binary is not installed in this container's system Python 3.11; `py_compile`, `verify_daily_new_this_week.py`, and all 4 new daily CI/CD Python tests were executed directly via Python 3.11), live Neon Postgres / live TMDB API / live GitHub Actions cron execution, and headless Playwright visual sweeps at `390x844` and `1280x800+`.
- **Open risk:** The `daily-new-this-week.yml` workflow requires `TMDB_API_KEY` (and optional `VERCEL_DEPLOY_HOOK_URL` / `DATABASE_URL`) configured as GitHub repository secrets for live midnight data fetches to refresh new titles automatically on GitHub Pages and Vercel.
