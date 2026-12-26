# CineQ v4.0 — Final Master Implementation Plan (Small-LLM-Executable Edition)

> **For agentic workers (including small/fast LLMs):** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` (single-session wave-by-wave default) or `superpowers:subagent-driven-development` (if explicitly requested). Every task below defines the **exact files, exact TypeScript/Python/SQL signatures, exact database column names, exact UI strings, explicit DO-NOT traps, and exact RED->GREEN test commands**. Follow them literally without inventing column names or skipping tests.

**Goal:** Deliver **CineQ v4.0** across Web, Mobile PWA (`360–430px`), Smart TV GitHub Pages (`?tv=1`), FastAPI RecSys (`backend/`), Upstash Redis, Neon PostgreSQL 17, and GitHub Actions Daily `00:00 IST` CI/CD — complete with bespoke luxury branding, mood/genre color-coded shelves, single-button OTT selector, verified OTT audio/links, `en`/`hi` Laptop/Phone-only `yuppow.app` fallback (never on TV), 6-dimension Similar + Movies-only Same Franchise, shared-link micro-interactions, Instagram direct share, 180-day Google sessions, cross-browser `@username` local accounts, distributed Gemini + NVIDIA NIM round-robin, and zero cross-user privacy leaks.

**Architecture:** Next.js `16.5.3` (`web/`) serves both Vercel SSR + `/api/*` serverless routes (`https://home-theatre-ai.vercel.app`) and the static Smart TV GitHub Pages export (`HT_STATIC_EXPORT=1` -> `https://anjanikumarkarlapati.github.io/home-theatre-ai/`). State & caching use a 4-tier plane: Browser `sw.js v3` + HLC/CRDT (`L0`) -> Process LRU (`L1`) -> Upstash Redis REST / `rediss://` (`L2`) -> Neon PostgreSQL 17 `sql.transaction()` (`L3`, protected by `015` audit triggers), with a distributed atomic round-robin LLM mesh across `GEMINI_API_KEY_1..N` and `NVIDIA_NIM_API_KEY` / `NVIDIA_NIM_API_KEYS`.

**Tech Stack:** Next.js `16.5.3`, React `19`, TypeScript `5.7`, Tailwind CSS `4.1`, `@neondatabase/serverless` `^1.2.2`, `@neon/auth` `^0.9.0`, `jose` `^6.2.5`, `htmlparser2` `^12.0.0`, Upstash Redis REST, Python `3.12`, FastAPI, Psycopg 3, Pytest, Vitest `4.1`, Playwright.

**Companion Specs & Deployment Runbook (Read Both Alongside This Plan):**
- **System Design Spec:** [`docs/superpowers/specs/2026-12-26-cineq-production-system-design.md`](../specs/2026-12-26-cineq-production-system-design.md)
- **Storage, Redis, Neon, Round-Robin, CodeRabbit & Multi-Service Deployment Plan:** [`docs/superpowers/plans/2026-12-26-cineq-deployment-storage-redis-neon-cicd-plan.md`](./2026-12-26-cineq-deployment-storage-redis-neon-cicd-plan.md)

---

## Global Invariants & Small-LLM Anti-Pitfall Rules (READ BEFORE EVERY TASK)

1. **Exact Neon Column Names (Verified Against Live `winter-scene-97280118`):**
   - `public.profiles` uses **`display_name`** (`TEXT NOT NULL`, 1..60 trimmed chars) and **`avatar_initials`** (`TEXT NOT NULL`, 1..4 chars) — **NEVER** write SQL referencing `profiles.name` (it does not exist!).
   - `public.profiles` constraints require:
     - Google accounts: `account_type = 'google'`, `auth_provider = 'google'`, `id = google_email = lower(btrim(google_email))`, and `trg_profiles_immutable_google_identity` forbids changing `id`, `google_email`, `account_type`, `auth_provider`, or `password_hash` on Google rows (`display_name`, `avatar_initials`, `avatar_url`, `custom_data`, `last_synced_at` ARE mutable).
     - Cross-browser Local accounts: `account_type = 'household'`, `auth_provider = 'local'`, `local_username ~ '^[a-z0-9_.-]{3,32}$'`, `id = 'local_' || local_username` (contains **zero `@`** and **never starts with `guest-` or `guest_`**).
2. **Static Export Import Rule (`HT_STATIC_EXPORT=1`):**
   - During GitHub Pages export, `web/app/api/` is temporarily moved aside. Therefore:
     - Client components/libs under `web/components/` and `web/lib/` (outside `web/lib/server/`) MUST NEVER import from `@/app/api/...` or `@/lib/server/...`.
     - Vitest files testing API routes MUST import dynamically via a variable string:
       `const routeModPath = "@/app/api/profile/state/route"; const route = await import(routeModPath);`
3. **Search Page Strict Scope Lock:**
   - On the Search view (`web/components/AppleSearchView.tsx` & `web/app/globals.css`), **ONLY** remove the orange-red rectangular focus/outline box on `#ht-apple-search-input` so the search bar is plain. **DO NOT** alter any other Search layout, copy, chips, voice button, or category tiles.
4. **Device & Language Gates for `https://yuppow.app/` External Fallback:**
   - Must satisfy **ALL THREE** conditions simultaneously:
     1. `!isTv` (Laptops, Desktops, Tablets, and Phones ONLY — **NEVER** rendered when `deviceProfile.isTv === true` or inside `.ht-tv-mode`!).
     2. `origLang === "en" || origLang === "hi"` (English and Hindi movies ONLY — **NEVER** rendered for `te`, `ta`, `ml`, `kn`!).
     3. `!ott.availableInIndia || userToggledNoOttAccess === true`.
5. **Language Gate for Automatic Festivals:**
   - Automatic IST Festival & Devotional shelf renders **ONLY when `activeLang === "te" || activeLang === "hi"`** (hidden when `activeLang === "en"`). Remove all manual user festival picker tabs (`selectedFestivalTab` `tablist`).
6. **Movies-Only Gate for `"Same Franchise"`:**
   - `"Same Franchise"` button/mode renders **ONLY when `(movie.media_type ?? "movie") === "movie"` AND `peers.length >= 1`**. Never show on TV series (`media_type === "tv"`).
7. **Secret & Git Hygiene:**
   - Send Gemini keys strictly in `x-goog-api-key` header (never URL `?key=`), NIM keys strictly in `Authorization: Bearer` header, never log keys, never stage `working.md`, `.env*`, `scratch/`, or `*.keystore`.

---

## Review Focus (Top 5 Failure Modes Pinned to Unit & E2E Tests)

1. **Cross-user Google/Local session bleed on shared browser or stale cookie** -> `X-Expected-Profile-Email` / `X-Expected-Local-User` header mismatch against `ht_google_bridge` / `ht_local_session` returns `HTTP 409`, wipes cookie (`Max-Age=0`), and returns zero user rows (**Task 1.1 & Task 1.2**).
2. **Custom CineQ username overwritten back to Google OAuth name on next login** -> `custom_data.username_customized = true` persisted on `public.profiles` prevents `ensureGoogleProfileRow` from clobbering edited `display_name` (**Task 1.2**).
3. **Serverless cold-start hammering index `0` of Gemini/NIM keys or dropping requests when Gemini hits free-tier `429`** -> Redis atomic round-robin cursor (`ht:w:rr:*`) + shared SHA-256 cooldowns (`ht:cd:*`) + universal Gemini->NIM->Deterministic failover across `/nlu`, `/nlg`, `/decision-rerank`, `/share/match`, and FastAPI `llm_router.py` (**Task 1.4**).
4. **Theatrical-only movies (`platforms: []`, e.g., *Dune: Part Three* `1170608`) polluting `"Just Added"`** -> `"Just Added"` strictly requires `platforms.length > 0`; `platforms.length === 0` routes to `"Upcoming on OTT"` at the bottom of Home (**Task 2.1 & Task 5.1**).
5. **Dark live-action noir (*The Batman* `414906`) matching animated/kids adventures in Modal `"More Like This"` or Similar page** -> Unified 6-dimension scorer (`Genre`, `Cast`, `Director`, `Vibe`, `Era`, `Timeline`) with live-action vs animation & dark vs feel-good polarity penalty (**Task 4.1**).

---

## Execution Wave Summary

| Wave | Plan | Tasks | Owned Subsystem |
|---|---|---|---|
| **Wave 1A** | **Plan 1** | `1.1`, `1.2`, `1.3`, `1.4` | Security (`S-1`), 180d Sliding Auth, Cross-Browser `@username` Local Accounts, Neon `sql.transaction()` + Migration `016`, Upstash Redis Rate Limits/Caches, Distributed Gemini+NIM Round-Robin Mesh (`web/` + `backend/`) |
| **Wave 1B** | **Plan 2** | `2.1`, `2.2`, `2.3` | Catalog Pipeline (`collection_id`, credits backfill, IN OTT verification, OTT-only `Just Added` vs `Upcoming on OTT`), Daily `00:00 IST` 20-Picks & `te`/`hi` Auto-Festival CI/CD, 40-Hex SHA Action Pins |
| **Wave 2A** | **Plan 3** | `3.1`, `3.2`, `3.3` | `CineQ` Rebrand, Bespoke Luxury `CQ` SVG/PNG Icons, Surgical Plain Search Fix, Mood/Genre Color System (Yellow Comedy, Slate-Blue Sad, Mint Tired Brain), `8`-Card Cap + Universal `"View All"`, Single `"OTT Platforms"` Picker, Laptop/Phone-Only `en`/`hi` `yuppow.app` Fallback |
| **Wave 2B** | **Plan 4** | `4.1`, `4.2`, `4.3` | 6-Dimension Similar Engine (Fixing *The Batman*), Movies-Only `"Same Franchise"` (`franchiseGraph.ts`), `"The X user sent you a Y movie..."` Micro-Interaction (`S-2` TMDB image lock), 7-Platform + Android Instagram `share_target` & iOS Shortcut |
| **Wave 3** | **Plan 5** | `5.1`, `5.2`, `5.3` | Phone-First Mobile UI/UX Polish (`360–430px`), Full `page.tsx` / `PlusProfileModal` / `ProfileGate` Integration, TV QR + Phone Mic Companion & Google TV App Steps, PWA `shortcuts`, `sitemap.ts`, `robots.ts`, JSON-LD SEO |
| **Wave 4** | **Plan 6** | `6.1`, `6.2`, `6.3` | Custom `cineq-release-gate` TDD Skill, CodeRabbit Pre-Push Gate, 4-Viewport Playwright Matrix, Staged Neon `016` -> GitHub -> Vercel -> Pages Production Rollout & Post-Deploy Graphify/Memory Sync |

---

## Plan 1 (Wave 1A): Zero-Bleed Auth, 180d Sessions, Cross-Browser Local Accounts, Redis/Storage & Round-Robin LLM Mesh

### Task 1.1: Fix Cross-User Google Bleed (`S-1`) & Implement 180-Day Sliding Sessions (`S-5`)

**Files:**
- Modify: `web/lib/server/googleSessionBridge.ts`
- Modify: `web/app/api/profile/state/route.ts`
- Modify: `web/app/api/auth/google-session/route.ts`
- Modify: `web/lib/neonAuth.ts`
- Test: `web/__tests__/googleSessionIsolationAndLongevity.test.ts`

**Exact Specifications:**
1. In `web/lib/server/googleSessionBridge.ts`:
   - Set `export const BRIDGE_TTL_SEC = 180 * 24 * 60 * 60;` (`15_552_000`, 180 days).
   - Set `export const BRIDGE_SLIDING_RENEW_SEC = 150 * 24 * 60 * 60;` (`12_960_000`, renew whenever `< 150` days remain).
   - Export `EXPECTED_EMAIL_HEADER = "x-expected-profile-email"`.
   - Export `checkExpectedEmailGuard(request: NextRequest, resolvedEmail: string): { ok: true } | { ok: false; expected: string }`:
     - Read `request.headers.get(EXPECTED_EMAIL_HEADER)?.trim().toLowerCase() || ""`.
     - If non-empty and `expected !== resolvedEmail.toLowerCase()`, return `{ ok: false, expected }`.
     - Otherwise return `{ ok: true }`.
   - Extend `resolveRequestGoogleIdentity` return type with `remainingSec?: number` (computed from JWT `payload.exp - nowSec` when `via === "bridge_cookie"`).
   - Export `shouldRenewBridgeCookie(via: string, remainingSec?: number): boolean` -> returns `true` when `via === "neon_jwt"` OR (`via === "bridge_cookie"` && `typeof remainingSec === "number"` && `remainingSec < BRIDGE_SLIDING_RENEW_SEC`).
2. In `web/app/api/profile/state/route.ts` (`GET` & `PUT`) and `web/app/api/auth/google-session/route.ts`:
   - Immediately after `resolveRequestGoogleIdentity`: call `checkExpectedEmailGuard(request, resolved.identity.email)`.
   - If `!guard.ok`: build `409` JSON `{ error: "Account session mismatch. Please re-authenticate.", code: "IDENTITY_MISMATCH" }`, call `clearGoogleBridgeCookie(res)`, apply CORS + `Cache-Control: no-store`, and return **before touching Neon**.
   - On valid `200` responses, if `shouldRenewBridgeCookie(resolved.via, resolved.remainingSec)`, re-issue and attach fresh 180-day `ht_google_bridge` cookie.
3. In `web/lib/neonAuth.ts`:
   - Attach `X-Expected-Profile-Email: expectedEmail` on `fetchCentralProfileState` and `saveCentralProfileState` whenever `activeProfile.googleEmail` is present.
   - Export `requestPersistentBrowserStorage(): Promise<boolean>` calling `navigator.storage?.persist?.()` safely inside `try/catch` once after Google or Local login.
   - On `signOutGoogle()` / account switch, call `DELETE /api/auth/google-session/` and wipe cached Google profile history from shared `localStorage` so shared devices never expose prior users' lists on `ProfileGate`.

- [ ] **Step 1:** Create `web/__tests__/googleSessionIsolationAndLongevity.test.ts` (using dynamic variable imports for `@/app/api/...`) testing `409` cookie wipe on email mismatch, `Max-Age=15552000` (`180d`), and sliding renewal when `exp < now + 150d`.
- [ ] **Step 2:** Run `npx --prefix web vitest run __tests__/googleSessionIsolationAndLongevity.test.ts` -> expect FAIL (RED).
- [ ] **Step 3:** Implement changes in `googleSessionBridge.ts`, `profile/state/route.ts`, `google-session/route.ts`, and `neonAuth.ts`.
- [ ] **Step 4:** Re-run Vitest -> expect PASS (GREEN).

### Task 1.2: Cross-Browser `@username` Local Accounts, Custom Username Edit, Guest->Google Receipt & Single-RTT Neon `sql.transaction()`

**Files:**
- Create: `neon/migrations/016_cineq_storage_local_accounts_and_catalog_ott.sql`
- Create: `web/app/api/auth/local-account/route.ts`
- Modify: `web/lib/server/profileStateService.ts`
- Modify: `web/app/api/profile/state/route.ts`
- Modify: `web/lib/profileStore.ts`
- Modify: `backend/routers/profiles.py`
- Test: `web/__tests__/localAccountSyncAndUsername.test.ts`

**Exact Specifications:**
1. Create `neon/migrations/016_cineq_storage_local_accounts_and_catalog_ott.sql` using the exact SQL in Deployment Plan §2.3 (`local_username`, `chk_profiles_local_username_fmt`, `uq_profiles_local_username`, `catalog_movies` `collection_id`/`collection_name`/`ott_first_seen_at`/`is_ott_available`, and `ht_prune_expired_ephemeral_state()`).
2. In `web/app/api/auth/local-account/route.ts`:
   - `LOCAL_SESSION_COOKIE = "ht_local_session"`, JWT `typ = "ht-local+jwt"`, `Max-Age = 15_552_000` (180 days), `HttpOnly; Secure; SameSite=Lax`.
   - `POST` accepts `{ action: "register" | "login" | "logout", username?: string, password?: string, displayName?: string }`:
     - Normalize `username = raw.trim().toLowerCase().replace(/^@+/, "")`; validate `/^[a-z0-9_.-]{3,32}$/` and `!username.startsWith("guest")` -> canonical `profileId = "local_" + username`.
     - Validate `password` (`8..128` UTF-8 chars); hash with `node:crypto` `scryptSync` (`N=16384, r=8, p=1`, PHC string `$scrypt$...`) or verify existing `$argon2id$` / `$scrypt$` / `$pbkdf2` hash in constant time (`timingSafeEqual`).
     - On `register`: `INSERT INTO public.profiles (id, local_username, display_name, avatar_initials, account_type, auth_provider, password_hash, password_updated_at, last_synced_at) VALUES ($1, $2, $3, $4, 'household', 'local', $5, now(), now())` (`409` if `local_username` already taken).
     - On `login`: verify password (`401` on invalid, constant-time dummy hash when user missing to block username enumeration!), issue 180d `ht_local_session` cookie + JSON `{ ok: true, profile_id: profileId, username, display_name, local_token }` (for cross-origin GitHub Pages / mobile PWA sync!).
3. In `web/lib/server/profileStateService.ts`:
   - Allow `/api/profile/state/` (`GET` & `PUT`) to authenticate **either** a verified Google Principal (`account_type: "google"`) **or** a verified Local Account Principal (`account_type: "household"`, `id = "local_" + username`, verified via `ht_local_session` cookie or `Bearer <local_token>` + `X-Expected-Local-User: <username>` `409` mismatch guard!). Still hard-block `^guest[-_]`!
   - Add optional `displayName?: string` (`2..40` trimmed chars, control chars stripped) to `SanitizedProfileStatePayload`:
     - When present on `PUT /api/profile/state/`, execute:
       ```sql
       UPDATE public.profiles
       SET display_name = $2,
           avatar_initials = $3,
           custom_data = jsonb_set(COALESCE(custom_data, '{}'::jsonb), '{username_customized}', 'true'::jsonb),
           updated_at = now()
       WHERE id = $1
       ```
     - Update `ensureGoogleProfileRow()` `ON CONFLICT (id) DO UPDATE` so `display_name` is ONLY overwritten by Google OAuth when `COALESCE((public.profiles.custom_data->>'username_customized')::boolean, false) = false`!
   - Batch multi-table writes in `mergeCentralProfileState()` using `@neondatabase/serverless` `await sql.transaction([...])` (1 HTTP round-trip instead of 8!).
4. In `web/lib/profileStore.ts`:
   - Export `updateProfileDisplayName(profile: Profile, nextName: string): Profile` (trims to `2..40` chars, updates `name` and 1–2 char `initials`).
   - Export `importGuestIntoAccountWithReceipt(profiles: Profile[], guestId: string, targetId: string): { profiles: Profile[]; importedRatings: number; importedWatchlist: number; importedWatched: number; totalImported: number }`.

- [ ] **Step 1:** Run `python tools/neon_safe_migrate.py --audit neon/migrations/016_cineq_storage_local_accounts_and_catalog_ott.sql` -> verify exit `0`.
- [ ] **Step 2:** Write failing tests in `web/__tests__/localAccountSyncAndUsername.test.ts` covering `@username` register/login/wrong-password-401/cross-user-409, custom `display_name` surviving re-login (`username_customized: true`), and Guest->Google receipt counts.
- [ ] **Step 3:** Run Vitest -> confirm RED, implement code, re-run Vitest + `pytest tests/test_db_durability.py -q` -> confirm GREEN.

### Task 1.3: Unified Upstash Redis Rate Limiting, NLU/Rerank Caching & `/api/health/cache/` Probe (`S-3`)

**Files:**
- Modify: `web/lib/server/distributedStore.ts`
- Modify: `web/app/api/profile/state/route.ts`
- Modify: `web/app/api/auth/google-session/route.ts`
- Create: `web/app/api/health/cache/route.ts`
- Test: `web/__tests__/redisRateLimitAndCacheHealth.test.ts`

**Exact Specifications:**
1. In `web/lib/server/distributedStore.ts`:
   - Export `enforceDistributedRateLimit(headers: Headers, scope: string, maxRequests: number, windowMs: number, deps?: StoreDeps): Promise<{ allowed: boolean; count: number; retryAfterSec: number; tier: DistributedTier }>` using `getClientIp(headers)` + `distributedIncrementWindow(\`rl:${scope}:${ip}\`, windowMs, deps)`.
   - Export `getConfiguredCacheDiagnostics()` returning `{ upstashConfigured: boolean; neonConfigured: boolean }` (booleans only, **zero** URLs or tokens).
2. Replace `stateRateLimiter` in `web/app/api/profile/state/route.ts` and `bridgeRateLimiter` in `web/app/api/auth/google-session/route.ts` with `await enforceDistributedRateLimit(request.headers, "profile_state", 60, 60_000)` and `"google_session"`.
3. Create `web/app/api/health/cache/route.ts` (`GET`, rate-limited `30/60s`, CORS allowlisted, `Cache-Control: no-store`):
   - Runs a lightweight `distributedIncrementWindow("health:ping", 10_000)` probe, measures `latencyMs`, and returns `{ ok: true, activeTier, upstashConfigured, neonConfigured, geminiKeyCount: resolveRoleKeyList("interactive").length, nimKeyCount: getNimKeyCandidates().length, latencyMs }`.

- [ ] **Step 1:** Write failing test in `web/__tests__/redisRateLimitAndCacheHealth.test.ts` mocking Upstash `/pipeline` -> verify `tier === "redis"`, `429` + `Retry-After` on burst, Neon fallback when Redis times out, and zero secret exposure in `/api/health/cache/`.
- [ ] **Step 2:** Implement and verify GREEN.

### Task 1.4: Distributed Multi-Key Round-Robin Across Gemini Pool + NVIDIA NIM Pool (`web/` & `backend/`)

**Files:**
- Modify: `web/lib/server/geminiServer.ts`
- Modify: `web/lib/server/nimServer.ts`
- Modify: `web/lib/server/llmFailover.ts`
- Modify: `web/app/api/nlp/nlu/route.ts`
- Modify: `web/app/api/nlp/nlg/route.ts`
- Modify: `web/app/api/recs/decision-rerank/route.ts`
- Create: `backend/services/llm_router.py`
- Modify: `recsys_models/agentic_rag.py`
- Test: `web/__tests__/distributedRoundRobinLlmMesh.test.ts`
- Test: `tests/test_backend_llm_round_robin.py`

**Exact Specifications:**
1. In `web/lib/server/geminiServer.ts`:
   - Support `GEMINI_API_KEYS` (optional comma-separated list) merged + deduplicated with `GEMINI_API_KEY_1`, `GEMINI_API_KEY_2`, and `GEMINI_API_KEY`.
   - Export `nextDistributedRoundRobinOffset(poolKey: string, poolSize: number): Promise<number>`: when `poolSize <= 1` return `0`; otherwise call `distributedIncrementWindow(\`rr:${poolKey}\`, 86_400_000)` and return `(res.count - 1) % poolSize` (with crypto-seeded module counter fallback so cold starts distribute evenly!).
   - Update `withGeminiKeyFailover(role, fn, options)` to rotate starting from `(offset + i) % keyList.length` while skipping any key cooling in `ht:cd:gem:<sha256_16>`.
2. In `web/lib/server/nimServer.ts`:
   - Replace bare `nimCursor++` start index in `nimChatCompletion` with `await nextDistributedRoundRobinOffset("nim", candidates.length)` so concurrent Vercel cold starts rotate evenly across `NVIDIA_NIM_API_KEYS` / `NVIDIA_NIM_API_KEY`!
3. Extend `runWithProviderFailover` (+ L2 Redis JSON response cache `ht:j:cache:nlu:<hash>` `300s` and `ht:j:cache:rerank:<hash>` `600s`) to `/api/nlp/nlu/route.ts`, `/api/nlp/nlg/route.ts`, and `/api/recs/decision-rerank/route.ts` (adding response header `X-CineQ-LLM-Tier: cache | gemini | nim | deterministic`).
4. Create `backend/services/llm_router.py` mirroring the exact round-robin + SHA-256 cooldown + Gemini (`x-goog-api-key`) -> NVIDIA NIM (`Authorization: Bearer`) -> deterministic fallback in Python using `HybridCache` (`backend/cache.py`), and wire `recsys_models/agentic_rag.py` through it.

- [ ] **Step 1:** Write failing Vitest & Pytest tests proving even round-robin key rotation across 3 keys, automatic skip of `429`-cooled keys, instant NIM guided-JSON failover when all Gemini keys return `429`, and deterministic fallback when both fail.
- [ ] **Step 2:** Implement across TS and Python, run `npx --prefix web vitest run __tests__/distributedRoundRobinLlmMesh.test.ts` and `python -m pytest tests/test_backend_llm_round_robin.py -q` -> GREEN.

---

## Plan 2 (Wave 1B): Catalog OTT/Credits/Franchise Enrichment & Daily `00:00 IST` CI/CD

### Task 2.1: TMDB `belongs_to_collection`, Missing Credits Backfill, Verified IN OTT Links & OTT-Only `"Just Added"` vs `"Upcoming on OTT"`

**Files:**
- Modify: `generate_feed.py`
- Modify: `recommender.py`
- Modify: `tools/export_web_catalog.py`
- Modify: `backend/seed_catalog.py`
- Modify: `web/lib/types.ts`
- Test: `tests/test_catalog_ott_franchise_and_upcoming.py`

**Exact Specifications:**
1. **TMDB Collection & Credits Extraction (`generate_feed.py` & `tools/export_web_catalog.py`):**
   - Extract `belongs_to_collection` from TMDB movie detail payloads into `collection_id: int | None` and `collection_name: str | None`.
   - Backfill empty `director` or `cast` fields (like *Dune: Part Three* `1170608`) from TMDB `credits` (`crew` job == `"Director"`, top 6 `cast` names).
   - Track `ott_first_seen_at` (`YYYY-MM-DD`) in `.catalog_cache.json` the first day a movie gains at least one verified Indian OTT provider (`watch/providers` `results.IN` or verified `platforms` entry in `INDIAN_OTT_KEYS`).
   - Export `is_ott_available: bool` (`len(platforms) > 0`), `ott_first_seen_at`, `collection_id`, and `collection_name` in `catalog.json`, `catalog-{te,hi,en}.json`, and `backend/seed_catalog.py`.
2. **Strict Separation of `"Just Added"` vs `"Upcoming on OTT"` (`tools/export_web_catalog.py` & `recommender.py`):**
   - `meta["new_arrivals"]`: **ONLY** movies where `is_released == True` AND `len(platforms) > 0` (live on Indian OTT!), sorted by `(ott_first_seen_at or release_date) DESC, bayesian_quality DESC`. **Zero theatrical-only movies allowed!**
   - `meta["upcoming_ott"]`: Movies where `len(platforms) == 0` (in theaters or upcoming digital release, `year >= current_year - 1`), sorted by `release_date DESC, popularity DESC` (capped at `30`), so users can pre-add them to their Watchlist at the bottom of Home.
   - Add `upcoming_ott?: number[]`, `active_ist_festival?: { key: string; label: string; is_devotional: boolean; eligible_langs: string[] } | null` to `CatalogMeta` in `web/lib/types.ts`, and `collection_id?: number | null`, `collection_name?: string | null`, `ott_first_seen_at?: string | null`, `is_ott_available?: boolean` to `Movie`.

- [ ] **Step 1:** Write `tests/test_catalog_ott_franchise_and_upcoming.py` asserting *Dune: Part Three* (`platforms: []`) is excluded from `new_arrivals` and included in `upcoming_ott`, `collection_id` exports cleanly, and `new_arrivals` has `0` items with empty `platforms`.
- [ ] **Step 2:** Run pytest -> RED, implement pipeline + re-export `web/public/data/*.json`, run `pytest tests/test_catalog_ott_franchise_and_upcoming.py tests/test_web_catalog_export.py -q` -> GREEN.

### Task 2.2: Daily `00:00 IST` CI/CD — Auto `te`/`hi` Festival & Devotional Rotation, 20 Daily Taste Picks & Neon Cache Janitor

**Files:**
- Create: `tools/daily_taste_picks.py`
- Modify: `web/lib/tasteEngine.ts`
- Modify: `.github/workflows/weekly-update.yml`
- Test: `tests/test_daily_cicd_festivals_and_20_picks.py`

**Exact Specifications:**
1. Set `export const DAILY_TASTE_PICKS_COUNT = 20;` in `web/lib/tasteEngine.ts` (ensuring `selectTasteHomePicks` returns `20` diverse daily picks incorporating newly added OTT releases via freshness boost).
2. Create `tools/daily_taste_picks.py`:
   - Computes active IST date (`Asia/Kolkata`), resolves active festive/devotional window (including Maha Shivaratri, Sri Rama Navami, Hanuman Jayanti, Vinayaka Chavithi, Navratri/Dussehra, Karthika Masam, Sankranti, Ugadi, Holi, Diwali, Eid, Christmas) stamped into `web/public/data/meta.json` (`eligible_langs: ["te", "hi"]`).
   - When `DATABASE_URL` is set:
     1. Upserts latest `catalog_movies` (`collection_id`, `collection_name`, `ott_first_seen_at`, `is_ott_available`, `platforms`, `audio_languages`).
     2. Recomputes **20 daily picks** per active profile in `public.profile_recommendations` (`surface = 'home'`, `rank = 1..20`) factoring in each profile's ratings/likes/dislikes/watchlist and newly arrived OTT movies (`ott_first_seen_at >= today - 21d`).
     3. Calls `SELECT public.ht_prune_expired_ephemeral_state();` to clean expired Neon L2 rows.
3. Wire `python tools/daily_taste_picks.py` into `.github/workflows/weekly-update.yml` (`cron: "30 18 * * *"` = `00:00 IST` daily) and trigger `deploy-pages.yml` automatically after committing updated `web/public/data/*.json`.

- [ ] **Step 1:** Write `tests/test_daily_cicd_festivals_and_20_picks.py` verifying 20 daily picks, devotional festival detection on Shivaratri/Vinayaka Chavithi/Dussehra (`eligible_langs == ["te", "hi"]`), and new-OTT arrival inclusion.
- [ ] **Step 2:** Implement & run pytest -> GREEN.

### Task 2.3: Pin All 7 Remaining GitHub Workflows to Verified 40-Hex Commit SHAs (`S-4`)

**Files:**
- Modify: `.github/workflows/weekly-update.yml`, `ci.yml`, `deploy-pages.yml`, `ui-tests.yml`, `backend-ci-deploy.yml`, `pages-smoke.yml`, `_python-tests.yml`
- Test: `tests/test_workflow_sha_pins.py`

- [ ] **Step 1:** Write `tests/test_workflow_sha_pins.py` asserting every external `uses: owner/repo@...` in `.github/workflows/*.yml` uses a 40-char lowercase hex SHA.
- [ ] **Step 2:** Pin all tags to verified 40-hex SHAs (`actions/checkout`, `actions/setup-python`, `actions/setup-node`, `actions/cache`, `actions/upload-pages-artifact`, `actions/deploy-pages`, etc.) and run `pytest tests/test_workflow_sha_pins.py -q` -> GREEN.

---

## Plan 3 (Wave 2A): `CineQ` Rebrand & Luxury Logo, Mood/Genre Color Home, Single OTT Button, Laptop/Phone `en`/`hi` Fallback & Plain Search Fix

### Task 3.1: `CineQ` Brand Completion, Bespoke Luxury `CQ` SVG/PNG Icon Suite & Surgical Plain Search Box Fix

**Files:**
- Modify: `web/public/logo.svg`
- Create: `tools/generate_cineq_icons.py`
- Modify: `web/components/TopNavBar.tsx`
- Modify: `web/components/SidebarNav.tsx`
- Modify: `web/components/PairPhoneModal.tsx`
- Modify: `web/app/not-found.tsx`
- Modify: `web/app/error.tsx`
- Modify: `web/components/AppleSearchView.tsx`
- Modify: `web/app/globals.css`
- Test: `web/__tests__/cineqBrandAndPlainSearch.test.ts`

**Exact Specifications:**
1. **Bespoke Luxury `CineQ` Emblem (`web/public/logo.svg` + `tools/generate_cineq_icons.py`):**
   - Design a custom 64×64 vector emblem: deep obsidian squircle (`#0B0B0F`, `rx="15"`), subtle champagne-gold (`#E5C158` -> `#B8892D`) 1.5px inner bezel, precision cinema-lens **`C`** arc (`stroke-width="6.5"`, brushed ivory-gold gradient) with an integrated jewel-crimson (`#E50914`) aperture prism forming the signature **`Q`** tail.
   - Run `python tools/generate_cineq_icons.py` to write crisp anti-aliased `web/public/pwa-192x192.png`, `web/public/pwa-512x512.png`, `web/public/pwa-maskable-512x512.png`, `web/public/apple-touch-icon.png`, and `web/public/favicon.ico`.
2. **Complete `CineQ` Brand Text Sync:**
   - Replace `"Home Theatre"` in `TopNavBar.tsx` (lines 162 & 283), `not-found.tsx`, `error.tsx`, `PairPhoneModal.tsx`, and `remote/page.tsx` with **`CineQ`** (`Cine<span className="text-[#E50914]">Q</span>`).
3. **Surgical Plain Search Box Fix (TOUCH NOTHING ELSE IN SEARCH):**
   - In `web/app/globals.css`, add unlayered rules (above/after `:focus-visible`) targeting `#ht-apple-search-input`:
     ```css
     #ht-apple-search-input,
     #ht-apple-search-input:focus,
     #ht-apple-search-input:focus-visible {
       outline: none !important;
       box-shadow: none !important;
       border-color: transparent !important;
     }
     #ht-apple-search-input::-webkit-search-cancel-button,
     #ht-apple-search-input::-webkit-search-decoration {
       -webkit-appearance: none;
       appearance: none;
       display: none;
     }
     ```
   - In `web/components/AppleSearchView.tsx` (`<form>` wrapper around `#ht-apple-search-input`, line ~318 ONLY): ensure plain neutral border `border-white/[0.12] bg-[#161618] focus-within:border-white/25` with zero orange/red focus ring or shadow glow. **Do not modify any other element in `AppleSearchView.tsx`.**

- [ ] **Step 1:** Write `web/__tests__/cineqBrandAndPlainSearch.test.ts` verifying `"CineQ"` in `TopNavBar`, valid SVG/PNG icons, and plain `#ht-apple-search-input` focus rule in `globals.css`.
- [ ] **Step 2:** Implement and run Vitest -> GREEN.

### Task 3.2: Mood & Genre Color-Coded Home Shelves (Netflix Sad/Mood Taxonomy), Taste-Ranked Dubs, `8`-Card Cap + Universal `"View All"` & Home Card Cleanup

**Files:**
- Modify: `web/lib/categoryRails.ts`
- Modify: `web/lib/seasonalCalendar.ts`
- Modify: `web/lib/festivalCatalog.ts`
- Modify: `web/components/MovieRail.tsx`
- Create: `web/components/GenreShowcaseModal.tsx`
- Modify: `web/components/MovieCard.tsx`
- Test: `web/__tests__/moodColorRailsAndViewAll.test.ts`

**Exact Specifications:**
1. **Color-Coded Mood & Genre Taxonomy (`web/lib/categoryRails.ts`):**
   - Add `accentColor: string` and `moodChipLabel: string` to `CategoryRailSpec` and `ComputedCategoryRail`:
     - `comedy` (*"Laugh-Out-Loud Comedy"*): `#F5C518` (Warm Yellow)
     - `sad_emotional` (*"Cry It Out & Moving Stories"* — Netflix emotional catharsis approach: poignant dramas, tearjerkers, heartfelt loss/healing, excluding slasher horror): `#60A5FA` (Slate-Blue)
     - `tired_brain` (*"Tired Brain? I Got Your Easy Watch"* — effortless, comforting, `< 135m` or breezy pacing, zero heavy trauma/gore): `#34D399` (Mint-Emerald)
     - `plot_thrillers` (*"Edge-of-Seat Plot Thrillers"*): `#F97316` (Electric Amber)
     - `action` (*"High-Octane Action & Mass"*): `#EF4444` (Cinema Crimson)
     - `scifi_mystery` (*"Mind-Bending Sci-Fi & Mystery"*): `#A855F7` (Deep Violet)
     - `romance` (*"Heartfelt Romance"*): `#FB7185` (Soft Rose)
     - `family_feelgood` (*"Feel-Good & Together Tonight"*): `#2DD4BF` (Warm Teal)
   - Ensure accurate cross-language (`te`, `hi`, `en`, `all`) genre/mood predicates so every shelf contains relevant movies in all 3 languages.
2. **Taste-Filtered Dubbed Recommendations (`rankDubbedMoviesForTaste`):**
   - In `web/lib/categoryRails.ts`, export `rankDubbedMoviesForTaste(dubs: Movie[], tasteModel: TasteModel, limit = 16): Movie[]`:
     - Filters out disliked/low-rated genres & directors; scores each dubbed movie by `tasteHomeScore(movie, tasteModel)` + `bayesian_quality`; when the user has taste signals, keeps only dubbed movies with positive taste affinity (falling back to top-8 highest-credibility dubs on cold start) instead of dumping all 45+ dubbed movies indiscriminately!
3. **Initial Cap (`8`) + Universal `"View All"` (`MovieRail.tsx` + `GenreShowcaseModal.tsx`):**
   - Update `MovieRail` prop `initialVisibleCount?: number` (default `8` on Home rails).
   - Always render a **`"View All"`** button (`data-view-all-rail={railId}`, styled with the rail's `accentColor` dot/pill) on every Home genre/mood shelf whenever `movies.length > initialVisibleCount` (and an optional `"View All"` end-card inside the horizontal scroller).
   - Clicking `"View All"` opens `GenreShowcaseModal` displaying **all** matching movies for the active language(s) + genre/mood in a responsive virtualized-ready poster grid with instant language/OTT sub-filters.
4. **Automatic `te`/`hi`-Only Festival Gate (`seasonalCalendar.ts` & `festivalCatalog.ts`):**
   - Export `isFestivalEligibleLanguage(activeLang: string): boolean` returning `activeLang === "te" || activeLang === "hi"`. Return `null` / `[]` immediately when `activeLang === "en"`.
5. **Home Card Cleanup (`MovieCard.tsx`):**
   - Pass `onDismiss={undefined}` on all Home page shelves so **zero `"Not Interested"` (`×`) buttons appear on Home**.
   - Upgrade `onQuickToggleWatchlist` button on `MovieCard.tsx` into an elegant glassmorphic pill/circle (`min-h-[40px] min-w-[40px] sm:h-9 sm:w-9`, touch hit-area `44x44px` via `-m-1 p-1`, `bg-black/72 backdrop-blur-md ring-1 ring-white/25`, crisp SVG bookmark-plus icon morphing smoothly into emerald/gold `✓` when `inWatchlist === true`, visible on mobile touch cards at subtle rest opacity `0.92` without blocking poster art!).

- [ ] **Step 1:** Write `web/__tests__/moodColorRailsAndViewAll.test.ts` testing color codes (`#F5C518` Comedy, `#60A5FA` Sad, `#34D399` Tired Brain), `8`-card initial slice + `"View All"` on every genre/mood rail, `te`/`hi`-only festivals (`en` returns empty), taste-filtered dubs, and absence of `"Not Interested"` on Home cards.
- [ ] **Step 2:** Implement and run Vitest -> GREEN.

### Task 3.3: Single `"OTT Platforms"` Button + OTT Recommendations + Laptop/Phone-Only `en`/`hi` `yuppow.app` Fallback

**Files:**
- Create: `web/components/OttPlatformPickerModal.tsx`
- Modify: `web/lib/ottPlatforms.ts`
- Modify: `web/lib/outlierDetector.ts`
- Test: `web/__tests__/singleOttSelectorAndFallback.test.ts`

**Exact Specifications:**
1. **`OttPlatformPickerModal.tsx`:**
   - Triggered by **one** `"OTT Platforms"` button (`#ht-ott-selector-btn`) on the Home filter bar (replacing the row of individual pinned OTT chips).
   - Displays:
     - `"All OTT Platforms"` reset row
     - **"Recommended for Your Taste"** section at top (highlighting *Amazon Prime Video*, *JioHotstar*, *Netflix*, *aha*, etc. with match count & reason from `recommendOttPlatforms()`)
     - Full grid of available OTT platforms with logos & live movie counts for the active language.
   - Renders as a thumb-friendly bottom sheet on mobile (`< 640px`) and a sleek anchored dialog on laptop/TV.
2. **Verified Language + OTT Action Resolution & Laptop/Phone-Only `en`/`hi` Fallback (`web/lib/ottPlatforms.ts`):**
   - Enhance `resolveMovieOttActions(movie, activeLang)` so platforms verified for the selected audio/original language rank first, and unverified generic search links never masquerade as direct stream links.
   - Export `ExternalFallbackAction = { url: string; label: string; providerName: string; langCode: "en" | "hi" }`.
   - Export `resolveExternalFallbackAction(opts: { movie: Movie; availableInIndia: boolean; isTv: boolean; userLacksOttAccess?: boolean }): ExternalFallbackAction | null`:
     - **Rule 1 (TV Hard Block):** `if (opts.isTv) return null;` (NEVER on TV!).
     - **Rule 2 (Language Hard Block):** Compute `orig = (opts.movie.original_language || opts.movie.lang_code || "").trim().toLowerCase()`. `if (orig !== "en" && orig !== "hi") return null;` (NEVER on `te`, `ta`, `ml`, `kn`!).
     - **Rule 3 (Availability / No-Access Gate):** `if (opts.availableInIndia && !opts.userLacksOttAccess) return null;`
     - Construct clean HTTPS URL using `base = (process.env.NEXT_PUBLIC_EXTERNAL_FALLBACK_BASE_URL || "https://yuppow.app").replace(/\/+$/, "")` with encoded title, year, and language (`${base}/?s=${encodeURIComponent(\`${opts.movie.title} ${opts.movie.year || ""}\`.trim())}&lang=${orig}`), validated via `isSafeHttpsUrl`.

- [ ] **Step 1:** Write `web/__tests__/singleOttSelectorAndFallback.test.ts` testing all combinations:
  - `isTv: true` + `en` unavailable -> `null`
  - `isTv: false` + `te` unavailable -> `null`
  - `isTv: false` + `en` available + `userLacksOttAccess: false` -> `null`
  - `isTv: false` + `en` unavailable -> valid `https://yuppow.app/...` action
  - `isTv: false` + `hi` available + `userLacksOttAccess: true` -> valid `https://yuppow.app/...` action.
- [ ] **Step 2:** Implement and run Vitest -> GREEN.

---

## Plan 4 (Wave 2B): 6-Dimension Similar Engine, Movies-Only `"Same Franchise"`, Shared Movie Micro-Interaction & 7-Platform/Instagram Share

### Task 4.1: Calibrated 6-Dimension `"Similar"` Engine (Fixing *The Batman*) Across `SimilarPodiumView` & `MovieDetailModal`

**Files:**
- Modify: `web/lib/similarMovies.ts`
- Modify: `web/components/SimilarPodiumView.tsx`
- Modify: `web/components/MovieDetailModal.tsx`
- Test: `web/__tests__/similarSixDimensionsAndBatman.test.ts`

**Exact Specifications:**
1. Expand `SimilarMatchMode` in `web/lib/similarMovies.ts`:
   `export type SimilarMatchMode = "all" | "franchise" | "genre" | "cast" | "director" | "vibe" | "era" | "timeline";`
2. Implement exact 6-dimension scoring in `rankSimilarMovies(anchor, catalog, mode, options)`:
   - **Dimension 1 — `genre` (Weighted Primary + Subgenre Coherence + Medium Guard):**
     - Primary genre match (`anchor.genres[0]`) carries `2.0x` weight; secondary genres `1.2x`.
     - **Medium & Tone Guard (Fixes *The Batman*):** If `anchor` is live-action (`!anchorGenres.has("animation")`) and dark/crime/thriller (`crime`, `thriller`, `mystery`, `horror`), penalize `Animation` / `Family` candidates by `-12.0` in `"all"`, `"genre"`, and `"vibe"` modes (unless in explicit `"franchise"` mode).
   - **Dimension 2 — `cast` (Verified Billing-Weighted Actor Overlap):**
     - Parse normalized actor names; lead actor overlap (`index 0..1`) scores `+6.5`, supporting (`index 2..7`) scores `+4.0`. In `mode === "cast"`, require `sharedCast.length >= 1`.
   - **Dimension 3 — `director` (Exact Filmmaker Match):**
     - Normalized director match scores `+7.5`. In `mode === "director"`, require `sharedDirs.length >= 1`.
   - **Dimension 4 — `vibe` (Mood + Dark/Light Polarity + Overview/Keyword Tone):**
     - Classify tonal polarity (`dark_noir_gritty` vs `warm_light_comedy` vs `epic_spectacle` vs `emotional_catharsis`) from `moods`, `genres`, `keywords`, and `overview`. Matching polarity adds `+3.5`; opposite polarity (e.g. slapstick rom-com vs *The Batman*) subtracts `-8.0`!
   - **Dimension 5 — `era` (Same Decade & Cinema Era):**
     - Same decade (`Math.floor(year / 10) === Math.floor(anchorYear / 10)`, e.g. `2020s`, `2010s`, `2000s`) + language affinity. In `mode === "era"`, require same decade & `yearGap <= 6`.
   - **Dimension 6 — `timeline` (Tight Release Timeline `<= 2 yrs` OR Shared Story Period/Timeline):**
     - Matches `|movieYear - anchorYear| <= 2` OR shared narrative timeline markers (`period`, `historical`, `mythological`, `1980s`, `1990s`, `world war`, `dystopian`, `cyberpunk`, `medieval`).
3. **Replace Naive `MovieDetailModal` Loop:**
   - Delete lines `103–128` in `web/components/MovieDetailModal.tsx` and replace with `rankSimilarMovies(movie, allMovies, modalSimilarTab, { excludedIds }, 10)` with compact filter pills (`All`, `Same Franchise` [when applicable], `Genre`, `Cast`, `Director`, `Vibe`, `Era`, `Timeline`) right inside the modal's Similar section too!

- [ ] **Step 1:** Write `web/__tests__/similarSixDimensionsAndBatman.test.ts` loading real `web/public/data/catalog.json` and asserting:
  - For `The Batman` (`414906`), top 5 `"all"` matches include *The Dark Knight* / *Batman Begins* / dark crime-thrillers, with **zero** family/kids animation misfires, and every mode (`genre`, `cast`, `director`, `vibe`, `era`, `timeline`) returns 100% attribute-accurate matches with truthful `reason` badges.
- [ ] **Step 2:** Implement & run Vitest -> GREEN.

### Task 4.2: Automatic `"Same Franchise"` Feature (Strictly Movies Only)

**Files:**
- Create: `web/lib/franchiseGraph.ts`
- Modify: `web/lib/similarMovies.ts`
- Modify: `web/components/SimilarPodiumView.tsx`
- Modify: `web/components/MovieDetailModal.tsx`
- Test: `web/__tests__/franchiseGraphMoviesOnly.test.ts`

**Exact Specifications:**
1. In `web/lib/franchiseGraph.ts`:
   - Export `resolveMovieFranchise(movie: Movie, catalog: Movie[]): { franchiseKey: string; franchiseLabel: string; movies: Movie[] } | null`:
     - **Hard Movie-Only Gate:** `if ((movie.media_type || "movie").toLowerCase() !== "movie") return null;`
     - **Tier 1 (Exact TMDB Collection):** Match `m.collection_id === movie.collection_id` when `movie.collection_id` is a positive integer.
     - **Tier 2 (Curated Multi-Collection Cinematic Universe & Franchise Graph):** Maps multi-reboot / shared-universe franchises using word-boundary title/character/director/collection signatures:
       - `dc_universe` (*DC & Batman Universe*: Batman, Dark Knight, Joker, Zack Snyder's Justice League, Man of Steel, Wonder Woman, Aquaman, Suicide Squad, Flash, Blue Beetle, Shazam, Black Adam)
       - `marvel_mcu` (*Marvel / MCU & Spider-Verse*: Avengers, Iron Man, Captain America, Thor, Guardians of the Galaxy, Black Panther, Doctor Strange, Deadpool, Wolverine, Spider-Man, Venom, Shang-Chi, Eternals, Ant-Man)
       - `dune` (*Dune Saga*: Dune, Dune: Part Two, Dune: Part Three)
       - `kingsman` (*Kingsman Franchise*: Kingsman: The Secret Service, The Golden Circle, The King's Man, Argylle)
       - `john_wick` (*John Wick Universe*), `mission_impossible`, `fast_furious`, `james_bond`, `avatar`, `planet_of_the_apes`, `mad_max`, `harry_potter`, `lotr`, `matrix`
       - **Indian Franchises:** `baahubali` (*Baahubali 1 & 2*), `kgf` (*K.G.F Chapter 1 & 2*), `pushpa` (*Pushpa 1 & 2*), `hit_universe` (*HIT: The First/Second/Third Case*), `lcu` (*Kaithi, Vikram, Leo*), `yrf_spy` (*Ek Tha Tiger, Tiger Zinda Hai, Tiger 3, War, Pathaan*), `cop_universe` (*Singham, Simmba, Sooryavanshi*), `maddock_horror` (*Stree, Stree 2, Bhediya, Munjya*), `drishyam` (*Drishyam 1 & 2*), `hera_pheri`, `dhoom`, `don`, `gabbar_singh`, `kick`, `arya`, `karthikeya`.
     - Filter out `movie.id` itself and non-movie entries; if `peers.length === 0`, return `null`. Sort chronologically by `Number(m.year)`.
2. Render the automatic **`"Same Franchise"`** button (`#ht-same-franchise-btn`) in `MovieDetailModal` and `SimilarPodiumView` **only when `resolveMovieFranchise(movie, catalog) !== null`**.

- [ ] **Step 1:** Write `web/__tests__/franchiseGraphMoviesOnly.test.ts` testing *The Batman* -> DC/Batman peers, *Dune* -> *Dune: Part Two*, *Kingsman*, *Marvel*, *Baahubali*, standalone movie -> `null`, and any `media_type: "tv"` item -> `null`.
- [ ] **Step 2:** Implement and run Vitest -> GREEN.

### Task 4.3: Shared Movie Link Attribution Micro-Interaction (`S-2` Hardened) & 7-Platform / Instagram Direct Share

**Files:**
- Modify: `web/lib/movieShareLink.ts`
- Modify: `web/components/RecommendedMoviePrompt.tsx`
- Modify: `web/lib/shareMatcher.ts`
- Modify: `web/lib/server/sharedLinkResolver.ts`
- Modify: `web/app/share/page.tsx`
- Test: `web/__tests__/movieShareMicroInteractionAndInstagram.test.ts`

**Exact Specifications:**
1. **Domain-Locked `?rec=` Security (`S-2` in `web/lib/movieShareLink.ts`):**
   - `isTrustedTmdbImageUrl(url)`: allow **ONLY** `https://image.tmdb.org/t/p/` URLs for `poster_url` and `backdrop_url` inside parsed `?rec=` payloads; strip any non-TMDB URL to `undefined`.
   - When `id` exists in `activeCatalog`, always hydrate canonical `movie` metadata and verified OTT `actions` from `activeCatalog` (ignoring untrusted URL fields in `?rec=`).
2. **Exact Shared Movie Attribution & Watchlist Micro-Interaction (`RecommendedMoviePrompt.tsx`):**
   - Display movie name prominently + exact attribution banner:
     `The ${sender} user sent you a ${movie.title} movie to suit your taste` (adapting `"series"` only if `media_type === "tv"`).
   - Dedicated interactive micro-interaction prompt box (`#ht-rec-watchlist-microcard`) asking:
     `Shall we add the movie to the watchlist? It was recommended by the ${sender} user.`
   - Primary CTA button (`#ht-rec-accept-watchlist-btn`) triggers a tactile spring scale + emerald checkmark morph + shimmer ring (`"Added to your Watchlist · Recommended by ${sender}"`) and syncs immediately!
3. **7-Platform & Instagram Direct Share Accuracy (`shareMatcher.ts`, `sharedLinkResolver.ts`, `web/app/share/page.tsx`):**
   - Handle Android Instagram Share Sheet intents where Instagram puts the Reel URL inside `text` (`?text=Watch+this+reel+https://www.instagram.com/reel/ABC123/?igsh=...`) with empty `url`, `/share/reel/`, `/share/p/`, Threads `/post/`, YouTube Shorts, X/Twitter `/i/status/`, Facebook `/share/r/`, TikTok `/t/`, and Reddit `/s/` shortlinks.
   - Extract movie clues from hashtags (`#pushpa2`, `#thebatman`, `#kalki2898ad`), audio track titles (`"Original audio - Movie Name"`), multi-script Indic titles (`\p{L}\p{M}\p{N}`), and oEmbed/Vision fallback via the Round-Robin Gemini -> NIM mesh.

- [ ] **Step 1:** Write `web/__tests__/movieShareMicroInteractionAndInstagram.test.ts` verifying exact copy, micro-interaction Watchlist state transition, rejection of `https://evil.example/pixel.png` in `?rec=`, and Instagram `text`-only share target resolution.
- [ ] **Step 2:** Implement & run `npx --prefix web vitest run __tests__/movieShareMicroInteractionAndInstagram.test.ts __tests__/shareAdversarial50Benchmark.test.ts` -> GREEN.

---

## Plan 5 (Wave 3): Phone-First Mobile UI/UX Polish, Page Integration, TV QR/Mic NLU Guide & SEO/Shortcuts

### Task 5.1: Phone-First Mobile UI/UX Overhaul (`360–430px`) & Main Page Integration

**Files:**
- Modify: `web/app/page.tsx`
- Modify: `web/components/MobileBottomNav.tsx`
- Modify: `web/components/MobileFilterSheet.tsx`
- Modify: `web/components/PlusProfileModal.tsx`
- Modify: `web/components/ProfileGate.tsx`
- Modify: `web/app/globals.css`
- Test: `web/__tests__/mobileUiPolishAndHomeIntegration.test.ts`

**Exact Specifications:**
1. **Home Page Browse Strip (`web/app/page.tsx`):**
   - Replace multiple pinned OTT buttons with **one** `#ht-ott-selector-btn` (`"OTT Platforms"`, showing active OTT logo/label when filtered) opening `OttPlatformPickerModal`.
   - Style **`"Surprise Me"`** (`#ht-surprise-me-btn`) with a high-visibility luxury champagne-gold & crimson shimmer treatment (`border-[#F5C518]/65 bg-gradient-to-r from-[#2B200E] via-[#27121B] to-[#1B1429] text-[#FDE68A] shadow-[0_0_18px_rgba(245,197,24,0.18)]`) + sparkle/dice SVG icon.
   - Delete manual `selectedFestivalTab` `tablist`; render automatic Festival shelf **only when `activeLang === "te" || activeLang === "hi"`**.
   - Render **`"Just Added"`** using OTT-verified `newArrivals` (`platforms.length > 0`), and render **`"Upcoming on OTT"`** (`#section-upcoming_ott`) **at the bottom of Home** for `upcomingOttMovies` (`platforms.length === 0`) with `"+ Watchlist for OTT"`.
   - Pass `onDismissMovie={undefined}` to all Home shelves (`MovieRail`, `TasteHomeShelf`, `MuseDiscoveries`) so `"Not Interested"` never appears on Home.
   - Pass `isTv={deviceProfile.isTv}` into `MovieDetailModal` so `https://yuppow.app/` fallback renders **only on laptops & phones (`!deviceProfile.isTv`) for `en` & `hi` movies**.
2. **Phone Ergonomics (`360x800`, `390x844`, `412x915`):**
   - All interactive controls on mobile enforce `min-h-[44px] min-w-[44px]`, `touch-action: manipulation`, safe-area bottom clearance `pb-[calc(76px+env(safe-area-inset-bottom))]`, zero horizontal overflow (`overflow-x: clip` on main stage), smooth momentum horizontal rails (`-webkit-overflow-scrolling: touch`), and thumb-reachable sticky bottom-sheet CTAs.
   - Add mobile **"Direct Share from Instagram"** card in `My List` / `/share/`:
     - Android: 1-tap PWA install trigger (`beforeinstallprompt`) explaining *"Install CineQ once so CineQ appears directly inside Instagram's Share menu."*
     - iOS: 1-tap *"Add 'Send to CineQ' to iPhone Share Sheet"* Apple Shortcut setup + 1-tap *"Paste copied Instagram link"* button.
3. **Account Management (`PlusProfileModal.tsx` & `ProfileGate.tsx`):**
   - Add **Change Username** form (`#ht-edit-username-input` + `"Save Username"`, `2..40` chars, updates local state + `PUT /api/profile/state/` `displayName`).
   - Add **Guest -> Google Data Transfer** card showing exact item count & post-import receipt toast.
   - Add **Cross-Browser Local Account (`@username` + password)** sign-in / create flow on `ProfileGate` & `PlusProfileModal` so users switching between Safari, Chrome, Brave, and PWA on the same device retain 100% of their local account data.

- [ ] **Step 1:** Write `web/__tests__/mobileUiPolishAndHomeIntegration.test.ts` verifying Home integration invariants.
- [ ] **Step 2:** Wire all components cleanly, run `npm --prefix web run typecheck` (`0` errors) and `npm --prefix web test` (`100%` pass).

### Task 5.2: TV GitHub Pages QR Google Login + Phone Microphone App Recommendation & Gemini/NIM NLU Steps

**Files:**
- Modify: `web/components/PairPhoneModal.tsx`
- Modify: `web/app/remote/page.tsx`
- Test: `web/__tests__/tvMicAndQrCompanion.test.ts`

**Exact Specifications:**
- In `PairPhoneModal.tsx` (accessible from TV header & ProfileGate on `https://anjanikumarkarlapati.github.io/home-theatre-ai/`):
  1. **Tab 1 — Sign in with Google via QR:** 6-char CSPRNG code + QR opening `/remote/?mode=tv-login&code=XXXXXX` -> instant Neon library sync on TV.
  2. **Tab 2 — Connect Phone Microphone & Voice NLU:**
     - **Option A (Instant — Zero App Install):** Scan QR to open **CineQ Phone Mic (`/remote/?room=XXXXXX`)** in any phone browser; tap the mic and speak naturally (e.g., *"Feel-good Telugu comedy under 2 hours on Prime"* or *"Dark thriller like The Batman"*), routed through the Gemini/NIM NLU pipeline (`/api/nlp/nlu/`).
     - **Option B (System-Wide Recommended App — Official Google TV App):** Clear 3-step visual instructions to install & pair the official **Google TV** app (Android Play Store / iOS App Store):
       1. *Connect your phone and Smart TV to the same Wi-Fi network.*
       2. *Open the **Google TV** app -> tap **TV Remote** (bottom-right) -> select your TV and enter the 6-digit pairing code.*
       3. *Focus Search on CineQ and tap the **Microphone** button in the Google TV remote (or use CineQ's QR Phone Mic above for direct AI mood/plot NLU).*

- [ ] **Step 1:** Write `web/__tests__/tvMicAndQrCompanion.test.ts` asserting QR URLs contain zero secrets, NLU voice payloads dispatch cleanly, and the 3-step Google TV app guide renders.
- [ ] **Step 2:** Implement & run Vitest -> GREEN.

### Task 5.3: PWA App Shortcuts, `sitemap.ts`, `robots.ts` & XSS-Safe Schema.org JSON-LD SEO

**Files:**
- Modify: `web/app/manifest.ts`
- Create: `web/app/sitemap.ts`
- Create: `web/app/robots.ts`
- Modify: `web/app/layout.tsx`
- Test: `web/__tests__/seoAndManifestShortcuts.test.ts`

**Exact Specifications:**
1. In `web/app/manifest.ts` (`export const dynamic = "force-static"`):
   - Keep `name: "CineQ"`, `short_name: "CineQ"`, `share_target` (`action: "${prefix}/share/"`, `method: "GET"`, `params: { title: "title", text: "text", url: "url" }`), and add `shortcuts`:
     - `Surprise Me` (`url: "${prefix}/?action=surprise"`)
     - `Voice Search` (`url: "${prefix}/?dest=search&voice=1"`)
     - `Share Reel to Watchlist` (`url: "${prefix}/share/"`)
     - `My Watchlist` (`url: "${prefix}/?dest=list"`)
2. Create `web/app/sitemap.ts` and `web/app/robots.ts` with `export const dynamic = "force-static"` (required so `HT_STATIC_EXPORT=1` succeeds!).
3. In `web/app/layout.tsx`: add canonical OpenGraph + Twitter Card metadata for **CineQ** and render Schema.org `WebApplication` JSON-LD with `.replace(/</g, "\\u003c")` XSS escaping.
4. Handle `?action=surprise`, `?dest=search|similar|list`, and `?voice=1` URL query params on mount in `web/app/page.tsx`.

- [ ] **Step 1:** Write `web/__tests__/seoAndManifestShortcuts.test.ts` verifying manifest shortcuts, `share_target`, sitemap, robots, and `\u003c`-escaped JSON-LD.
- [ ] **Step 2:** Implement and verify BOTH `npm --prefix web run build` AND `HT_STATIC_EXPORT=1` static export exit `0`!

---

## Plan 6 (Wave 4): `cineq-release-gate` TDD Skill, CodeRabbit Review, Full Playwright Verification & Multi-Service Production Rollout

### Task 6.1: Author `cineq-release-gate` Skill via `/writing-skills` TDD

**Files:**
- Create: `C:\Users\anjan\.agents\skills\cineq-release-gate\SKILL.md`

- [ ] **Step 1 (RED -> GREEN -> REFACTOR):** Document baseline failure modes, write `C:\Users\anjan\.agents\skills\cineq-release-gate\SKILL.md` encoding all 10 CineQ binary release gates (cross-user `409` bleed check, `display_name` Neon column invariant, `HT_STATIC_EXPORT=1` API restoration, `!isTv && (en|hi)` fallback lock, OTT-only `Just Added`, `te|hi`-only festivals, Movies-only `Same Franchise`, plain Search box, Redis `/api/health/cache/`, 40-hex workflow SHAs), and verify compliance.

### Task 6.2: Complete Unit, Security, Build & 4-Viewport Chromium Playwright Verification Suite

**Files:**
- Create: `tests/test_cineq_e2e_mobile_tv_security.py`

- [ ] **Step 1:** Run `npm --prefix web run typecheck` (`0` errors) and `npm --prefix web test` (`100%` pass).
- [ ] **Step 2:** Run `python -m pytest tests -q` (`100%` pass across security, durability, catalog, recsys, LLM round-robin, and SHA-pin tests).
- [ ] **Step 3:** Run dual builds:
  - Dynamic Vercel build: `npm --prefix web run build` -> exit `0`
  - Static GitHub Pages TV export dry-run (`HT_STATIC_EXPORT=1`) -> exit `0` + assert `Test-Path web/app/api/profile/state/route.ts` is `True`.
- [ ] **Step 4:** Run live Chromium Playwright E2E suite `python -m pytest tests/test_cineq_e2e_mobile_tv_security.py tests/test_nextjs_parity.py -q` verifying:
  - **Mobile (`360x800` & `390x844`):** `CineQ` header & custom SVG logo, single `"OTT Platforms"` bottom sheet, highlighted `"Surprise Me"`, color-coded Mood/Genre shelves (`8` cards + working `"View All"`), zero `"Not Interested"` on Home, `>=44px` Watchlist `+` pill, plain Search input (zero orange-red box), *The Batman* 6-axis Similar + `"Same Franchise"` (absent on TV series), `en`/`hi` `yuppow.app` fallback present on phone & absent on `te`, `"The X user sent you a Y movie..."` micro-interaction, Instagram `/share/?text=...` resolution, `scrollWidth <= innerWidth`, `0` console errors.
  - **Laptop/Desktop (`1280x800`):** OTT recommendations, username edit, Guest->Google transfer receipt, Cross-Browser `@username` Local Account sync, `en`/`hi` fallback opens with `noopener,noreferrer`.
  - **Smart TV (`1280x720 ?tv=1` & `1920x1080 ?tv=1`):** Zero `backdrop-filter`, **zero `yuppow.app` external fallback rendered on TV**, strict D-pad navigation, TV QR Google login -> Neon sync, Phone Mic QR + Google TV app setup modal.

### Task 6.3: Execute Multi-Service Deployment Plan (`Neon -> CodeRabbit/GitHub -> Vercel -> GitHub Pages -> Graphify`)

Follow [`docs/superpowers/plans/2026-12-26-cineq-deployment-storage-redis-neon-cicd-plan.md`](./2026-12-26-cineq-deployment-storage-redis-neon-cicd-plan.md) Stages 0–5:
- [ ] **Step 1 (Stage 0 Env Sync):** Verify/link `NVIDIA_NIM_API_KEY`, `UPSTASH_REDIS_REST_URL`, and `UPSTASH_REDIS_REST_TOKEN` on Vercel project `prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z`.
- [ ] **Step 2 (Stage 2 Safe Neon Migration `016`):** Drill on ephemeral branch `test-mig-016`, verify `015` triggers + `0` row loss, then apply `016` to `br-tiny-forest-bivdwpkl` (`main`) with user approval.
- [ ] **Step 3 (Stage 3 CodeRabbit + GitHub Push):** Run CodeRabbit review + secret scan, ensure `working.md`/`.env*` are untracked, commit cleanly, `git pull --rebase --autostash origin main`, and `git push origin main` (with user approval).
- [ ] **Step 4 (Stage 4 Live Production Probes):** Verify Vercel `READY` (`https://home-theatre-ai.vercel.app/api/health/cache/` -> `activeTier: "redis"`, `nimKeyCount >= 1`), all GitHub Actions green, `weekly-update.yml` daily feed dispatch green, and Smart TV GitHub Pages (`https://anjanikumarkarlapati.github.io/home-theatre-ai/`) live & verified.
- [ ] **Step 5 (Stage 5 Memory Sync):** Run `graphify update .`, `graphify save-result`, `graphify reflect`, update local `working.md`, and record completion in `claude-mem`.
