# Plan 01: Contracts, Bridge & Silent Bug Fixes

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Lock a single cross-language recommendation/telemetry contract and eliminate existing silent bugs across the Android TV bridge, voice relay, FastAPI recommendation router, neural refit path, and synthetic social pulse before wiring auth or live telemetry.

**Architecture:** Introduce `shared/recsys_contract.json` as the single source of truth loaded by both Python and TypeScript (Strangler Fig + Anti-Corruption Layer). Fix the `web/` ↔ `MainActivity.java` 4-arg `launchOtt` mismatch, unify `VoiceCommandPayload` across companion surfaces, stop `recommendations.py` from starving/dropping `muse_discoveries`, default `PersonalRecSysPipeline.recommend(..., train_models=False)`, and decouple synthetic fallback buzz from `match_pct`.

**Tech Stack:** JSON Schema-free contract file (`shared/recsys_contract.json`), Python 3.12+ (`pytest`, FastAPI, `pydantic`, `recsys_models`, `social_pulse.py`), Next.js 15 + TypeScript + Vitest (`web/`), Supabase Edge Function TypeScript (`agentphone-webhook`).

**Spec:** `docs/superpowers/specs/2026-12-21-system-design-architecture.md`

## Global Constraints

- `primary_profile_id`: `"primary"` (transparently migrating local `"anjani"` in `web/lib/profileStore.ts`).
- `recency_half_life_days_long`: `180` (floor `0.55`); `recency_half_life_days_short`: `45` (floor `0.20`).
- `daily_rotation_band_width`: `0.16`; `preview_debounce_ms`: `400`; `dwell_impression_ms`: `1500`.
- `min_release_year`: `2000` across all languages (CI year-floor gate enforced on `#ht-catalog-data` and `.catalog_cache.json`).
- `director_fatigue_cap_per_rail`: `2`; `max_event_meta_bytes`: `4096`; `local_event_ring_capacity`: `2000` (hard cap `5000`).
- Never embed static secrets in static bundles (`NEXT_PUBLIC_API_TOKEN`, `NEXT_PUBLIC_FIXED_PAIR_CODE`, `VITE_API_TOKEN` removed).
- Browser API requests to FastAPI use `credentials: "include"` and `X-Requested-With: HomeTheatreAI` (no `X-HT-Transport` header).
- Preserve dirty workspace baseline (`graphify-out/*`, `working.md`, `scratch/`); do not modify unrelated files.
- CI model-quality gate must keep `pre_2000_count == 0`, `genre_coverage >= 0.50`, `diversity_score >= 0.30`.

## Review Focus

1. **Corrupted or missing `"anjani"` migration state**: `loadProfiles()` receives legacy `ht_profiles_v2` containing `id: "anjani"` AND/OR an already-migrated `id: "primary"` entry — migration must merge without duplicating primary or losing ratings/events.
2. **Legacy 2-arg Android WebView bridge absent**: `launchOttDeepLink()` runs on desktop browser or older WebView without `HTAndroidBridge.launchOtt` — must safely fall back to `window.open(url, "_blank", "noopener,noreferrer")` and reject non-HTTPS URLs.
3. **Cross-language Muse starvation under strict filters**: `POST /api/v1/profiles/primary/recommendations/generate` with `lang: "te"`, `platform: "Netflix"`, `maxRuntime: 120` must still return eligible cross-language `muse_discoveries` (while honoring `year >= 2000`, `is_released`, and excluded IDs).
4. **Malformed or stale voice-relay payloads**: `parseVoiceCommandPayload()` receives legacy `{ type: "transcript", text }`, new `{ type: "voice_query", query, ts, source }`, empty text, `>120`-char text, or `ts` older than 15 minutes — valid shapes normalize cleanly; empty/stale payloads are dropped.
5. **Cold-start `train_models=False` with no cached weights**: `PersonalRecSysPipeline.recommend(..., train_models=False)` called with `>= 15` labeled events and zero prior `fit_profile()` must execute zero neural `.fit()` calls and still return finite, non-empty ranked items without crashing.

---

### Task 1: Shared RecSys Contract & Transparent `"anjani" -> "primary"` Migration

**Files:**
- Create: `shared/recsys_contract.json`
- Create: `recsys_contract.py`
- Create: `web/lib/recsysContract.ts`
- Modify: `web/lib/profileStore.ts:17,111-162`
- Modify: `web/lib/tasteEngine.ts:36-43`
- Test: `tests/test_recsys_contract.py`
- Test: `web/__tests__/libs.test.ts`

**Interfaces:**
- Consumes: Existing `web/lib/profileStore.ts` (`loadProfiles`, `saveProfiles`, `PRIMARY_PROFILE_ID`) and `web/lib/tasteEngine.ts` (`ratingRecencyWeight`).
- Produces:
  - `shared/recsys_contract.json` with exact keys: `primary_profile_id`, `recency_half_life_days_long`, `recency_floor_long`, `recency_half_life_days_short`, `recency_floor_short`, `daily_rotation_band_width`, `preview_debounce_ms`, `dwell_impression_ms`, `min_release_year`, `director_fatigue_cap_per_rail`, `max_event_meta_bytes`, `local_event_ring_capacity`, `local_event_ring_hard_cap`.
  - Python `recsys_contract.load_contract(path: Path | None = None) -> dict[str, Any]` and `CONTRACT: dict[str, Any]`.
  - TypeScript `web/lib/recsysContract.ts` exporting `RECSYS_CONTRACT` (typed `RecSysContract`).
  - Updated `PRIMARY_PROFILE_ID = "primary"` in `web/lib/profileStore.ts` with idempotent `"anjani" -> "primary"` migration (including duplicate-primary merge if both exist).
  - Updated `ratingRecencyWeight(tsMs: number | undefined, nowMs?: number, kind?: "long" | "short"): number` (default `"long"` -> `180`d half-life, `0.55` floor; `"short"` -> `45`d half-life, `0.20` floor).

- [ ] **Step 1: Write the failing contract tests (Python + Vitest)**

In `tests/test_recsys_contract.py`:
```python
from recsys_contract import CONTRACT, load_contract

def test_contract_matches_canonical_values():
    c = load_contract()
    assert c == CONTRACT
    assert c["primary_profile_id"] == "primary"
    assert c["recency_half_life_days_long"] == 180
    assert c["recency_floor_long"] == 0.55
    assert c["recency_half_life_days_short"] == 45
    assert c["recency_floor_short"] == 0.20
    assert c["daily_rotation_band_width"] == 0.16
    assert c["preview_debounce_ms"] == 400
    assert c["dwell_impression_ms"] == 1500
    assert c["min_release_year"] == 2000
    assert c["director_fatigue_cap_per_rail"] == 2
    assert c["max_event_meta_bytes"] == 4096
    assert c["local_event_ring_capacity"] == 2000
    assert c["local_event_ring_hard_cap"] == 5000
```

In `web/__tests__/libs.test.ts`, add tests asserting:
- `RECSYS_CONTRACT.primary_profile_id === "primary"` and `PRIMARY_PROFILE_ID === "primary"`.
- `ratingRecencyWeight(now - 180 * 86400_000, now, "long")` is approximately `0.55` (and `>= 0.55`), and `ratingRecencyWeight(now - 45 * 86400_000, now, "short")` is approximately `0.5`, floored at `0.20` at `365` days.
- `migrateAnjaniToPrimary(rawProfiles)` merges a legacy `id: "anjani"` profile into `id: "primary"` (preserving ratings/likes/events and `sessionStorage` key if unlocked as `"anjani"`), yielding exactly one primary profile even when both `"anjani"` and `"primary"` exist (Review Focus #1).

- [ ] **Step 2: Run tests to verify they fail**

Run: `pytest tests/test_recsys_contract.py -v; npm --prefix web test`
Expected: FAIL with missing `recsys_contract` module and `PRIMARY_PROFILE_ID` mismatch (`"anjani"` vs `"primary"`).

- [ ] **Step 3: Create `shared/recsys_contract.json`, `recsys_contract.py`, `web/lib/recsysContract.ts`, and update `web/lib/profileStore.ts` + `web/lib/tasteEngine.ts`**

Keep `shared/recsys_contract.json` flat with the exact 13 keys above. Enable JSON import in `web/tsconfig.json` only if not already enabled (`resolveJsonModule`). Export pure helper `migrateAnjaniToPrimary(profiles: Partial<Profile>[]): Profile[]` from `web/lib/profileStore.ts` and invoke it inside `loadProfiles()`, also rewriting `sessionStorage` `ht_unlocked_profile_id` from `"anjani"` to `"primary"`. Update `ratingRecencyWeight` to accept `kind: "long" | "short" = "long"`. Note `web/tsconfig.json` / `web/next.config.ts` imports must work cleanly under `next build` static export.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_recsys_contract.py -v; npm --prefix web run typecheck; npm --prefix web test`
Expected: PASS for all contract, decay-curve, and duplicate-primary migration assertions.

- [ ] **Step 5: Commit**

```bash
git add shared/recsys_contract.json recsys_contract.py web/lib/recsysContract.ts web/lib/profileStore.ts web/lib/tasteEngine.ts tests/test_recsys_contract.py web/__tests__/libs.test.ts
git commit -m "feat(contracts): add shared recsys_contract.json and migrate anjani to primary"
```

---

### Task 2: Android TV `launchOtt` 4-Arg Bridge Fix & `apiClient.ts` Security/Transport Cleanup

**Files:**
- Modify: `web/lib/tvBridge.ts:6-10,48-63`
- Modify: `web/lib/apiClient.ts:1-191`
- Modify: `web/.env.example:1-12`
- Test: `web/__tests__/libs.test.ts`

**Interfaces:**
- Consumes: `MainActivity.java:161` native signature `launchOtt(String platform, String pkg, String tvUrl, String webUrl)` and `RECSYS_CONTRACT`.
- Produces:
  - `HTAndroidBridge.launchOtt?: (platform: string, pkg: string, tvUrl: string, webUrl: string) => void`
  - `launchOttDeepLink(platform: string, pkg: string | undefined, tvUrl: string | undefined, webUrl: string): boolean` (strictly `https://` URLs; rejects `http://` and `javascript:`).
  - `web/lib/apiClient.ts`: removes `NEXT_PUBLIC_API_TOKEN` and `NEXT_PUBLIC_FIXED_PAIR_CODE` reads; sets `credentials: "include"` and `"X-Requested-With": "HomeTheatreAI"` on `/api/v1/*` requests (NO `X-HT-Transport` header); fixes `postEventsBatch(events: Array<Record<string, unknown>>)` to `POST /api/v1/events/batch` and adds `postImpressionsBatch(impressions: Array<Record<string, unknown>>)` targeting `POST /api/v1/impressions/batch` (matching existing `backend/routers/events.py:72,149`).

- [ ] **Step 1: Write the failing Vitest tests**

In `web/__tests__/libs.test.ts`:
- Mock `window.HTAndroidBridge.launchOtt = vi.fn()` and assert `launchOttDeepLink("Netflix", "com.netflix.ninja", "nflx://title/1", "https://www.netflix.com/title/1")` invokes `launchOtt` with **all 4 arguments** in exact order `("Netflix", "com.netflix.ninja", "nflx://title/1", "https://www.netflix.com/title/1")`.
- Assert `launchOttDeepLink("Bad", "com.netflix.ninja", "", "http://insecure.example")` returns `false` and never calls `launchOtt` or `window.open`.
- Assert desktop fallback without `HTAndroidBridge` calls `window.open("https://www.netflix.com/title/1", "_blank", "noopener,noreferrer")` (Review Focus #2).
- Mock `global.fetch` and assert `postEventsBatch([{ client_event_id: "e1" }])` calls `${apiBase}/api/v1/events/batch` (NOT `/profiles/{id}/events/batch`), sends `credentials: "include"`, header `"X-Requested-With": "HomeTheatreAI"`, and sends **no** `Authorization: Bearer` from `NEXT_PUBLIC_API_TOKEN` and **no** `X-HT-Transport` header. Same route/header assertion for `postImpressionsBatch` -> `/api/v1/impressions/batch`.
- Check `web/lib/apiClient.ts` callers in `web/components/MovieDetailModal.tsx` (update its `launchOttDeepLink` call site to 4 args).

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix web test`
Expected: FAIL — `launchOtt` called with 2 args, `postEventsBatch` calls wrong `/profiles/.../events/batch` path, `postImpressionsBatch` missing.

- [ ] **Step 3: Update `web/lib/tvBridge.ts`, `web/components/MovieDetailModal.tsx`, `web/lib/apiClient.ts`, and `web/.env.example`**

- In `tvBridge.ts`, change `launchOtt` to 4 args and reject non-`https://` `webUrl` (matching `MainActivity.java:156` + `AndroidManifest.xml:51` `usesCleartextTraffic="false"`).
- In `web/lib/apiClient.ts`, accept optional in-memory `accessToken?: string` parameter in `buildHeaders(accessToken?: string)` instead of reading `NEXT_PUBLIC_API_TOKEN`; remove `fixedCode` / `NEXT_PUBLIC_FIXED_PAIR_CODE` from `getVoiceConfig()` and `web/.env.example`; add `postImpressionsBatch`; fix `postEventsBatch` path to `/api/v1/events/batch`.
- Update `MovieDetailModal.tsx` `launchOttDeepLink` invocation to pass `(action.platform, action.package, action.tv_url || action.deep_link || "", action.launch_url)`.

- [ ] **Step 4: Run tests and typecheck to verify they pass**

Run: `npm --prefix web run typecheck; npm --prefix web test`
Expected: PASS with zero TS errors.

- [ ] **Step 5: Commit**

```bash
git add web/lib/tvBridge.ts web/lib/apiClient.ts web/components/MovieDetailModal.tsx web/.env.example web/__tests__/libs.test.ts
git commit -m "fix(web): align 4-arg launchOtt bridge and harden apiClient routes/headers"
```

---

### Task 3: Unify `VoiceCommandPayload` Across Remote, Hub & AgentPhone Webhook

**Files:**
- Modify: `web/lib/types.ts:166-171`
- Create: `web/lib/voicePayload.ts`
- Modify: `web/app/remote/page.tsx:31-58`
- Modify: `supabase/functions/agentphone-webhook/index.ts:1-141`
- Test: `web/__tests__/libs.test.ts`
- Test: `tests/test_agentphone_relay.py`

**Interfaces:**
- Consumes: `web/lib/types.ts`.
- Produces:
  - `export interface VoiceCommandPayload { type: "voice_query"; query: string; ts: number; source: "remote" | "agentphone"; }`
  - `buildVoiceCommandPayload(query: string, source: "remote" | "agentphone", nowMs?: number): VoiceCommandPayload | null` (trims, rejects empty, truncates to `120` chars).
  - `parseVoiceCommandPayload(raw: unknown, nowMs?: number, maxAgeMs?: number): VoiceCommandPayload | null` (default `maxAgeMs = 15 * 60 * 1000`; accepts canonical `VoiceCommandPayload` and gracefully normalizes legacy `{ type: "transcript", text, ts }`; drops empty/stale payloads).
  - `agentphone-webhook/index.ts` broadcasts event `"voice_query"` with `{ type: "voice_query", query, ts, source: "agentphone" }`.

- [ ] **Step 1: Write the failing tests**

In `web/__tests__/libs.test.ts`:
- Test `buildVoiceCommandPayload("  Athadu thriller  ", "remote", 1000)` returns `{ type: "voice_query", query: "Athadu thriller", ts: 1000, source: "remote" }`.
- Test `buildVoiceCommandPayload("", "remote")` returns `null` and `>120` chars truncates to `120`.
- Test `parseVoiceCommandPayload` normalizes legacy `{ type: "transcript", text: "RRR", ts: now }`, drops payloads with `ts = now - 16 * 60_000`, and drops `{ type: "voice_query", query: "   ", ts: now }` (Review Focus #4).

In `tests/test_agentphone_relay.py`:
- Add assertion that `supabase/functions/agentphone-webhook/index.ts` emits `event: "voice_query"` with `type: "voice_query"`, `query`, `ts`, and `source: "agentphone"`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix web test; pytest tests/test_agentphone_relay.py -v`
Expected: FAIL — `voicePayload.ts` missing and `agentphone-webhook` still emits legacy `{ type: "transcript", text }`.

- [ ] **Step 3: Implement `web/lib/voicePayload.ts`, update `web/app/remote/page.tsx` and `supabase/functions/agentphone-webhook/index.ts`**

Use `buildVoiceCommandPayload(clean, "remote")` inside `web/app/remote/page.tsx:sendQuery()`. Update `agentphone-webhook/index.ts` broadcast payload to match `VoiceCommandPayload` verbatim while keeping the existing `?secret=` gate and 120-char/freshness checks.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm --prefix web run typecheck; npm --prefix web test; pytest tests/test_agentphone_relay.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/lib/types.ts web/lib/voicePayload.ts web/app/remote/page.tsx supabase/functions/agentphone-webhook/index.ts web/__tests__/libs.test.ts tests/test_agentphone_relay.py
git commit -m "fix(voice): unify VoiceCommandPayload across remote and agentphone webhook"
```

---

### Task 4: Fix Dropped & SQL-Starved `muse_discoveries` in Recommendations Router

**Files:**
- Modify: `backend/schemas.py:316-343`
- Modify: `backend/routers/recommendations.py:122-156,268-396`
- Test: `tests/test_recsys_api.py`

**Interfaces:**
- Consumes: `PersonalRecSysPipeline.recommend(...) -> dict` (which already returns `"muse_discoveries"` at `recsys_models/ensemble.py:445`) and `recsys_contract.CONTRACT["min_release_year"]`.
- Produces:
  - `MuseDiscoveryItem(_ApiModel)` (`tmdb_id`, `title`, `lang_code`, `genres`, `year`, `score`, `novelty_score`, `bridge_score`, `anchor_tmdb_id`, `anchor_title`, `muse_reason`).
  - `RecommendationGenerateResponse.muse_discoveries: list[MuseDiscoveryItem] = Field(default_factory=list)`.
  - `ConciergeResponse.muse_discoveries: list[MuseDiscoveryItem] = Field(default_factory=list)`.
  - `_load_catalog()` fetches the full eligible catalog (`year >= 2000`, `LIMIT 10000`) **without** SQL `lang` filtering so `pipeline.recommend()` filters main rails per request while Muse preserves cross-language bridges.

- [ ] **Step 1: Write the failing test**

In `tests/test_recsys_api.py`, add `test_generate_returns_cross_language_muse_discoveries`:
- Seed `_FakeConn.catalog_rows` with Telugu anchors/candidates (`lang="te"`) plus eligible Hindi (`lang="hi"`) and English (`lang="en"`) movies (`year >= 2000`, `is_released=True`) and one pre-2000 Hindi title (`year=1994`).
- Call `POST /api/v1/profiles/primary/recommendations/generate` with `{"lang": "te", "platform": "Netflix", "maxRuntime": 120, "topK": 5}`.
- Assert `status_code == 200`, `"muse_discoveries"` key present and non-empty, contains at least one non-`"te"` item, contains zero `year < 2000` items, and SQL query for `catalog_movies` does NOT include `lang_code = %s` (Review Focus #3).

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/test_recsys_api.py::test_generate_returns_cross_language_muse_discoveries -v`
Expected: FAIL — `muse_discoveries` missing from response JSON and SQL includes `lang_code = %s`.

- [ ] **Step 3: Add `MuseDiscoveryItem`, expose `muse_discoveries` on both response models, and move `lang`/`platform`/`max_runtime` filtering into `pipeline.recommend()`**

Add `_normalize_muse_items(raw_items: Any) -> list[MuseDiscoveryItem]` in `backend/routers/recommendations.py`, remove SQL `lang`/`platform`/`max_runtime` clauses from `_load_catalog()` (keep static `LIMIT _CATALOG_SCAN_LIMIT` and optional `year >= 2000` floor), pass `filters` to `pipeline.recommend(...)`, and return `muse_discoveries` in both endpoints.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_recsys_api.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/schemas.py backend/routers/recommendations.py tests/test_recsys_api.py
git commit -m "fix(recsys-api): return cross-language muse_discoveries without sql starvation"
```

---

### Task 5: Stop Hot-Path Neural Refitting (`train_models=False` Default)

**Files:**
- Modify: `recsys_models/ensemble.py:258-308`
- Test: `tests/test_recsys_models.py`

**Interfaces:**
- Consumes: `PersonalRecSysPipeline.fit_profile(...)` and `self._compute_all_signals(..., train_models: bool)`.
- Produces: `PersonalRecSysPipeline.recommend(..., *, train_models: bool = False, seed: int = 42, today: date | str | None = None, _precomputed_vecs = None) -> dict[str, Any]`.

- [ ] **Step 1: Write the failing test**

In `tests/test_recsys_models.py`, add `test_recommend_does_not_refit_models_by_default`:
- Create a `PersonalRecSysPipeline()` with `>= 15` labeled events across a synthetic 30-movie catalog (`year >= 2000`).
- Monkeypatch `pipeline.ncf.fit`, `pipeline.lstm.fit`, `pipeline.sasrec.fit`, `pipeline.gan.fit`, `pipeline.gbdt.fit` to increment a counter.
- Call `res = pipeline.recommend("primary", events, catalog, top_k=5)` (default `train_models`).
- Assert counter == `0`, `len(res["items"]) == 5`, and all scores are finite floats in `[0.0, 1.0]` (Review Focus #5).
- Also assert `pipeline.recommend("primary", events, catalog, top_k=5, train_models=True)` increments counter `> 0`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/test_recsys_models.py::test_recommend_does_not_refit_models_by_default -v`
Expected: FAIL — `recommend()` currently forces `train_models=True` at line 305.

- [ ] **Step 3: Default `train_models: bool = False` in `PersonalRecSysPipeline.recommend()`**

Forward `train_models=train_models` into `self._compute_all_signals(...)`. Verify `LinUCBScorer.fit_and_score` remains lightweight closed-form ridge or falls back to Stage 0 scores cleanly when unfitted. Ensure callers in `tests/test_recsys_models.py` expecting trained models pass `train_models=True` or call `fit_profile()` first.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_recsys_models.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add recsys_models/ensemble.py tests/test_recsys_models.py
git commit -m "perf(recsys): default recommend() to train_models=False on hot path"
```

---

### Task 6: Decouple Synthetic Fallback Buzz from `match_pct` in `social_pulse.py`

**Files:**
- Modify: `social_pulse.py:835-911`
- Test: `tests/test_social_pulse_provenance.py` (new)

**Interfaces:**
- Consumes: `recommender.bayesian_quality`, `CURATED_SOCIAL_BUZZ`, `live_reddit_hits`.
- Produces: `compute_social_pulse(...)` returns `buzz_source: Literal["live", "curated", "unavailable"]`, `x_buzz: int | None`, `ig_buzz: int | None`, `reddit_wom: int | None`, `social_score: float | None`, and `match_pct: int | None` (computed **only** from `bayesian` when `buzz_source == "unavailable"`, never from synthesized `x_buzz`/`ig_buzz`/`reddit_wom`).

- [ ] **Step 1: Write the failing test**

In `tests/test_social_pulse_provenance.py`:
```python
from social_pulse import compute_social_pulse

def test_unavailable_buzz_never_synthesizes_match_pct():
    movie = {
        "id": 999999,
        "title": "Unknown Uncurated Test Film",
        "original_language": "te",
        "vote_average": 7.0,
        "vote_count": 80,
        "popularity": 120.0,
        "release_date": "2025-05-01",
        "genre_ids": [53],
    }
    res = compute_social_pulse(movie, live_reddit_hits={})
    assert res["buzz_source"] == "unavailable"
    assert res["x_buzz"] is None
    assert res["ig_buzz"] is None
    assert res["reddit_wom"] is None
    assert res["social_score"] is None
    # Changing raw popularity spike must not change match_pct when buzz is unavailable
    movie_spike = {**movie, "popularity": 900.0}
    res_spike = compute_social_pulse(movie_spike, live_reddit_hits={})
    assert res_spike["match_pct"] == res["match_pct"]
```
Also assert `live_reddit_hits={"unknown uncurated test film": 3}` yields `buzz_source == "live"`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/test_social_pulse_provenance.py -v`
Expected: FAIL — `buzz_source == "none"` and synthetic `x_buzz`/`ig_buzz`/`reddit_wom` integers returned.

- [ ] **Step 3: Update `compute_social_pulse()` in `social_pulse.py`**

Replace the synthetic `else:` formula (`L873-895`) with explicit `None` buzz values and `buzz_source = "unavailable"`, using `"live"` when `live_mentions > 0` and `"curated"` when present in `CURATED_SOCIAL_BUZZ`. Update `match_pct` to compute purely from Bayesian quality (mapped cleanly) when `composite_social is None`, and check existing callers (`generate_feed.py`, `tests/test_generate_feed.py`) tolerate `None` buzz values safely.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_social_pulse_provenance.py tests/test_generate_feed.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add social_pulse.py tests/test_social_pulse_provenance.py
git commit -m "fix(pulse): tag buzz provenance and stop synthetic buzz inflating match_pct"
```

---

## Final Verification Gate (Plan 01)

Run after Tasks 1–6:
```powershell
python -m py_compile recsys_contract.py recommender.py social_pulse.py recsys_models/*.py backend/*.py backend/routers/*.py
pytest tests/test_recsys_contract.py tests/test_recsys_api.py tests/test_recsys_models.py tests/test_social_pulse_provenance.py tests/test_agentphone_relay.py -q
npm --prefix web run typecheck; npm --prefix web test; npm --prefix web run build
```
