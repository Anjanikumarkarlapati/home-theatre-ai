# Home Theatre AI — Full-State Release Verification Results Matrix

- **Target Repository / Branch / HEAD Commit:** `Anjanikumarkarlapati/home-theatre-ai@main` (`051e082` + local working-tree fixes ready to commit & push upon approval)
- **Deployed Surfaces Checked:**
  - `https://home-theatre-ai.vercel.app` (`dpl_FsQSXs38NkXpYgg2fkCFgyXogbSp`, `READY`, commit `051e082`)
  - `https://anjanikumarkarlapati.github.io/home-theatre-ai/` (`build_day: "2026-12-22"`, `total_movies: 1350`)
  - Neon Branch: `winter-scene-97280118` / `br-tiny-forest-bivdwpkl` (`main`, PG 17, `014` + `015` **applied & verified** in `public.schema_migrations`)
- **Verification Timestamp:** `2026-12-26T09:37+05:30` (Phase A + Phase B + Phase C complete locally, awaiting pre-release approvals)

## Multi-State Results Matrix

| Surface / Feature | State | Environment / Device Class | Verification Method | Status | Raw Evidence & Residual Risk |
|---|---|---|---|---|---|
| `web/` TypeScript (`tsc --noEmit`) | Current working tree | Local Node 22/24 | Static | PASS | Exit `0` (0 errors) after fixing `profileStateService.ts` + test imports |
| `web/` Vitest Suite (0 exclusions) | All 37 files (incl. `dbDurabilityAndWipeGuard`, `phaseCRatingAndUiFixes`, `tvQrGoogleLogin`, `tvDpadExclusive`, `neonAuth`) | Local Node | Mocked | PASS | `37 passed (37)`, `313 passed (313)`, exit `0`; `tsc --noEmit` exit `0` |
| Phase C Manual QA Remediation (`clear-rating`, hover `+`/`×` `z-20`, toast `z-[60]`, Hero stability, `Clear` resets lang, Guest→Google import, `404`, `robots.txt`) | `1280×800`, `390×844` + `web/out` static export | Local Chromium | Viewport-Emulated | PASS | `hover_opacity=1`, `hover_z=20`, `toast_z=60 > modal_z=50`, `clear_btn_h=44`, same-star + Clear reset rating & likes/dislikes, `hero_before===hero_after`, `"Sign in with Google & import 3 items"`, `Clear` restores Telugu, `404` branded page & `robots.txt` `200`, `0` page errors |
| Live Forensic User-Data Audit (Neon `main`, `2026-12-22` snapshot `br-rapid-unit-biafn2jx`, Supabase, disk, git) | All 3 Google accounts | Neon MCP (read-only) | Live-Probed | PASS | `main` holds 100% of synced data (`account-a@example.com`: 16 ratings/12 likes/3 dislikes/8 watched/18 watchlist; `account-b@example.com`: 7/7/0/6/1 post-tidy; `account-c@example.com`: 1/1/0/1/0 + 3 ignored). Snapshot `2026-12-22` holds only `primary` + deleted `prof_test_75e701` (both `user_events` rows are `prof_test_75e701`). Zero orphans across 5 child tables, zero unlinked `neon_auth.user` rows; post-tidy backfilled `tmdb_id=834654` `'like'` and deleted QA `500527` rating (archived in audit log) |
| Zero-Data-Loss Durability Design (Migration `015`, `neon_safe_migrate.py`, Mass-Wipe Guard `409`) | Web + FastAPI + SQL triggers (all 8 user tables) | Live Neon + local Vitest + pytest | Live-Probed + Mocked | PASS | `014` (`3f86809c03b0`) & `015` (`f7f3c67138f8`) tested on `br-quiet-sound-bi4miwoo` (verified delete guard raises & rating update audits) then applied atomically to `main`; all 8 `trg_audit_*` + `trg_guard_google_profile_delete` enabled (`O`), zero rows lost (`profiles=4`, `ratings=25`, `lists=59`, `rec=1`, `catalog=1350`) |
| `web/` Next.js Dynamic Build | All 16 routes (10 API incl. `tv-pair` + `approve`, 6 pages) | Local Turbopack | Static | PASS | `next build` exit `0` |
| `web/` GitHub Pages Static Export Dry-Run | `HT_STATIC_EXPORT=1` + `app/api` relocated | Local Turbopack | Static | PASS | `STATIC_EXPORT_EXIT=0 API_RESTORED=True` (6 static routes); dynamic specifier imports keep `tvQrGoogleLogin.test.ts` clean |
| Dependency Security Audit (root + `web/`) | `--omit=dev --audit-level=high` | Local npm | Static | PASS | Root: `0 vulnerabilities`; `web/`: `0 vulnerabilities` |
| Diff Secret Pattern Scan | Modified tracked files (excl. `.env*`, locks) | Local Git diff | Static | PASS | `SECRET_SCAN=CLEAN (0 hits)` |
| Python Collection (`pytest --collect-only`) | `testpaths = tests`, `scratch/` excluded | Local Python 3.14 | Static | PASS | `425 tests collected`, `0 errors` (`tests/conftest.py` blocks live Neon unless opted in) |
| Backend Security, Auth, Redis, RecSys, NLP & Catalog | 15 Python suites | Local Python 3.14 | Mocked | PASS | `74 passed` in 18.01s + `17 passed` (`test_recsys_feedback_loop` + `test_recsys_models`) |
| Google Pre-Hijack (`Sec #1`) | Email-shaped household ID + Google link conversion | Local FastAPI TestClient | Mocked | PASS | `422` scrubbed (`input`/`ctx` omitted); Google link nulls `password_hash`, bumps `token_version`, revokes sessions |
| Fail-Closed `HT_ENV` & `413` CORS | Missing `HT_ENV` / oversized body | Local FastAPI TestClient | Mocked | PASS | Defaults to `production`, refuses missing `HT_JWT_SECRET`, `413` carries `Access-Control-Allow-Origin` |
| Next.js CORS & LLM Route Guards | Spoofed preview origin, origin-less CLI, pre-parse `413`, CSRF cookie `GET` | Local Vitest | Mocked | PASS | `6/6 PASS`: blocks `home-theatre-evil-attacker.vercel.app`, blocks origin-less `curl` `403`, omits `Allow-Credentials` on LLM routes |
| 3-Tier Distributed Store (Redis → Neon → L1) | Upstash REST ok → 503 Neon fallback → L1 memory | Local Vitest | Mocked | PASS | `tier: "redis"` → `"neon"` → `"memory"`, cooldown set/get verified |
| Gemini K1/K2 Isolation + NIM Round-Robin | 3-key order, cross-role SHA-256 cooldown, `400` no-NIM, `401` fast-fail, NIM-only `nim:<model>` | Local Vitest | Mocked | PASS | `22/22 PASS` in `nimFailover.test.ts` + `9/9` in `shareServerAccuracy.test.ts` |
| Live Multi-Platform Share Benchmark (pre-edit baseline) | Gemini exhausted → NIM `nemotron-3.5-lightning` | Local dev server (YouTube ×5, Threads ×2) | Live-Probed | PASS | Prior run `7/7 PASS` (`0.4–6.3s`); `G2 THUNDER` stayed safe `confirm` (no wrong add). Re-run after push/quota reset pending |
| 50-Case 7-Platform Adversarial Share Benchmark | IG, Threads, FB, X, YT, TikTok, Reddit + `S1–S18` + `C17` | Local Vitest | Mocked | PASS | `50/50 PASS` (107/107 across all 7 share/search suites); caught `\p{M}` Indic vowel-mark bug |
| State Sync, Household `device_local` & Watchlist Exclusion | `C1–C18` + My List excluded from discovery yet active in taste | Local Vitest + Python | Mocked | PASS | `30/30` web + `17/17` Python PASS |
| UI Components (`SyncStatusPill`, `ShareResolutionDrawer`) | `role="status"`, 3-step progress, side-by-side disambiguation | Local Vitest SSR + tokens | Mocked | PASS | `18/18` (`uiShareAndSyncStates` + `designTokens` + `appleTvOverhaul`) |
| Multi-Viewport & Gate Parity (Static Export) | `1280×720`, `2560×1080`, `1440×900`, `1024×768`, `768×1024`, `390×844` | Local Chromium (`web/out`) | Viewport-Emulated | PASS | `11/11 PASS` in 38.08s (`tests/test_nextjs_parity.py`) |
| TV Projection QR Google Sign-In, Auto-Sync & Exclusive D-Pad | `1280×720 ?tv=1`, `1920×1080 ?tv=1`, `390×844` Gate & `/remote/?mode=tv-login&code=AB23CD` | Local Chromium (`web/out`, mocked Vercel API) | Viewport-Emulated + Mocked API | PASS | Auto-focus `#ht-gate-tv-qr-btn`; `strictAxis` blocks `ArrowRight` trap; zero double-jump; `GoBack` closes modal & restores focus; `X-TV-Poll-Secret` header-only (no `secret=` in URL); auto `GET /api/profile/state/` with Bearer JWT (`My List 1` synced); zero JWT/secret in storage; zero overflow/blur; mobile Gate untouched; `0` page errors. Live cross-instance Neon L2 awaits migration `014` + push |
| `build-apk.yml` Action Supply-Chain Pins | 4/4 actions pinned to verified 40-hex commit SHAs | Local YAML + `gh api` | Static | PASS | `YAML+SHA OK` (`checkout`, `setup-java`, `upload-artifact`, `action-gh-release`) |
| Live GitHub Pages Endpoints | `/` + `/remote/` + `/data/meta.json` | Public HTTPS (`github.io`) | Live-Probed | PASS | `home=200`, `remote=200`, `total_movies=1350`, `build_day=2026-12-22` |
| Live Vercel Endpoints & Runtime Errors | `/` + `/api/profile/state/` + `/api/nlp/nlu/` OPTIONS | Public HTTPS (`vercel.app`) | Live-Probed | PASS | `home=200`, `state_noauth=401`, `cors_opt=204`, `bad_origin_opt=403`, `0` runtime errors |
| GitHub Actions (`051e082` baseline) | `CI (unit)`, `Deploy Pages`, `CD (live smoke)`, `UI tests` | GitHub Actions | Live-Probed | FAIL (fixed locally) | `CI`/`Pages`/`CD` green; `UI tests` failed on `501 /api/auth/google-session/` — fixed locally in `neonAuth.ts`, re-run awaits push |
| Neon Migration `014` (`llm_distributed_state`, PK, checks) + `015` (durability & audit triggers) | Live DB schema (`main`) | Neon `br-tiny-forest-bivdwpkl` | Live-Probed | PASS | Both applied atomically via `run_sql_transaction` & logged in `public.schema_migrations` |
| Live Social Probes: IG / X / TikTok / Reddit / FB | Anti-bot / login-wall HTML extraction | Real internet posts | Live-Probed | NOT_RUN (search/login wall) | Covered by mocked fixtures + safe Pending Inbox degradation; supply real post URLs to probe live |
| Post-Reset Dual-Provider Live Eval (`G2 THUNDER`) | Gemini primary + forced-cooldown NIM | Real Gemini + NIM keys | Live-Probed | NOT_RUN (awaiting quota reset) | Free-Tier `gemini-helium` 20 req/day ceiling; re-run `eval_share_live_bare.ts` after ~13:30 IST |
| `gemini-notebook` (`Research`) Ecosystem Sync | `notebooks/c378d730-701a-4956-9f96-d109304d1b64` | MCP OAuth | Live-Probed | NOT_RUN (`Unauthorized` token expired) | Substituted with W3C/MDN/Apple/Android primary-source web check in `CROSS_PLATFORM_DEVICE_RESEARCH.md` §8 |
| Physical Smart TV / Phone Share-Sheet Hardware | Android TV, LG webOS, Samsung Tizen, iPhone, Android PWA share sheet | Real hardware | Physical-Hardware | NOT_RUN (no physical device lab) | Chromium viewport emulation is NOT proof of hardware TV/iOS/Android share-sheet behavior |
| Android TV APK Build & Keystore Rotation | `VERSION` aligned to `v3.3.3`; `build_apk.sh` hardened | Local static | Static | PASS (rotation deferred) | Ephemeral `mktemp -d` + `trap` cleanup; historical git keystore rotation deferred to next APK release per approved plan |

## Secret-Name-Only Env Parity Check

| Variable Name | `.env.example` | Local (`.env` / `web/.env.local`) | Vercel Production (`prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z`) | Status |
|---|---|---|---|---|
| `DATABASE_URL` | yes | `present=true` (root) | `present=true` (`sensitive`) | OK |
| `GEMINI_API_KEY_1` | yes | `present=true` (root) | `present=true` (`sensitive`) | OK |
| `GEMINI_API_KEY_2` | yes | `present=true` (root) | `present=true` (`sensitive`) | OK |
| `GEMINI_API_KEY` | yes | `present=true` (`web/.env.local`) | `present=true` (`sensitive`) | OK |
| `GEMINI_BUILD_API_KEY` | yes | `present=false` | `present=false` | NOTE (optional build isolation) |
| `NVIDIA_NIM_API_KEY` | yes | `present=true` (root) | **`present=false`** | **GAP — add in Vercel Env Vars for live Tier-3 NIM failover** |
| `NVIDIA_NIM_API_KEYS` | yes | `present=false` | `present=false` | NOTE (single key approved) |
| `UPSTASH_REDIS_REST_URL` | yes | `present=false` | `present=false` | NOTE (optional Redis L1.5; falls back to Neon L2 -> L1) |
| `UPSTASH_REDIS_REST_TOKEN` | yes | `present=false` | `present=false` | NOTE (optional Redis L1.5) |
| `TMDB_API_KEY` | yes | `present=true` (root) | `present=true` (`sensitive`) | OK |
| `HT_JWT_SECRET` | yes | `present=false` (local ephemeral) | `present=true` (`sensitive`) | OK |
| `HT_ENV` | yes | `present=false` (fails closed to `production`) | `present=true` (`sensitive`) | OK |
| `HT_CORS_ORIGINS` | yes | `present=false` | `present=true` (`sensitive`) | OK |
| `API_ALLOWED_ORIGINS` | yes | `present=false` (uses exact defaults) | `present=false` (uses exact defaults) | NOTE (optional explicit override) |
| `NEXT_PUBLIC_NEON_AUTH_URL` | yes | `present=true` (root + `web/.env.local`) | `present=true` (`encrypted`) | OK |
| `NEXT_PUBLIC_VERCEL_API_URL` | yes | `present=false` | `present=true` (`sensitive`) | OK |

## Explicit Human / Hardware Gates Remaining

- [ ] **Approval Gate:** Confirm pushing verified fixes to `origin/main` (triggers `CI`, `UI tests`, `Deploy Pages`, `CD (live smoke)`, and Vercel Production deploy).
- [x] **Approval Gate:** Applied `014_security_distributed_state_and_recsys.sql` and `015_data_durability_and_dev_safety.sql` to live Neon (`br-tiny-forest-bivdwpkl`) after isolated branch test (`br-quiet-sound-bi4miwoo`).
- [ ] **Vercel Secret Action (User):** Add `NVIDIA_NIM_API_KEY` (and optional `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`) in Vercel Production Project Settings so live Tier-3 NIM failover and Redis L1.5 activate in production.
- [ ] **Physical Hardware QA:** Test installed Android PWA share sheet (IG/X/Threads) and Smart TV / Android TV D-pad + OTT deep-link launch on real hardware.
- [ ] **Post-Quota-Reset Eval:** Re-run `eval_share_live_bare.ts` and `eval_share_live_multi.ts` after Gemini daily reset (~13:30 IST).
- [ ] **APK Keystore Rotation:** Generate a new keystore outside Git history and rotate `SIGNING_*` GitHub Secrets on the next APK release.
