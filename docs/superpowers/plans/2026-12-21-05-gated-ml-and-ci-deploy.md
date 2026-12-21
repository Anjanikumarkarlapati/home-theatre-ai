# Plan 05: Gated ML State Cache, Async Side Effects, Backend CI/CD & Keystore Runbook

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire persistent `profile_model_state` caching off the hot request path, run non-blocking FastAPI `BackgroundTasks` side effects on fresh DB connections, gate calibrated multi-action ML promotion strictly behind `stage1_gate_ready`, add an HTTPS backend CI/CD deploy workflow, and write a safe rotation runbook for the git-tracked Android signing keystore.

**Architecture:** Hot `/recommendations/generate` requests load serialized state from Neon `profile_model_state` (`<= 50ms` deterministic scoring) and never retrain neural models inline. Training happens offline via `tools/train_profile_models.py`, evaluated strictly via expanding-window `recsys_eval.temporal_cv`. Calibrated binary heads (`P(finish)`, `P(save)`, `P(dismiss)`) wrap classifiers with `CalibratedClassifierCV` (never `LGBMRanker`) and promote only when `stage1_gate_ready` passes on real logged events.

**Tech Stack:** Python 3.12+, FastAPI (`BackgroundTasks`), `psycopg` 3 + Neon `profile_model_state`, `scikit-learn` (`CalibratedClassifierCV`, `HistGradientBoostingClassifier`), `recsys_eval.py`, GitHub Actions (`backend-ci-deploy.yml`), Markdown runbook.

**Spec:** `docs/superpowers/specs/2026-12-21-system-design-architecture.md`

## Global Constraints

- Depends on Plan 01 (`train_models=False` default), Plan 02 (`Principal` / `require_principal`, `psycopg_pool`, `requirements-backend.txt`), Plan 03 (real opt-in `user_events` + `impressions`), and Plan 04 (`rank_surface`).
- `stage1_gate_ready` precondition: `>= 500` real labeled impressions AND `>= 50` real negatives — **never** promote ML heads on synthetic/fixture data.
- **Never** wrap `LGBMRanker` / pairwise ranking loss in `CalibratedClassifierCV` (only discrete binary classifiers).
- FastAPI `BackgroundTasks` run **after** `yield` dependency teardown: always open a **fresh DB connection** from primitives (never pass the request's `conn`/`cur`!).
- Backend MUST run behind HTTPS TLS (required by `AndroidManifest.xml:51` `usesCleartextTraffic="false"` and `MainActivity.java:126` `MIXED_CONTENT_NEVER_ALLOW`).
- Do **not** rewrite git history or delete `android-tv-app/tv-release.keystore` automatically — produce a reversible runbook only.

## Review Focus

1. **FastAPI `BackgroundTasks` closed-connection crash**: Side-effect task invoked after request `yield` teardown must acquire its own fresh connection from `conninfo`/pool and execute cleanly with zero `psycopg.InterfaceError`.
2. **Corrupted or schema-mismatched `profile_model_state` JSON**: Loading state with wrong `model_version`, NaN floats, or wrong vector dimensions must fall back cleanly to Stage 0 hybrid scoring without returning `500`.
3. **Zero-variance or single-class action head**: When a user has `0` real `dismiss` events, `CalibratedClassifierCV` training for `P(dismiss)` must skip cleanly and return a neutral prior (`0.1`) rather than crashing `fit()`.
4. **Premature promotion blocked**: Calling `train_profile_models.py --promote` with `< 500` impressions or `< 50` negatives must exit non-zero and leave `profile_model_state` unpromoted.
5. **Unverified HTTP backend deploy URL**: `backend-ci-deploy.yml` health smoke step must reject plain `http://` URLs in non-local environments so Android TV WebView never deploys against a blocked cleartext endpoint.

---

### Task 1: `profile_model_state` Persistence & Safe Hot-Path Loading

**Files:**
- Create: `recsys_models/state_store.py`
- Modify: `recsys_models/ensemble.py:222-310`
- Modify: `backend/routers/recommendations.py:268-350`
- Test: `tests/test_model_state_store.py` (new)

**Interfaces:**
- Consumes: Neon `public.profile_model_state` (`profile_id`, `model_version`, `ridge_w`, `linucb_a`, `linucb_b`, `updated_at`), `PersonalRecSysPipeline.recommend(..., train_models=False)` (Plan 01 Task 5).
- Produces:
  - `load_model_state(cur, profile_id: str, expected_version: str = MODEL_VERSION) -> dict[str, Any] | None` (validates finite floats, expected version, and vector shape; returns `None` on mismatch/corruption — Review Focus #2).
  - `save_model_state(cur, profile_id: str, state: Mapping[str, Any], model_version: str = MODEL_VERSION) -> None` (parameterized upsert using `Jsonb`).
  - `PersonalRecSysPipeline.load_cached_state(state: Mapping[str, Any] | None) -> bool` hydrating `linucb` / `ridge` weights without running `.fit()`.

- [ ] **Step 1: Write the failing tests**

In `tests/test_model_state_store.py`:
- Save valid finite `ridge_w`, `linucb_a`, `linucb_b` via fake cursor -> `load_model_state` returns identical shapes and values.
- Feed state with `model_version: "old-v0"` -> returns `None`.
- Feed state containing `"NaN"` / non-numeric string -> returns `None` without raising (Review Focus #2).
- Assert `recommendations.py` calls `load_model_state` and passes it to `pipeline.load_cached_state(...)`, serving Stage 0 cleanly when `None`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/test_model_state_store.py -v`
Expected: FAIL — `recsys_models/state_store.py` missing.

- [ ] **Step 3: Implement `recsys_models/state_store.py`, add `load_cached_state` to `ensemble.py`, and wire into `recommendations.py`**

Never use `pickle` or `eval` (JSONB numeric arrays only, validated with `math.isfinite`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_model_state_store.py tests/test_recsys_api.py tests/test_recsys_models.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add recsys_models/state_store.py recsys_models/ensemble.py backend/routers/recommendations.py tests/test_model_state_store.py
git commit -m "feat(recsys): persist and safely load cached profile_model_state without hot-path refit"
```

---

### Task 2: Fresh-Connection FastAPI `BackgroundTasks` Side-Effect Logger

**Files:**
- Create: `backend/side_effects.py`
- Modify: `backend/routers/recommendations.py:268-350`
- Test: `tests/test_side_effects.py` (new)

**Interfaces:**
- Consumes: `backend.config.get_settings().database_url`, `psycopg.connect(..., prepare_threshold=None)`.
- Produces:
  - `persist_recommendations_async(database_url: str, profile_id: str, items: list[dict[str, Any]], model_version: str, replace_existing: bool) -> None` (takes **primitives only** — NEVER a `psycopg.Connection` or `Cursor`!).
  - Uses `with psycopg.connect(database_url, prepare_threshold=None, connect_timeout=10) as bg_conn:` inside `try/except psycopg.Error` logging error class without secrets/SQL.

- [ ] **Step 1: Write the failing test**

In `tests/test_side_effects.py`:
- Simulate FastAPI `yield` teardown by setting a sentinel `request_conn.closed = True` immediately after the endpoint returns, before `BackgroundTasks` executes.
- Execute `TestClient(app).post("/api/v1/profiles/primary/recommendations/generate", ...)` with a spy replacing `psycopg.connect` inside `backend/side_effects.py`.
- Assert the endpoint returns `200` with ranked `items`, the background task opens a **fresh connection** (never touches `request_conn` after `closed = True`), commits cleanly, and raises zero `InterfaceError` (Review Focus #1).

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/test_side_effects.py -v`
Expected: FAIL — `backend/side_effects.py` missing and `recommendations.py` still writes synchronously on the request connection.

- [ ] **Step 3: Implement `backend/side_effects.py` and enqueue via `background_tasks.add_task(...)` in `recommendations.py`**

Keep response payload `persisted_count` honest (either set `queued_count: int` or retain `persisted_count` documented as queued when async). Ensure zero raw SQL or DSNs are logged on failure.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_side_effects.py tests/test_recsys_api.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/side_effects.py backend/routers/recommendations.py tests/test_side_effects.py
git commit -m "feat(backend): move recommendation persistence to fresh-conn BackgroundTasks"
```

---

### Task 3: Offline Trainer CLI (`stage1_gate_ready`) & Calibrated Multi-Action Heads

**Files:**
- Create: `recsys_models/action_heads.py`
- Create: `tools/train_profile_models.py`
- Test: `tests/test_action_heads_and_gate.py` (new)

**Interfaces:**
- Consumes: `recsys_eval.temporal_cv`, `recsys_eval.stage1_gate_ready`, `recsys_models.state_store.save_model_state`, `shared/recsys_contract.json` (`value_model_weights`).
- Produces:
  - `MultiActionValueModel` (`fit(X, action_labels: dict[str, np.ndarray], seed=42) -> dict[str, Any]`, `predict_value(X, weights) -> np.ndarray`) using `CalibratedClassifierCV(HistGradientBoostingClassifier(...), method="sigmoid", cv=3)` per discrete binary action (`"finish"`, `"save"`, `"dismiss"`). Skips single-class actions cleanly with neutral prior (Review Focus #3).
  - CLI `tools/train_profile_models.py --profile-id <id> [--promote] [--min-rows 500] [--min-negatives 50]` returning exit code `2` (without writing `profile_model_state`) when `stage1_gate_ready()` returns `False` (Review Focus #4).

- [ ] **Step 1: Write the failing tests**

In `tests/test_action_heads_and_gate.py`:
- Fit `MultiActionValueModel` where `"dismiss"` labels are all `0` -> assert `"dismiss"` is marked `status == "constant_prior"` (no crash) and `predict_value` returns finite floats in `[0.0, 1.0]` (Review Focus #3).
- Fit with balanced synthetic binary arrays for `"finish"`, `"save"`, `"dismiss"` -> assert calibrated probabilities stay within `[0.0, 1.0]` and negative `dismiss` weight reduces value score.
- Invoke `train_profile_models.main(["--profile-id", "primary", "--promote", "--input-json", small_fixture])` with `20` impressions and `2` negatives -> assert return code `== 2` and `save_model_state` is NOT called (Review Focus #4).

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/test_action_heads_and_gate.py -v`
Expected: FAIL — `action_heads.py` and `tools/train_profile_models.py` missing.

- [ ] **Step 3: Implement `recsys_models/action_heads.py` and `tools/train_profile_models.py`**

Never import or wrap `LGBMRanker` in `CalibratedClassifierCV`. Validate `candidate_metrics` beats `baseline_metrics` on `ndcg_at_k` with `<= 0.02` `calibration_kl` and `ild` regression via `recsys_eval.stage1_gate_ready` before calling `save_model_state`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_action_heads_and_gate.py tests/test_recsys_eval.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add recsys_models/action_heads.py tools/train_profile_models.py tests/test_action_heads_and_gate.py
git commit -m "feat(ml): add gated calibrated multi-action heads and offline trainer CLI"
```

---

### Task 4: Backend CI/CD Deploy Workflow & Android Keystore Rotation Runbook

**Files:**
- Create: `.github/workflows/backend-ci-deploy.yml`
- Create: `docs/runbooks/keystore-and-secrets-rotation.md`
- Test: `tests/test_backend_workflow_and_runbook.py` (new)

**Interfaces:**
- Consumes: `requirements-backend.txt` (updated in Plan 02 with `PyJWT`, `pwdlib[argon2]`, `psycopg_pool`), existing `build-apk.yml` secret names (`SIGNING_KEYSTORE_B64`, `SIGNING_STORE_PASS`, `SIGNING_KEY_PASS`).
- Produces:
  - `.github/workflows/backend-ci-deploy.yml`: `permissions: contents: read`, installs `requirements-backend.txt`, runs `py_compile` + backend/auth/state tests, optional deploy job gated on `vars.BACKEND_DEPLOY_ENABLED == 'true'`, HTTPS-only smoke check rejecting `http://` URLs (Review Focus #5).
  - `docs/runbooks/keystore-and-secrets-rotation.md`: step-by-step non-destructive procedure for generating a fresh keystore, updating GitHub Secrets, untracking `android-tv-app/tv-release.keystore` (`git rm --cached`), warning about forced TV reinstall due to signature change, and optional history purge decision.

- [ ] **Step 1: Write the failing contract test**

In `tests/test_backend_workflow_and_runbook.py`:
- Parse `.github/workflows/backend-ci-deploy.yml` and assert:
  - `permissions: contents: read` at workflow level
  - installs `requirements-backend.txt`
  - smoke check rejects non-`https://` URLs (Review Focus #5)
  - zero plaintext secrets
- Assert `docs/runbooks/keystore-and-secrets-rotation.md` covers: `git rm --cached android-tv-app/tv-release.keystore`, `SIGNING_KEYSTORE_B64`, `SIGNING_STORE_PASS`, `SIGNING_KEY_PASS`, and forced TV APK uninstall/reinstall note.

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/test_backend_workflow_and_runbook.py -v`
Expected: FAIL — workflow and runbook files missing.

- [ ] **Step 3: Author `.github/workflows/backend-ci-deploy.yml` and `docs/runbooks/keystore-and-secrets-rotation.md`**

Do **not** modify `android-tv-app/tv-release.keystore` or rewrite git history.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_backend_workflow_and_runbook.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .github/workflows/backend-ci-deploy.yml docs/runbooks/keystore-and-secrets-rotation.md tests/test_backend_workflow_and_runbook.py
git commit -m "ci(backend): add HTTPS-gated backend workflow and keystore rotation runbook"
```

---

## Final Verification Gate (Plan 05)

Run after Tasks 1–4:
```powershell
python -m py_compile recsys_models/*.py backend/*.py backend/routers/*.py tools/train_profile_models.py
pytest tests/test_model_state_store.py tests/test_side_effects.py tests/test_action_heads_and_gate.py tests/test_backend_workflow_and_runbook.py tests/test_recsys_eval.py -q
```
