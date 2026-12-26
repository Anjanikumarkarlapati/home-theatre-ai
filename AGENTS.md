# Home Theatre AI — Project Rules

## TV Projection URL (Permanent Default)
- Canonical TV projection URL: `https://anjanikumarkarlapati.github.io/home-theatre-ai/` (deployed from `web/` via `.github/workflows/deploy-pages.yml`).
- Whenever the user says "TV", "see changes done in TV", "do this in TV", or "don't in TV", target this GitHub Pages projection and scope D-pad/overscan/focus/QR-login changes strictly to TV mode (`.ht-tv-mode` / `?tv=1` / TV UA) without altering desktop/mobile UX.
- TV Google Sign-In uses the QR code phone-to-TV device authorization flow bridged to Vercel (`https://home-theatre-ai.vercel.app`) so Google account ratings, watchlist, watched, likes/dislikes, Continue Watching, and shared movies sync automatically via Neon.

## Git & Safety Boundaries
- Never stage or commit `working.md`, `.env`, or cache files (`.catalog_cache.json`, `.gemini_cache.json`, `.embedding_cache.json`).
- `android-tv-app/tv-release.keystore` is tracked on a public repo (`docs/REA_APP_ANALYSIS.md`); never print, copy, or re-expose keystore material.
- Never start hosted/paid scans (e.g., CodeRabbit Deep Scan), mutate live Neon/Supabase databases, or push to Git without explicit user approval.
- Send Gemini API keys only in the `x-goog-api-key` HTTP header, never in URL query strings.

## RecSys & Backend Invariants (`recsys_models/`, `backend/`)
- Normalize all event timestamps through `parse_ts()` from `recsys_models._features` (accepts both epoch ints and ISO-8601 strings across `recsys_eval` and Neon `user_events`).
- Match short language, OTT, or movie tokens (`te`, `aha`, `RRR`, `MAD`, `KA`) with compiled word-boundary regexes `(?<!\w)...(?!\w)`, never plain substring `in` checks.
- Enforce `year >= 2000`, `is_released`, zero hallucinated IDs, and zero disliked-item leakage on every ranker and RAG self-critique path.
- Keep `backend/routers/recommendations.py` SQL parameterized (`%s`) with `SAVEPOINT`-guarded `halfvec(768)` exact-scan fallback; note `PersonalRecSysPipeline.recommend()` currently refits statelessly unless cached.

## Test & Verification Conventions
- Never write tautological assertions (e.g., `or final_count >= 0`).
- Scope HTML regex checks to real elements (e.g., `<button[^>]*data-filter-plat="([^"]+)"`) so `<style>` selectors do not cause false failures.
- When a UI test fails on `generate_feed.py` / `index.html`, verify whether the test is stale against an intentional UX contract (e.g., `applyFilters()` auto-resetting `activePlatform = "ALL"` when a pill hides, `cand.is_dub && !seedIsDub`).

## Local Tooling Quirks (Windows PowerShell 5.1)
- **NotebookLM Default Workspace**: By default, route all NotebookLM (`gemini-notebook` MCP) reads and source uploads in this project to the **`Research`** notebook (`notebooks/c378d730-701a-4956-9f96-d109304d1b64`). Note `ask_notebook` is currently gated behind Google early access.
- Wrap `Select-String` patterns in single quotes instead of escaped `\"` double quotes.
- `rea-agents@7.2.0` fails under Node `v24.13.1` (requires `^22.23.4 || ^24.22.1 || >=26.12.1`); fall back to read-only Python `zipfile`/AXML/X.509/HTML/JS analysis for APK audits.
- `agent-reach 1.6.1`: `youtube` needs `ffmpeg` (`subtitle` works without it); `reddit` needs `agent-reach add reddit` + login (`--backend public-web` returns `UPSTREAM_BROKEN`); `bilibili` needs `bili-cli`.
- ML environment is CPU-only (`torch 2.13.0+cpu`, `sklearn 1.9.0`, `numpy 2.5.2`); `xgboost`, `lightgbm`, and `faiss` are not installed (`HistGradientBoostingRegressor` fallback active).
