# Muse Personal Taste Agent & Profile Password Gate Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a **Who's watching?** entry profile selector with **per-profile salted password hashing** (`Anjani` initialized with password hash, any user-set password allowed) across both `index.html` and React `frontend/`, plus a **Muse-like Serendipity Personal Taste Agent** (`recsys_models/muse_agent.py`) that surfaces unexpected movies the user didn't know they'd love across Telugu (`te`), Hindi (`hi`), and English (`en`).

**Architecture:**
- **Backend & DB**: Add `password_hash TEXT` to `public.profiles` (`neon/schema.sql`), stdlib `pbkdf2_hmac` password helper (`backend/auth_passwords.py`), and `PUT /api/v1/profiles/{profile_id}/password` + `POST /api/v1/profiles/{profile_id}/verify-password` routes (`backend/routers/profiles.py`). Never expose `password_hash`.
- **Muse Serendipity Agent**: New `recsys_models/muse_agent.py` blending (a) exploitation of rated favorites, (b) cross-genre / cross-language latent bridge similarity, (c) novelty / low-exposure Bayesian quality bonus, and (d) explicit plain-language "Why you might love this" explanations. Wired into `PersonalRecSysPipeline.recommend()` as `muse_discoveries`.
- **Frontend Entry Gate (`generate_feed.py` -> `index.html` & `frontend/`)**: Netflix-style **"Who's watching?"** full-screen selector rendered first on every fresh session (`sessionStorage` unlocked state), password prompt for locked profiles, ability to set/change **any** password (min 1 char, hashed with salted PBKDF2-SHA256 / Web Crypto), **Switch Profile / Lock** control, and a **"Muse Discoveries · Unexpected picks"** section.

**Tech Stack:** Python 3.12+ (`hashlib`, `hmac`, `secrets`, `numpy`), FastAPI, Neon Lakebase Postgres 17, vanilla HTML/CSS/JS (`generate_feed.py` -> `index.html`), React 19 + Vite (`frontend/`), Playwright.

## Global Constraints
- **Zero plaintext passwords** in tracked source code, JS, SQL, logs, or API responses. Always store salted PBKDF2-SHA256 (`100_000` iterations, random 16-byte salt) and verify with constant-time comparison.
- Users may set **any** password (length `1..128`, no artificial complexity restriction).
- **Primary profile (`Anjani`, `id='primary'`)** stays first and protected from deletion (`prevent_primary_delete()` + `409 Conflict`).
- **Existing tests stay green**: Test suites that open `index.html` directly without interacting with the profile gate MUST stay compatible or be cleanly updated (use an explicit, safe UX contract: e.g., automated Playwright checks can pass `sessionStorage` or test the gate explicitly without weakening the real user default!).
- **Zero `backdrop-filter: blur`**, strict `Matinee Charcoal & Vermilion` tokens, `#f2d08a` focus ring, `>=44px` touch targets, `year >= 2000`, `is_released`, zero hallucinated IDs, zero disliked-item leakage.

## Review Focus
1. **Plaintext secret leak**: Confirm the initial password string does not appear anywhere in tracked files, JS bundles, API payloads, or error messages.
2. **Wrong password & empty password**: Verify wrong passwords return `401` / clear inline error without unlocking the profile; setting an arbitrary password (e.g., symbols, unicode, short strings) succeeds cleanly.
3. **Echo-chamber collapse**: Confirm `muse_discoveries` excludes already-rated, disliked, and watched titles, surfaces at least one cross-genre or cross-language bridge title when catalog permits, and produces plain-language explanations.
4. **Fresh session gating**: Opening `index.html` or `frontend/` in a fresh browser context displays the **Who's watching?** gate first; selecting **Anjani** prompts for password; locking/switching clears `sessionStorage` and re-shows the gate.
5. **10-foot TV & Mobile usability**: Profile cards and password prompt are D-pad focusable (`#f2d08a` ring), `>=44px` touch targets, zero horizontal overflow at `1280x720`, `1440x900`, and `390x844`.

---

### Task 1: Backend Salted Password Auth (`backend/auth_passwords.py`, `neon/schema.sql`, `backend/routers/profiles.py`)
- **Files**: Create `backend/auth_passwords.py`, modify `neon/schema.sql`, `backend/schemas.py`, `backend/routers/profiles.py`, test in `tests/test_profile_passwords.py`.
- **Verify**: `pytest tests/test_profile_passwords.py tests/test_fastapi_backend.py -q` -> exit 0.

### Task 2: Muse Serendipity Personal Taste Agent (`recsys_models/muse_agent.py`, `recsys_models/ensemble.py`)
- **Files**: Create `recsys_models/muse_agent.py`, modify `recsys_models/__init__.py`, `recsys_models/ensemble.py`, test in `tests/test_muse_agent.py`.
- **Verify**: `pytest tests/test_muse_agent.py tests/test_recsys_models.py -q` -> exit 0; real `.catalog_cache.json` check produces `muse_discoveries` across `te`/`hi`/`en` with `0` hallucinations and `0` disliked leaks.

### Task 3: React Companion Frontend (`frontend/`) — Who's Watching Gate, Password Lock & Muse Discoveries
- **Files**: Modify `frontend/src/App.jsx`, `frontend/src/api.js`, `frontend/src/styles.css`.
- **Verify**: `npm run build` exit 0 + Playwright check confirming fresh load shows **Who's watching?**, wrong password rejects, unlocking `Anjani` enters catalog with **Muse Discoveries** section, **Lock / Switch** returns to gate, `0` `pageerror`s, `0` overflow at `1280x800` & `390x844`.

### Task 4: Main Hub (`generate_feed.py` -> `index.html`) — Who's Watching Gate, Profile Password Lock & Muse Discoveries
- **Files**: Modify `generate_feed.py`, rebuild `index.html` (`HT_RENDER_ONLY=1 python generate_feed.py`), test in `tests/test_profile_gate_ui.py`.
- **Verify**: `pytest tests/test_profile_gate_ui.py tests/test_virtual_tv_e2e.py tests/test_multi_ratio_layout.py -q` (and update test helper fixture if gate blocks headless boot).

### Task 5: Whole-Branch Security Audit, Verification & Report
- Run secret scan confirming zero plaintext passwords in tracked files.
- Review all diffs and report skipped checks / live Neon caveats honestly.
