# Plan 04: Surface-Separated Rankers, Canonical Dedup & Trending Velocity

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single global scorer with Meta/Instagram-inspired surface-separated rankers (`rankSurface` / `rank_surface`), collapse duplicate dubbed/original catalog entries under a canonical entity ID, compute real 24h vs 7d delta trending velocity (`▲▼`) with zero fake spikes, and retire the undeployed `frontend/` Vite client cleanly via Strangler Fig.

**Architecture:** One shared 6-stage funnel (`Source -> Hydrate -> Cheap Filter -> Surface Filter -> Score -> Select/Rerank`) parameterized by per-surface objective configs from `shared/recsys_contract.json`. Canonical dedup collapses language-variant tiles preferring the viewer's preferred/original audio track. Real trending velocity compares timestamped mention snapshots persisted outside volatile memory and returns `null` when history is absent.

**Tech Stack:** TypeScript + Vitest (`web/`), Python 3.12+ (`recommender.py`, `social_pulse.py`, `tools/export_web_catalog.py`, `pytest`), existing CI year-floor & `evaluate_catalog_model` gates.

**Spec:** `docs/superpowers/specs/2026-12-21-system-design-architecture.md`

## Global Constraints

- Depends on Plan 01 (`shared/recsys_contract.json`, `RECSYS_CONTRACT`, `buzz_source` provenance in `social_pulse.py`) and Plan 03 (`director_fatigue_cap_per_rail=2` in `calibratedMmr`).
- Canonical `SurfaceId`: `"home" | "muse" | "continue_watching" | "weeknight_sub2h" | "trending_velocity" | "because_you_watched"`.
- Canonical functions: `rankSurface` (TS) / `rank_surface` (Py); `canonicalEntityId` (TS) / `canonical_entity_id` (Py).
- `min_release_year`: `2000` across all languages.
- Zero fake trending spikes: when no baseline snapshot exists, velocity returns `None` / `null` (no synthetic badge).
- CI model-quality gate must keep `pre_2000_count == 0`, `genre_coverage >= 0.50`, `diversity_score >= 0.30`.
- `web/` (Next.js 15) is the canonical deployed web app; `frontend/` (Vite) is archived/deprecated (not deleted blindly until user confirms final cutover).

## Review Focus

1. **Same film listed as Telugu original + Hindi dubbed**: `canonicalEntityId` collapses both tiles into exactly one card preferring original/viewer-preferred language and exposing audio-language badges (`["te", "hi"]`).
2. **Remakes with identical title but different years**: Films sharing a title (`"Don"` 2006 vs `"Don"` 2022) must NOT collapse under the same `canonicalEntityId` (year window guard `abs(y1 - y2) <= 1`).
3. **`weeknight_sub2h` with missing runtime**: Items lacking `runtime` must not crash or sneak past `maxRuntime = 120` silently — exclude `runtime == null` when strict `weeknight_sub2h` cap is requested.
4. **Zero-baseline trending velocity**: A brand-new title with `curr_24h = 5` and `avg_daily_7d = 0` or missing snapshot history must not divide by zero or fabricate an infinite `%` spike; returns `velocity_score=None, badge=None` if baseline missing, or bounded `"new_spike"` when snapshot history exists.
5. **Anchor-free `"because_you_watched"` surface**: When a user has zero positive anchor movies, `rankSurface("because_you_watched", ...)` returns `[]` cleanly instead of hallucinating `"Because you watched undefined"`.

---

### Task 1: Canonical Entity Deduplication Across Dubbed & Original Entries

**Files:**
- Modify: `recommender.py` (add `canonical_entity_id` + `dedupe_canonical_entities`)
- Create: `web/lib/canonicalEntity.ts`
- Modify: `tools/export_web_catalog.py:72-90` (attach `entity_id` + `audio_langs`)
- Test: `tests/test_canonical_dedup.py` (new)
- Test: `web/__tests__/surfaceRecsys.test.ts` (new)

**Interfaces:**
- Consumes: `movie` dict / `Movie` type (`id`, `title`, `original_title`, `year`, `lang_code`, `is_dub`).
- Produces:
  - Python `canonical_entity_id(movie: Mapping[str, Any]) -> str` (uses normalized `original_title` or article-stripped `title` + `year`, stripping `(Hindi Dub)` / `(Telugu)` suffixes) and `dedupe_canonical_entities(movies: Sequence[dict[str, Any]], preferred_lang: str = "te") -> list[dict[str, Any]]`.
  - TS `canonicalEntityId(movie: Pick<Movie, "title" | "original_title" | "year" | "is_dub">): string` and `dedupeCanonicalEntities(movies: Movie[], preferredLang?: string): Array<Movie & { audio_langs: string[] }>`.

- [ ] **Step 1: Write the failing tests (Python + Vitest)**

In `tests/test_canonical_dedup.py`:
- Pass Telugu original `{ id: 1, title: "Pushpa 2", year: 2024, lang_code: "te", is_dub: False }` and Hindi dubbed `{ id: 2, title: "Pushpa 2 (Hindi Dubbed)", year: 2024, lang_code: "hi", is_dub: True }` -> assert same `canonical_entity_id` and `dedupe_canonical_entities(..., preferred_lang="te")` returns length `1`, choosing `id=1` with `audio_langs == ["te", "hi"]`.
- Pass two different films `"Don"` (2006) and `"Don"` (2022) -> assert distinct `canonical_entity_id`s and `dedupe_canonical_entities` returns length `2` (Review Focus #2).

Mirror both assertions in `web/__tests__/surfaceRecsys.test.ts`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pytest tests/test_canonical_dedup.py -v; npm --prefix web test -- surfaceRecsys`
Expected: FAIL — `canonical_entity_id` / `canonicalEntity.ts` missing.

- [ ] **Step 3: Implement `canonical_entity_id` / `dedupe_canonical_entities` in `recommender.py`, `web/lib/canonicalEntity.ts`, and attach metadata in `tools/export_web_catalog.py`**

Strip trailing parenthetical/bracketed dub markers (`dub`, `dubbed`, `hindi`, `telugu`, `tamil`, `malayalam`, `kannada`, `4k`), lowercase alphanumeric key + exact 4-digit year. Prefer non-dub original or `preferred_lang` match, breaking ties by `bayesian_quality`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_canonical_dedup.py -v; npm --prefix web run typecheck; npm --prefix web test -- surfaceRecsys`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add recommender.py web/lib/canonicalEntity.ts tools/export_web_catalog.py tests/test_canonical_dedup.py web/__tests__/surfaceRecsys.test.ts
git commit -m "feat(dedup): add canonicalEntityId deduplication across dubbed and original variants"
```

---

### Task 2: Real 24h vs 7d Trending Velocity Snapshots (`▲▼`)

**Files:**
- Modify: `social_pulse.py` (add `compute_velocity`, snapshot loader/saver `data/mention_snapshots.json`)
- Modify: `tools/export_web_catalog.py:72-90` (export `velocity_score`, `rank_delta`, `trend_badge` into `social`)
- Modify: `web/components/MovieCard.tsx:44-53` (render compact `▲` / `▼` badge only when `trend_badge` is non-null)
- Test: `tests/test_trending_velocity.py` (new)

**Interfaces:**
- Consumes: `live_reddit_hits` / `real_buzz_mentions` from `social_pulse.py` (Plan 01 Task 6 `buzz_source` provenance).
- Produces:
  - `compute_velocity(curr_24h: int, history_7d: Sequence[int]) -> dict[str, Any]` returning `{"velocity_score": float | None, "rank_delta": int | None, "badge": Literal["rising", "steady", "falling"] | None}` (returns all `None` when `history_7d` is empty; handles `avg_daily_7d == 0` with no `ZeroDivisionError` — Review Focus #4).
  - `update_mention_snapshot(snapshot_path: Path, today_key: str, counts: Mapping[str, int], keep_days: int = 8) -> dict[str, dict[str, int]]`.

- [ ] **Step 1: Write the failing test**

In `tests/test_trending_velocity.py`:
- `compute_velocity(12, [2, 2, 2, 2, 2, 2, 2])` -> `velocity_score == 6.0` (or exact `curr / avg`), `badge == "rising"`.
- `compute_velocity(2, [2, 2, 2, 2, 2, 2, 2])` -> `badge == "steady"`.
- `compute_velocity(5, [])` -> `{"velocity_score": None, "rank_delta": None, "badge": None}` (no fake spike without history — Review Focus #4).
- `compute_velocity(5, [0, 0, 0, 0, 0, 0, 0])` -> finite `velocity_score` (no `ZeroDivisionError` / `inf`).
- `update_mention_snapshot` retains at most `8` daily keys sorted chronologically.

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/test_trending_velocity.py -v`
Expected: FAIL — `compute_velocity` missing.

- [ ] **Step 3: Implement `compute_velocity` + `update_mention_snapshot` in `social_pulse.py`, wire into `tools/export_web_catalog.py`, and render optional badge in `MovieCard.tsx`**

Use `avg_daily = sum(history_7d) / len(history_7d)`. If `avg_daily == 0` and `curr_24h >= 3`, cap `velocity_score` at `float(curr_24h)` and tag `"rising"`; else `None`. Hide the badge completely in `MovieCard.tsx` when absent/null.

- [ ] **Step 4: Run tests and web typecheck**

Run: `pytest tests/test_trending_velocity.py tests/test_social_pulse_provenance.py -v; npm --prefix web run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add social_pulse.py tools/export_web_catalog.py web/components/MovieCard.tsx tests/test_trending_velocity.py
git commit -m "feat(pulse): add 24h vs 7d mention delta trending velocity with zero fake spikes"
```

---

### Task 3: Per-Surface 6-Stage Rankers (`rankSurface` / `rank_surface`)

**Files:**
- Modify: `shared/recsys_contract.json` (add `surface_configs` for all 6 `SurfaceId`s)
- Modify: `web/lib/recsysContract.ts`
- Modify: `web/lib/tasteEngine.ts` (add `rankSurface`, `SurfaceId`, `RankedCard`)
- Modify: `recommender.py` (add `rank_surface` matching the exact 6-stage funnel)
- Modify: `web/app/page.tsx` (render `Weeknight Under 2h`, `Trending Now`, and `Because You Watched` rails via `rankSurface`)
- Test: `tests/test_surface_rankers.py` (new)
- Test: `web/__tests__/surfaceRecsys.test.ts`

**Interfaces:**
- Consumes: `RECSYS_CONTRACT`, `dedupeCanonicalEntities` / `dedupe_canonical_entities`, `calibratedMmr`, `compute_velocity` outputs.
- Produces:
  - `export type SurfaceId = "home" | "muse" | "continue_watching" | "weeknight_sub2h" | "trending_velocity" | "because_you_watched";`
  - `export interface RankedCard { movie: Movie; surface: SurfaceId; score: number; reason: string; anchorId: number | null; audioLangs: string[]; }`
  - TS `rankSurface(surface: SurfaceId, catalog: Movie[], model: TasteModel, opts?: { dailyKey?: string; preferredLang?: string; limit?: number; inProgress?: InProgressEntry[] }): RankedCard[]`
  - Python `rank_surface(surface: str, catalog: list[dict[str, Any]], user_state: Mapping[str, Any], *, limit: int = 20, preferred_lang: str = "te") -> list[dict[str, Any]]`

- [ ] **Step 1: Write the failing tests (Vitest + Python)**

In `web/__tests__/surfaceRecsys.test.ts`:
- `weeknight_sub2h`: given movies with `runtime: 105`, `runtime: 165`, and `runtime: null`, returns **only** the `105`-min movie (Review Focus #3).
- `because_you_watched`: with empty `model.anchorMovie === null`, returns `[]` (never `"Because you watched undefined"` — Review Focus #5).
- `trending_velocity`: ranks `"rising"` higher-velocity title above higher-`bayesian_quality` `"steady"` title.
- `home` vs `muse`: assert distinct top-1/ordering when user has strong Telugu Thriller history and a high-craft Hindi Mystery bridge exists.
- `reason` length is concise (`<= 88` chars) and grounded in an actual anchor title / runtime / velocity cue.

Mirror `weeknight_sub2h`, `because_you_watched`, and `trending_velocity` assertions in `tests/test_surface_rankers.py`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pytest tests/test_surface_rankers.py -v; npm --prefix web test -- surfaceRecsys`
Expected: FAIL — `rank_surface` / `rankSurface` not defined.

- [ ] **Step 3: Add `surface_configs` to `shared/recsys_contract.json` and implement `rankSurface` (TS) + `rank_surface` (Py) + wire rails in `web/app/page.tsx`**

Execute the strict 6-stage pipeline once inside `rankSurface`/`rank_surface`: (1) Source -> (2) Hydrate -> (3) Universal cheap filters (`dedupe`, `year >= 2000`, `is_released`, excluded) -> (4) Surface filters (`max_runtime <= 120` strict on `weeknight_sub2h`, `badge == "rising"` preference on `trending_velocity`) -> (5) Surface-weighted deterministic score -> (6) `calibratedMmr` selector (`maxPerDirector = 2`) + grounded `reason`.

- [ ] **Step 4: Run tests, model-quality CI gate, and web build**

Run: `pytest tests/test_surface_rankers.py -v; python -c "import recommender; r = recommender.evaluate_catalog_model(); assert r['pre_2000_count']==0 and r['genre_coverage']>=0.50 and r['diversity_score']>=0.30, r"; npm --prefix web run typecheck; npm --prefix web test; npm --prefix web run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add shared/recsys_contract.json web/lib/recsysContract.ts web/lib/tasteEngine.ts recommender.py web/app/page.tsx tests/test_surface_rankers.py web/__tests__/surfaceRecsys.test.ts
git commit -m "feat(recsys): implement 6-stage surface-separated rankSurface / rank_surface"
```

---

### Task 4: Strangler-Fig Deprecation Notice for Undeployed `frontend/` Vite Client

**Files:**
- Create: `frontend/DEPRECATED.md`
- Modify: `README.md` (clarify `web/` is the sole deployed GitHub Pages app, `index.html` is legacy TV hub, `frontend/` is deprecated/pending removal)
- Test: `tests/test_docs_canonical_frontend.py` (new, static contract check)

**Interfaces:**
- Consumes: Confirmed CI reality (`deploy-pages.yml` builds `web/out`, nothing deploys `frontend/`).
- Produces: Explicit deprecation banner documenting feature migration status (`frontend/` API calls migrated into `web/` in Plans 01–03) and removal checklist.

- [ ] **Step 1: Write the failing doc contract test**

In `tests/test_docs_canonical_frontend.py`:
- Assert `frontend/DEPRECATED.md` exists and mentions `web/` as canonical replacement and `deploy-pages.yml`.
- Assert `README.md` contains no stale instructions telling users to deploy `frontend/`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/test_docs_canonical_frontend.py -v`
Expected: FAIL — `frontend/DEPRECATED.md` does not exist.

- [ ] **Step 3: Write `frontend/DEPRECATED.md` and update `README.md` architecture section**

Do **not** delete `frontend/` source files in this task (Strangler Fig — keep reversible until user approves final removal).

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest tests/test_docs_canonical_frontend.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/DEPRECATED.md README.md tests/test_docs_canonical_frontend.py
git commit -m "docs(architecture): deprecate undeployed frontend/ Vite client in favor of web/"
```
