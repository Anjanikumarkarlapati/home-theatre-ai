# Home Theatre AI — Full Next.js + React + Tailwind Migration Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Migrate all inline HTML, CSS, and JavaScript from `generate_feed.py` / `index.html` and `remote.html` into a **Next.js App Router + React 19 + TypeScript + Tailwind CSS** static-export application (`web/`), decouple Python into a JSON catalog pipeline, and update GitHub Actions CI/CD to build, test, and deploy it to GitHub Pages without breaking the Android TV WebView APK or FastAPI backend.

**Architecture:**
- **Frontend (`web/`)**: Next.js 15 App Router, React 19, TypeScript, Tailwind CSS v4, configured with `output: "export"`, `images: { unoptimized: true }`, and `basePath: "/home-theatre-ai"` (prod builds only) so it deploys seamlessly to GitHub Pages and loads inside `HomeTheatreAI.apk`.
- **Data Pipeline (`pipeline/`)**: Extract catalog fetch/classify/enrich/rank logic from `generate_feed.py` into a pure JSON exporter (`public/data/catalog.json` + split `catalog-{te,hi,en}.json` and `meta.json`) — eliminating the duplicate `3.24 MB JSON + 3.21 MB pre-rendered DOM` cold-start payload.
- **Backend & RecSys (Unchanged Core)**: FastAPI (`backend/`, 28 OpenAPI ops incl. profile passwords, `/recommendations/generate`, `/concierge`), Neon Lakebase Postgres 17 (`neon/schema.sql`), and `recsys_models/` (incl. `muse_agent.py`).
- **Companion Reuse**: Promote working code from `frontend/src/` (`passwordHash.js`, `api.js`, `ProfileGate`, `Muse Discoveries`) into typed `web/lib/` and `web/components/`.

**Tech Stack:** Next.js 15 (`output: "export"`), React 19, TypeScript, Tailwind CSS v4, Python 3.12 (`generate_feed.py` / `backend/` / `recsys_models/`), Playwright, GitHub Actions (`actions/deploy-pages@v4`).

**Specs:** `docs/DESIGN_THESIS.md`, `docs/BUTTON_PLACEMENT_MANUAL.md`, `docs/RECSYS_ARCHITECTURE.md`, `docs/superpowers/plans/2026-12-21-muse-agent-and-profile-lock.md`.

## Global Constraints
- **Matinee Charcoal & Vermilion tokens** mapped cleanly into Tailwind `@theme` (`#0e0d0b`–`#25221d`, `#f0ebe1`, `#b5ada0`, `#8f877b`, `#e66c49`, `#c9a461`, `#63b58b`, `#f2d08a`).
- **10-foot GPU 60 fps discipline**: Zero `backdrop-filter: blur` on headers, rails, bottom nav, drawers, modals, or the **Who's watching?** gate.
- **Cross-device multi-ratio safe areas**: Keep `--tv-safe-x`, `--tv-safe-y`, `--stage-max-width: 1960px`, `>=44px` touch targets, `>=24px` pointer targets, and single-row 5-star mobile controls. NEVER use `padding: 5%` on TV.
- **Security invariants**: Zero plaintext default passwords in tracked files, JS bundles, or SQL; salted PBKDF2-SHA256 (`100_000` iterations); Web Crypto CSPRNG for 4-digit TV pairing code; `credentials: "omit"` CORS allowlist; safe JSX escaping (zero `dangerouslySetInnerHTML`).
- **Zero-downtime cutover**: Keep legacy `generate_feed.py` → `index.html` untouched until `web/out/` passes **every** Playwright parity test and live Pages smoke test.
- **Git hygiene**: Never commit `working.md`, `.env`, `node_modules/`, `.next/`, `out/`, or `scratch/`.

## Review Focus
1. **GitHub Pages `basePath` asset breakage**: Under `/home-theatre-ai/`, relative `/data/catalog.json` or `/logo.svg` fetches return `404` unless prefixed with `process.env.NEXT_PUBLIC_BASE_PATH`. Pin a smoke test that serves `web/out/` under `/home-theatre-ai/`.
2. **Android TV WebView `HomeTheatreTV` compatibility**: Verify `window.HTAndroidBridge` hooks (`launchOtt`, `startVoiceSearch`, `hasVoiceSearch`, `htOnVoiceResult`, `htRestoreFocus`) and keycodes (`13/23/66/160`, `1–9`, `Back`) survive Next.js hydration with zero `pageerror`s.
3. **Who's watching? gate & password lock regression**: Fresh sessions must always land on **Who's watching?** (`Anjani` locked with salted PBKDF2 hash); wrong passwords reject inline; `Lock / Switch` clears `sessionStorage`; no plaintext default password in `web/out/`.
4. **Live rating → Taste Home + Muse Discoveries parity**: Rating 5★ opens `Movies for your taste` + `Muse Discoveries` (unexpected cross-genre/cross-language picks); re-rating 1★ immediately changes picks with zero disliked leakage.
5. **Cold-start bundle bloat**: Assert initial HTML + JS + above-the-fold Telugu data stays well under legacy `7.08 MB index.html` (target `<1.5 MB` uncompressed initial payload).

---

### Task 1: Decouple Python Pipeline to Emit Static JSON (`web/public/data/`)

**Files:**
- Create: `tools/export_web_catalog.py`
- Modify: `generate_feed.py` (keep HTML builder behind legacy flag until cutover; add shared JSON export helper)
- Output: `web/public/data/meta.json`, `web/public/data/catalog.json`, `web/public/data/catalog-te.json`, `web/public/data/catalog-hi.json`, `web/public/data/catalog-en.json`
- Test: `tests/test_web_catalog_export.py`

**Interfaces:**
- Produces deterministic JSON files with `year >= 2000`, `is_released == true`, `bayesian_quality`, `moods`, `genres`, `platforms`, `actions`, `social`, `classifier`, `new_arrivals`, `classics_2000s`, `monthly`, and `build_day`.

- [ ] **Step 1: Write failing test `tests/test_web_catalog_export.py`** asserting all 5 JSON files exist, zero pre-2000 titles across all languages, zero duplicate TMDB IDs, and `catalog-te.json` + `catalog-hi.json` + `catalog-en.json` cover all 3 languages.
- [ ] **Step 2: Implement `tools/export_web_catalog.py`** reusing `_normalize_legacy_feeds`, `_is_publishable_movie`, and `flatten_catalog_cache` from existing modules.
- [ ] **Step 3: Run `python tools/export_web_catalog.py && pytest tests/test_web_catalog_export.py -q`** → PASS.
- [ ] **Step 4: Commit** (`feat(pipeline): export split static JSON catalog for Next.js`).

---

### Task 2: Scaffold Next.js 15 + React 19 + TypeScript + Tailwind CSS v4 (`web/`)

**Files:**
- Create: `web/package.json`, `web/next.config.ts`, `web/tsconfig.json`, `web/postcss.config.mjs`, `web/app/globals.css`, `web/app/layout.tsx`, `web/.env.example`, `web/.gitignore`
- Reuse: Copy `logo.svg` into `web/public/logo.svg`.

**Interfaces:**
- `web/next.config.ts`: `output: "export"`, `trailingSlash: true`, `images: { unoptimized: true }`, `basePath: process.env.NEXT_PUBLIC_BASE_PATH || ""`.
- `web/app/globals.css`: `@import "tailwindcss";` + `@theme` mapping every `Matinee Charcoal & Vermilion` token + `--tv-safe-x`, `--tv-safe-y`, `--stage-max-width: 1960px`.

- [ ] **Step 1: Scaffold `web/` and install `next`, `react`, `react-dom`, `tailwindcss`, `@tailwindcss/postcss`, `typescript`, `@types/react`, `@types/node`.**
- [ ] **Step 2: Configure `globals.css` tokens, zero `backdrop-filter: blur`, `prefers-reduced-motion`, and `tabular-nums`.**
- [ ] **Step 3: Run `npm run typecheck && npm run build` inside `web/`** → exit 0, produces `web/out/`.
- [ ] **Step 4: Commit** (`feat(web): scaffold Next.js 15 + Tailwind v4 static export app`).

---

### Task 3: Port Core Libraries (`web/lib/`) — Storage, Passwords, API/CORS, Recommender, TV Bridge

**Files:**
- Create:
  - `web/lib/types.ts` (typed `Movie`, `Profile`, `RatingEvent`, `ConciergeResponse`, `MusePick`)
  - `web/lib/passwordHash.ts` (port `frontend/src/passwordHash.js` — salted PBKDF2-SHA256, `PRIMARY_DEFAULT_HASH`, zero plaintext)
  - `web/lib/profileStore.ts` (port `ProfileStore`: `Anjani` primary protected, isolated per-profile ratings/likes/dislikes/watchlist/addons/custom items, JSON export/import, IMDb/Letterboxd CSV import, legacy `localStorage` key migration)
  - `web/lib/apiClient.ts` (port `frontend/src/api.js`: strict `mode: "cors", credentials: "omit"`, Bearer `HT_API_TOKEN`, password verify/set, `/recommendations/generate`, `/concierge`, `/events/batch`)
  - `web/lib/tasteEngine.ts` (port `buildTasteModel`, `tasteHomeScore`, `tasteDailyKey` IST rollover, `calibratedMmr`, and `computeMuseDiscoveries` client fallback)
  - `web/lib/tvBridge.ts` (typed wrappers for `HTAndroidBridge`, `calibrateTvZoom`, keycode normalizer `13/23/66/160`, `1–9` shortcuts, 3-tier Smart Back, Web Crypto CSPRNG `newPairCode()`)
- Test: `web/__tests__/libs.test.ts` (Vitest unit tests for passwords, daily key rollover, taste scoring, Muse zero-leakage, pairing CSPRNG).

- [ ] **Step 1: Write unit tests for `passwordHash`, `tasteEngine`, and `tvBridge`.**
- [ ] **Step 2: Implement the 6 typed library modules cleanly (zero `any` leaks on API contracts).**
- [ ] **Step 3: Run `npm run test` + `npm run typecheck`** → PASS.
- [ ] **Step 4: Commit** (`feat(web): port typed store, PBKDF2 auth, API/CORS, taste, Muse, and TV bridge`).

---

### Task 4: Build App Router Pages & Components (`web/app/`, `web/components/`)

**Files:**
- Create:
  - `web/components/ProfileGate.tsx` (**Who's watching?** full-screen entry gate, locked `Anjani` badge, password prompt, `+ Add Profile` with optional password)
  - `web/components/SidebarNav.tsx` & `web/components/MobileBottomNav.tsx` (strict 4-tier button hierarchy, `<=5` mobile tabs, `Lock / Switch`, Search, Voice, Phone Remote, Easy Mode)
  - `web/components/HeroSpotlight.tsx` (max 2 CTAs: `Play on <OTT>`, `Details`; full-bleed artwork outside TV safe margins)
  - `web/components/TasteHomeShelf.tsx` (Taste DNA strip, live `Daily edit · `, spotlight, ranked rail)
  - `web/components/MuseDiscoveries.tsx` (unexpected cross-genre/cross-language picks with plain-language bridge reasons)
  - `web/components/MovieRail.tsx` & `web/components/MovieCard.tsx` (lazy rendering, 1-row 5★ control on mobile, honest `View All` counts)
  - `web/components/MovieDetailModal.tsx` (5★ rating strip, Play/Trailer/Mark Watched/Not for me, `More like this` suppressed on 1–2★, classifier & buzz bars, `Escape` focus recovery)
  - `web/components/PlusProfileModal.tsx` (`Add / Rate`, `Import / Export`, `Profiles` + `Change Password` + custom add-on info)
  - `web/components/PairPhoneModal.tsx` (QR + Web Crypto 4-digit pairing code + Supabase Realtime relay)
  - `web/app/page.tsx` (Home hub assembling gate + shell + rails)
  - `web/app/remote/page.tsx` (migrated `remote.html` Phone-as-mic companion, `>=88×88` Mic CTA)
- Test: `tests/test_nextjs_parity.py` (Playwright serving `web/out/` under `/home-theatre-ai/`).

- [ ] **Step 1: Build shared components strictly matching `Matinee Charcoal & Vermilion` and `docs/BUTTON_PLACEMENT_MANUAL.md`.**
- [ ] **Step 2: Wire `web/app/page.tsx` and `web/app/remote/page.tsx`.**
- [ ] **Step 3: Run `npm run build` inside `web/`** → exit 0, confirm initial payload `<1.5 MB`.
- [ ] **Step 4: Run `tests/test_nextjs_parity.py`** across `1280×720` (TV), `2560×1080` (ultrawide), `1440×900` (laptop), `1024×768` (4:3), `768×1024` (tablet), and `390×844` (mobile) + `/remote/` + Who's watching? gate + wrong/right password + 5★/1★ re-rank + Muse Discoveries + zero `backdrop-filter: blur` + zero `pageerror`s.
- [ ] **Step 5: Commit** (`feat(web): implement Next.js hub, Muse shelf, Profile Gate, and /remote`).

---

### Task 5: Update CI/CD Pipelines & GitHub Pages Cutover

**Files:**
- Modify:
  - `.github/workflows/ci.yml`: Add `web` job (`setup-node@v4` Node 22/24, `npm ci`, `typecheck`, `lint`, `test`, `build` in `web/`).
  - `.github/workflows/weekly-update.yml`: Run `python tools/export_web_catalog.py` after catalog refresh, run year-floor + classifier gates on JSON, commit `web/public/data/*.json`, and keep optional `DATABASE_URL` Neon sync.
  - `.github/workflows/ui-tests.yml` & `_python-tests.yml`: Build `web/out/` and run Playwright parity + Virtual TV E2E + multi-ratio tests against `web/out/` served under `/home-theatre-ai/`.
  - Create `.github/workflows/deploy-pages.yml`: Build `web/` with `NEXT_PUBLIC_BASE_PATH=/home-theatre-ai`, deploy `web/out/` via `actions/deploy-pages@v4`, and chain `pages-smoke.yml`.
  - Modify `.github/workflows/pages-smoke.yml`: Verify live `/home-theatre-ai/` and `/home-theatre-ai/remote/`, Who's watching? gate, wrong/right password unlock, rating re-rank, and `390×844` overflow.
  - Modify `backend/config.py`: Ensure CORS defaults include `http://localhost:3000,http://127.0.0.1:3000,https://anjanikumarkarlapati.github.io`.

- [ ] **Step 1: Update all workflows and verify with `yaml.safe_load`.**
- [ ] **Step 2: Dry-run `web/` static export build with `NEXT_PUBLIC_BASE_PATH=/home-theatre-ai`.**
- [ ] **Step 3: Commit** (`ci: migrate GitHub Actions and Pages deploy to Next.js static export`).

---

### Task 6: Cutover Verification, Remove Legacy Duplicate & Update Docs

**Files:**
- Update: `README.md`, `AGENTS.md`, `docs/DESIGN_THESIS.md`, `docs/BUTTON_PLACEMENT_MANUAL.md`
- Remove only AFTER Task 5 live Pages smoke test is green on GitHub Actions: `frontend/` (superseded by `web/`) and HTML string template block in `generate_feed.py` (retaining Python fetch/classify/enrich/export modules).

- [ ] **Step 1: Verify live GitHub Pages (`/` + `/remote/`) and sideloaded Android TV APK launch cleanly.**
- [ ] **Step 2: Remove superseded `frontend/` prototype after parity sign-off.**
- [ ] **Step 3: Run full `pytest`, `web/` tests/build, secret scan, and push to `main`.**
