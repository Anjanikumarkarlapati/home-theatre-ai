# CineQ v4.0 — Production System Design, 4-Tier Storage & Cache Topology, Distributed Round-Robin LLM Mesh & Security Architecture

**Date:** 2026-12-26 (Final Locked Specification — User Decisions Confirmed)  
**Status:** Ready for Deterministic Execution  
**Baseline Commit:** `565ffea` (+ local Phase A–D working tree in `c:\Users\anjan\Desktop\TV\home-theatre-ai`)  
**Canonical Web & Serverless API Origin:** `https://home-theatre-ai.vercel.app` (Vercel Project `prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z`)  
**Canonical Smart TV Projection Origin:** `https://anjanikumarkarlapati.github.io/home-theatre-ai/` (GitHub Pages `HT_STATIC_EXPORT=1`)  
**Live Neon PostgreSQL 17:** `winter-scene-97280118` / branch `br-tiny-forest-bivdwpkl` (`aws-ap-southeast-1`)  
**Companion Plans:**
1. [`docs/superpowers/plans/2026-12-26-cineq-master-implementation-plan.md`](../plans/2026-12-26-cineq-master-implementation-plan.md) — Wave 1–4 Small-LLM-Executable TDD Build Plan
2. [`docs/superpowers/plans/2026-12-26-cineq-deployment-storage-redis-neon-cicd-plan.md`](../plans/2026-12-26-cineq-deployment-storage-redis-neon-cicd-plan.md) — Multi-Service Storage, Redis, Neon, Round-Robin LLM, GitHub Push, CodeRabbit & CI/CD Rollout Plan

---

## 1. Confirmed Architectural Decisions

1. **Cross-Browser Same-Device Local Account Continuity (CONFIRMED):**
   - Browser engines (`Chrome`, `Safari`, `Brave`, `Edge`, `Firefox`, and standalone PWAs) isolate `localStorage` and `IndexedDB`.
   - Password-protected `@username` Local Accounts (`id = 'local_' || lower(username)`, `account_type = 'household'`, `auth_provider = 'local'`) authenticate via Argon2id against Neon `public.profiles` and receive a **180-day sliding `HttpOnly; Secure; SameSite=Lax` session cookie (`ht_local_session`)** + cross-origin bearer token, keeping watchlists, ratings, watched history, and preferences identical across browsers and ecosystems on the same device while remaining 100% isolated from Google accounts and anonymous 1-tap Guests (`^guest[-_]`).
2. **External Fallback (`https://yuppow.app/`) Scoped Strictly to Laptops & Phones for `en` & `hi` Movies (CONFIRMED):**
   - **Device Gate:** Enabled **ONLY** when `!deviceProfile.isTv` (Laptops, Desktops, Tablets, and Phones across Windows, macOS, Linux, Android, iOS, iPadOS, HarmonyOS, ChromeOS). **Completely omitted on all Smart TVs** (`.ht-tv-mode`, `?tv=1`, Android TV APK, Tizen, webOS, Fire TV, tvOS, Roku).
   - **Language Gate:** Enabled **ONLY** when `original_language` / `lang_code` is `"en"` (English) or `"hi"` (Hindi). **Never rendered** for Telugu (`te`), Tamil (`ta`), Malayalam (`ml`), or Kannada (`kn`).
   - **Trigger & Safety:** Rendered when `!ott.availableInIndia` (zero verified Indian OTT platforms) or when the viewer toggles *"No subscription to this OTT? Try alternate stream"*, constructing a clean title + year + language URL to `https://yuppow.app/` (overridable via `NEXT_PUBLIC_EXTERNAL_FALLBACK_BASE_URL`) opened with `target="_blank" rel="noopener noreferrer"`.
3. **Distributed Multi-Key Round-Robin Across Gemini Pool + NVIDIA NIM Pool (CONFIRMED):**
   - Both Next.js serverless routes (`web/lib/server/`) and FastAPI (`backend/services/llm_router.py`) distribute LLM traffic using an atomic distributed round-robin cursor across `GEMINI_API_KEY_1..N` and `NVIDIA_NIM_API_KEY` / `NVIDIA_NIM_API_KEYS`, with shared SHA-256 fingerprint cooldowns in Upstash Redis -> Neon `llm_distributed_state`.

---

## 2. C4 System Architecture & Data-Flow Topology

```mermaid
flowchart TD
    subgraph Clients["Multi-Ecosystem Client Surfaces"]
        Mobile["Phones & Tablets (iOS / Android / HarmonyOS)\n360-430px Bottom-Sheet UI + PWA share_target / iOS Shortcut"]
        Laptop["Laptops & Desktops (Win / macOS / Linux / ChromeOS)\n1280x800+ Liquid Glass UI + Keyboard Shortcuts"]
        SmartTV["Smart TVs (GitHub Pages ?tv=1 / Android TV APK)\nZero-Blur 10-Foot UI + D-Pad + QR Google Sign-In\n(No External Fallback Redirects)"]
        PhoneMic["Phone Mic Companion (/remote/)\nQR Auth Approval + Voice Streaming"]
    end

    subgraph Edge["Vercel Serverless Next.js 16 (web/)"]
        AuthAPI["Auth & Identity Gate\n/api/auth/google-session (180d Sliding HttpOnly)\n/api/auth/local-account (Argon2id @username)\n/api/auth/tv-pair + /approve (Single-Use QR)\nX-Expected-Profile-Email 409 Bleed Guard"]
        StateAPI["Authoritative State Sync\n/api/profile/state (Google & Local Accounts)\nNeon HTTP sql.transaction() 1-RTT Batch\nMass-Wipe Circuit Breaker (HTTP 409)"]
        LlmMesh["Distributed Round-Robin LLM Mesh\n/api/nlp/nlu + /nlg + /tts + /transcribe\n/api/recs/decision-rerank\n/api/resolve-shared-link + /api/share/match"]
        HealthAPI["Observability Probe\n/api/health/cache (Tier, Redis RTT, NIM/Gemini Slot Count)"]
    end

    subgraph Providers["External AI & Metadata Providers"]
        Gemini["Google Gemini Pool\nGEMINI_API_KEY_1, GEMINI_API_KEY_2, GEMINI_API_KEYS\n(Distributed Round-Robin + 429 Fingerprint Cooldown)"]
        NIM["NVIDIA NIM Pool\nNVIDIA_NIM_API_KEY / NVIDIA_NIM_API_KEYS\nnemotron-3.5-lightning-30b + super-vl-120b\n(Guided JSON + Round-Robin Failover)"]
        TMDB["TMDB v3 API (Build/CI Only)\nwatch/providers?watch_region=IN + credits + collection"]
    end

    subgraph Storage["4-Tier Storage, Cache & Database Plane"]
        L0["Tier L0: Browser Storage\nService Worker v3 SWR (/data/*.json)\nHLC + LWW-Element-Set CRDT\nSHA-256 Namespaced Client Cache + storage.persist()"]
        L1["Tier L1: Process Memory LRU\n1,024-Entry Bounded TTL Map\n(<0.05 ms Hot Hit / Fail-Open Safety)"]
        L2["Tier L2: Upstash Redis REST + TLS\nSliding-Window Rate Limiter (Lua / Pipeline)\nRound-Robin Cursors + Key Cooldowns\nNLU / Rerank / Link Metadata Cache + TV Pair Codes"]
        L3["Tier L3: Neon PostgreSQL 17 (br-tiny-forest-bivdwpkl)\nprofiles (Google Email PK + local_<username>)\n8 User Tables Protected by 015 Audit Triggers\ncatalog_movies + halfvec(768) catalog_embeddings\nshared_link_cache + llm_distributed_state"]
    end

    subgraph BackendCI["FastAPI RecSys & GitHub Actions CI/CD"]
        FastAPI["FastAPI Backend (backend/)\nPersonalRecSysPipeline (TwoTower + SASRec + GBDT)\nHybridCache (rediss://) + Python Gemini->NIM Router"]
        DailyCI["GitHub Actions (00:00 IST Cron + 40-Hex SHA Pins)\nOTT-Only Just Added vs Upcoming on OTT\nAuto TE/HI Festival & Devotional Rotation\n20 Daily Taste Picks + Ephemeral Cache Janitor"]
        CodeRabbit["CodeRabbit PR & Pre-Push Gate\n(.coderabbit.yaml v2 + Remote MCP / CLI)"]
    end

    Mobile --> L0
    Laptop --> L0
    SmartTV --> L0
    Mobile --> AuthAPI & StateAPI & LlmMesh
    Laptop --> AuthAPI & StateAPI & LlmMesh
    SmartTV --> AuthAPI & StateAPI & LlmMesh
    PhoneMic --> AuthAPI & LlmMesh
    AuthAPI & StateAPI & LlmMesh & HealthAPI --> L1 --> L2 --> L3
    LlmMesh -->|"Tier-1 RR"| Gemini
    LlmMesh -->|"Tier-2 RR Failover"| NIM
    StateAPI --> FastAPI
    FastAPI --> L2 & L3
    FastAPI -->|"Tier-1/2 RR"| Gemini & NIM
    DailyCI --> TMDB & Gemini
    DailyCI -->|"Atomic Catalog + 20 Picks + Pages Build"| L3 & SmartTV
    CodeRabbit -->|"Automated Diff & Security Review"| DailyCI
```

---

## 3. 4-Tier Storage, Caching, Upstash Redis & Neon Database Architecture

### 3.1 Storage & Cache Hierarchy (Exact Key Namespaces, TTLs & Failure Modes)

| Tier | Backing Technology | Key Namespace / Table | Payload & Format | TTL / Retention | Eviction / Failure Behavior |
|---|---|---|---|---|---|
| **L0-A** | Service Worker Cache (`web/public/sw.js` `v3`) | `ht-pwa-shell-v3`, `ht-pwa-data-v3` | Static app shell + split catalog JSON (`/data/meta.json`, `/data/catalog-{te,hi,en}.json`) | Stale-While-Revalidate (instant boot, background refresh on `build_day` change); **never** caches `/api/*` | Purges `v1`/`v2` caches on `activate`; falls back to network |
| **L0-B** | Browser `localStorage` + `navigator.storage.persist()` | `ht_guest_v2` (Guest), `ht_cache_<sha256_12(principalId)>` (Authenticated offline cache), `ht_hlc_crdt_v2` | JSON CRDT sets (`watchlist`, `likes`, `dislikes`, `watched`) + `ratings` + `ratingTs` (**zero raw JWTs**) | Persistent across restarts; Google/Local principal cache wiped from shared device on explicit `Sign Out` | Quota-guarded (`<= 2,000` event ring buffer) |
| **L1** | Serverless / FastAPI In-Process Memory (`Map` / `OrderedDict`) | `memWindows`, `memCooldowns`, `memJson` (`MAX_MEM_ENTRIES = 1024`, `512 KiB` max value) | JSON strings, rate counters, SHA-256 key cooldowns, JWKS keyset cache | `60s–300s` | O(1) FIFO/LRU prune when `size >= 1024`; active only when L2/L3 unreachable |
| **L2-A** | **Upstash Redis** (`UPSTASH_REDIS_REST_URL` on Vercel; `REDIS_URL=rediss://...` on FastAPI) | `ht:rl:<scope>:<ip_or_uid>` | Sliding/fixed-window rate-limit counters (`profile_state`, `google_session`, `local_auth`, `nlu`, `nlg`, `rerank`, `share`, `tvpair`) | `60s` (`86,400s` for daily Guest LLM budget `ht:budget:guest:<day>:<ip>`) | Atomic pipeline / Lua `EVAL`; `1,500 ms` timeout -> seamless failover to L3 (`llm_distributed_state`) |
| **L2-B** | **Upstash Redis** | `ht:rr:gemini:<role>`, `ht:rr:nim` | Monotonic integer cursors for cross-instance round-robin key rotation | `86,400s` | Atomic `INCR`; falls back to randomized per-cold-start offset + local modulo |
| **L2-C** | **Upstash Redis** | `ht:cd:gem:<sha256_16>`, `ht:cd:nim:<sha256_16>` | JSON `{ reason: "429", untilMs }` per API key fingerprint (never raw key) | `Retry-After` or `60s` (NIM) / `1800s` (Gemini daily exhaustion) | Shared across all Vercel functions; replicated to L3 `llm_distributed_state` |
| **L2-D** | **Upstash Redis** | `ht:cache:nlu:<sha256_24>`, `ht:cache:rerank:<sha256_24>`, `ht:cache:link:<platform>:<id>` | Sanitized JSON NLU constraints (`300s`), reranked ID arrays (`600s`), public oEmbed/OG link metadata (`86,400s`) | `300s–86,400s` | Zero PII stored; cache miss computes via Round-Robin LLM Mesh |
| **L2-E** | **Upstash Redis** (+ L3 CAS fallback) | `ht:j:tvpair:<6CHAR>` | Single-use TV QR pairing record `{ pollSecretHash, status, profile_id, bridge_token }` | `300s` pending -> `120s` approved -> **0s on `GETDEL` consume** | Atomic `GETDEL` (Redis) + `DELETE ... RETURNING` (Neon L3) prevents replay |
| **L3** | **Neon PostgreSQL 17** (`br-tiny-forest-bivdwpkl`) | `public.profiles`, 8 user state tables, `catalog_movies`, `catalog_embeddings`, `shared_link_cache`, `llm_distributed_state`, `profile_state_audit_log` | Relational source of truth + `halfvec(768)` embeddings + L2 fallback cache + append-only `015` audit ledger | Permanent durable user data; ephemeral tables (`shared_link_cache`, `llm_distributed_state`) pruned daily via `ht_prune_expired_ephemeral_state()` | Protected by `015` `BEFORE UPDATE OR DELETE` archive triggers, `ht_guard_google_profile_delete()`, and `detectSuspiciousMassWipe()` (`HTTP 409`) |

### 3.2 Live Neon Schema Alignment & Additive Migration `016`
Verified against live Neon `winter-scene-97280118` (`33` tables/views inspected via `neon_neon` MCP):
- **Live Column Facts (Critical for Implementers):**
  - `public.profiles` uses **`display_name`** (`TEXT NOT NULL`, 1..60 trimmed chars) and **`avatar_initials`** (`TEXT NOT NULL`, 1..4 chars) — there is **no** column named `name`!
  - `public.profiles` already enforces:
    - `chk_profiles_account_type`: `account_type IN ('google', 'household')`
    - `chk_profiles_auth_provider`: `auth_provider IN ('google', 'local')`
    - `chk_profiles_google_email_pk`: Google accounts have `id = google_email = lower(btrim(google_email))`
    - `chk_profiles_no_email_for_non_google`: non-Google accounts MUST NOT contain `'@'` in `id`
    - `chk_profiles_no_guest_id`: `id !~* '^guest[-_]'`
    - `trg_profiles_immutable_google_identity`: blocks mutating `id`, `google_email`, `account_type`, `auth_provider`, `password_hash` on Google accounts, while allowing `display_name`, `avatar_initials`, `avatar_url`, `custom_data`, and `last_synced_at` updates.
- **Additive Migration `neon/migrations/016_cineq_storage_local_accounts_and_catalog_ott.sql`:**
  1. Adds `local_username TEXT NULL` to `public.profiles` with constraint `chk_profiles_local_username_fmt CHECK (local_username IS NULL OR (account_type = 'household' AND auth_provider = 'local' AND local_username ~ '^[a-z0-9_.-]{3,32}$' AND id = ('local_' || local_username)))` and unique partial index `uq_profiles_local_username ON public.profiles (local_username) WHERE local_username IS NOT NULL`.
  2. Preserves user-edited usernames across future Google logins via `custom_data = jsonb_set(COALESCE(custom_data, '{}'::jsonb), '{username_customized}', 'true'::jsonb)` so `ensureGoogleProfileRow()` only sets `display_name` on initial creation or when `COALESCE((custom_data->>'username_customized')::boolean, false) = false`.
  3. Adds `collection_id INTEGER NULL`, `collection_name TEXT NULL`, `ott_first_seen_at TIMESTAMPTZ NULL`, and `is_ott_available BOOLEAN NOT NULL DEFAULT true` to `public.catalog_movies`, with indexes `idx_catalog_movies_collection_id` and `idx_catalog_movies_ott_freshness`.
  4. Adds SQL janitor `public.ht_prune_expired_ephemeral_state()` deleting expired rows (`expires_at < now() - interval '1 hour'`) from `public.llm_distributed_state`, `public.shared_link_cache`, `public.pairing_codes`, and `public.auth_rate_limits` to keep Neon storage lean.
- **Single-RTT Neon Serverless HTTP Batch Sync (`@neondatabase/serverless` `sql.transaction`):**
  - Upgrades `mergeCentralProfileState()` and `readCentralProfileState()` in `web/lib/server/profileStateService.ts` to batch multi-table reads/upserts via `await sql.transaction([...])`, eliminating 7 extra serverless HTTP round-trips per save while maintaining 100% `%s`/`$1` parameterization.

---

## 4. Distributed Multi-Key & Multi-Provider Round-Robin LLM Technique

```mermaid
sequenceDiagram
    participant Route as API Route (/nlu, /nlg, /rerank, /share/match, FastAPI)
    participant Cache as L2 Upstash Redis Cache
    participant RR as Round-Robin Router (llmFailover.ts / llm_router.py)
    participant Gem as Gemini Key Pool (K1, K2, K3..N)
    participant Nim as NVIDIA NIM Key Pool (NIM_1..M)
    participant Det as Deterministic Fallback (Regex NLU / Local MMR / Pending Inbox)

    Route->>Cache: GET ht:cache:<task>:<sha256_query>
    alt Cache Hit
        Cache-->>Route: Return cached JSON (<5 ms)
    else Cache Miss
        Route->>RR: executeLlmTask(role, prompt, jsonSchema)
        RR->>Cache: INCR ht:rr:gemini:<role> + check ht:cd:gem:*
        loop Each non-cooling Gemini key from (cursor % N)
            RR->>Gem: Generate (timeout 12s, x-goog-api-key)
            alt HTTP 200 Valid Schema
                Gem-->>RR: Parsed JSON
            else HTTP 429 Quota Exhausted
                RR->>Cache: SET ht:cd:gem:<sha256_16> PEXPIRE cooldown
            end
        end
        alt All Gemini Keys Cooling or 5xx/Timeout
            RR->>Cache: INCR ht:rr:nim + check ht:cd:nim:*
            loop Each non-cooling NIM key from (cursor % M)
                RR->>Nim: POST /v1/chat/completions (Authorization: Bearer, guided_json, thinking:false)
                alt HTTP 200 Valid Schema
                    Nim-->>RR: Parsed JSON
                else HTTP 429 / 5xx
                    RR->>Cache: SET ht:cd:nim:<sha256_16> PEXPIRE 60000
                end
            end
        end
        alt Both Cloud Pools Unavailable
            RR->>Det: Execute zero-network deterministic fallback
            Det-->>RR: Safe grounded result (0 crashes, 0 hallucinated IDs)
        end
        RR->>Cache: SET ht:cache:<task>:<sha256_query> EX ttl
        RR-->>Route: Result + provider header (X-CineQ-LLM-Tier: gemini|nim|deterministic|cache)
    end
```

### Live Vercel `NVIDIA_NIM_API_KEY` & Upstash Audit Finding
- Read-only inspection of Vercel project `prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z` (`home-theatre-ai`) confirmed 10 project-level variables (`DATABASE_URL`, `GEMINI_API_KEY`, `GEMINI_API_KEY_1`, `GEMINI_API_KEY_2`, `HT_CORS_ORIGINS`, `HT_ENV`, `HT_JWT_SECRET`, `NEXT_PUBLIC_NEON_AUTH_URL`, `NEXT_PUBLIC_VERCEL_API_URL`, `TMDB_API_KEY`).
- `NVIDIA_NIM_API_KEY` is present in local `.env` (and may be saved in Vercel Team Shared Env Vars not yet linked to `prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z`, or awaiting project link + redeploy), and `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` are not yet linked on `prj_qtEujtKBJwcuDPvCDQoWOXZnDv1Z`.
- **Deployment Stage 0** explicitly verifies and links `NVIDIA_NIM_API_KEY` + `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` to Vercel `Production` + `Preview` targets, triggers a fresh deployment (required by Vercel for env injection), and asserts `GET /api/health/cache/` returns `{ ok: true, activeTier: "redis", nimKeyCount: >= 1, geminiKeyCount: >= 2 }`.

---

## 5. Practical Reverse-Engineering Security Audit (`S-1` through `S-6`)

| ID | Severity | Vulnerability & Exact Code Location | Mandatory Production Remediation |
|---|---|---|---|
| **S-1** | **CRITICAL** | **Cross-User Google Account Bleed (`googleSessionBridge.ts:127-143`, `page.tsx:310-415`):** Cookie fallback (`ht_google_bridge`) without expected-principal header check can hydrate User A's profile into User B's session during account switches; shared `localStorage` retains prior Google profile state on `ProfileGate`. | Require `X-Expected-Profile-Email` (or `X-Expected-Local-User`) on `/api/profile/state/`; on mismatch return `409`, clear `ht_google_bridge` / `ht_local_session`, and return zero rows. Namespace client cache by SHA-256(principal) and wipe cached history on `Sign Out`. |
| **S-2** | **HIGH** | **Unsigned `?rec=` Share URL Image Pixel & Metadata Spoofing (`movieShareLink.ts:52-57`):** Accepts arbitrary `https://` `poster_url`/`backdrop_url` enabling recipient IP tracking and fake OTT links. | Restrict `poster_url`/`backdrop_url` strictly to `https://image.tmdb.org/t/p/...` and hydrate movie actions/metadata from canonical `catalog.json` by TMDB `id`. |
| **S-3** | **HIGH** | **In-Memory Rate Limiters on Auth & State Routes (`profile/state/route.ts:24`, `google-session/route.ts:23`):** Uses per-lambda `Map` (`rateLimit.ts`) instead of Redis (`distributedStore.ts`). | Route 100% of Next.js API endpoints through `enforceDistributedRateLimit()` (Upstash Redis -> Neon L3 -> L1). |
| **S-4** | **HIGH** | **Unpinned GitHub Actions (`@v4`, `@v5`) in 7 Workflows:** Supply-chain tag-mutation exposure in workflows holding `contents: write` and API secrets. | Pin every `uses:` across all `.github/workflows/*.yml` files to verified 40-hex commit SHAs. |
| **S-5** | **MEDIUM** | **7-Day Google Login Expiry (`BRIDGE_TTL_SEC = 7d`):** Hard drop without sliding cookie renewal forces repeated logins. | Upgrade `BRIDGE_TTL_SEC` to **180 days (`15,552,000s`)** with sliding renewal when `< 150d` remain + `token_version` revocation check against `public.profiles`. |
| **S-6** | **MEDIUM** | **External Fallback Redirect Scope (`ottPlatforms.ts`, `MainActivity.java`):** External fallback must never trigger on TV WebViews or non-`en`/`hi` titles. | Enforce `!isTv && (origLang === "en" \|\| origLang === "hi")` in `resolveUnavailableFallbackAction()`; open with `noopener,noreferrer`; keep Android TV APK pinned strictly to `anjanikumarkarlapati.github.io`. |

---

## 6. Product, UI/UX, RecSys & Mobile Specifications Summary

1. **CineQ Brand & Bespoke Luxury Logo:** Complete rename across every UI component, manifest, metadata tag, remote PWA, and TV shell; custom **CineQ Atelier Emblem** (`web/public/logo.svg` — obsidian `#0B0B0F` squircle, champagne-gold `#D4AF37 -> #F5C518` lens ring, geometric `C` aperture arc + jewel-crimson `#E50914` `Q` prism blade) + deterministic PNG/ICO generator (`tools/generate_cineq_icons.py`).
2. **Home Mood & Genre Color System + Initial Cap (`8`) + Universal `"View All"`:**
   - Replace OTT-grouped rows on Home with semantic color-coded Mood & Genre shelves:
     - **Comedy:** `#F5C518` (Yellow)
     - **Sad & Emotional (*"Cry It Out / Moving Dramas"*, Netflix taxonomy):** `#60A5FA` (Slate-Blue)
     - **Tired Brain? I Got Your Easy Watch:** `#34D399` (Mint-Emerald)
     - **Plot Thrillers:** `#F97316` (Amber-Orange)
     - **Action Spectacles:** `#EF4444` (Cinema Crimson)
     - **Sci-Fi & Mystery:** `#A855F7` (Deep Violet)
     - **Heartfelt Romance:** `#FB7185` (Soft Rose)
     - **Family & Feel-Good:** `#2DD4BF` (Warm Teal)
   - Render `8` cards initially per Home shelf + universal `"View All"` opening `GenreShowcaseModal` with all matching movies for that language and genre/mood.
   - Rank dubbed movies strictly by user taste (`rankDubbedMoviesForTaste`), never dumping all dubs.
   - Remove `"Not Interested"` (`×`) from Home cards; upgrade `+` into a luxury `>=44x44px` glassmorphic Watchlist pill; highlight `"Surprise Me"` with a gold-crimson shimmer pill.
   - Consolidate OTT filter pills into **one `"OTT Platforms"` button** opening `OttPlatformPickerModal` while keeping all personalized OTT platform recommendations (*Amazon Prime Video*, *JioHotstar*, *Netflix*, *aha*, etc.).
3. **Automatic Festivals (`te` & `hi` Home Only) + Daily `00:00 IST` CI/CD:**
   - Remove user festival selector tabs; auto-detect IST festive & devotional windows (Sankranti, Ugadi, Maha Shivaratri, Sri Rama Navami, Vinayaka Chavithi, Dussehra, Diwali, Holi, Eid, Christmas) strictly on Telugu (`te`) and Hindi (`hi`) Home views.
   - Daily `00:00 IST` GitHub Action refreshes **20 Daily Taste Picks**, filters **`"Just Added"` strictly to live Indian OTT arrivals (`platforms.length > 0`)**, and places theater-only / pre-OTT movies (`platforms.length === 0`, e.g., *Dune: Part Three*) at the bottom of Home as **`"Upcoming on OTT"`** with Watchlist pre-save.
4. **Search Plain Box (Surgical-Only Edit):** Remove the orange-red rectangular focus box on `#ht-apple-search-input` (`outline: none; box-shadow: none;`); zero other edits to Search.
5. **6-Dimension `"Similar"` Engine + Automatic `"Same Franchise"` (Movies Only):**
   - Unify `SimilarPodiumView` and `MovieDetailModal` on `rankSimilarMovies()` scoring **Genre, Cast, Director, Vibe (with live-action/dark-noir vs animation/kids polarity guard fixing *The Batman*), Era, and Timeline**.
   - `franchiseGraph.ts` surfaces `"Same Franchise"` automatically and **only when `(movie.media_type ?? "movie") === "movie"`** and franchise peers exist (TMDB `collection_id` + multi-collection Universe Graph for *DC/Batman*, *Marvel/MCU*, *Kingsman*, *Dune*, *John Wick*, *Spider-Man*, *Baahubali*, *KGF*, *Pushpa*, *HIT*, *LCU*, *YRF Spy*, *Cop Universe*, *Maddock*).
6. **Shared Movie Attribution & Watchlist Micro-Interaction + Instagram Direct Share:**
   - Exact attribution banner: **`"The {X} user sent you a {Y} movie to suit your taste"`** + spring micro-interaction card: **`"Shall we add the movie to the watchlist? It was recommended by the {X} user."`**
   - Android PWA `manifest.ts` `share_target` (`/share/`) puts **CineQ** directly inside Instagram's native Share Sheet; iOS Safari surfaces a 1-tap **"Add 'Send to CineQ' Apple Shortcut"** + clipboard link detector; 7-platform social link analysis hardened across Instagram, YouTube Shorts, Threads, X, Facebook, TikTok, and Reddit.
7. **TV GitHub Pages QR Google Login + Phone Mic Companion & NLU:**
   - Verified QR device-auth on `https://anjanikumarkarlapati.github.io/home-theatre-ai/?tv=1` + built-in `/remote/` Phone Mic PWA & official **Google TV** app step-by-step instructions powered by Gemini/NIM NLU.

---

## 7. Complete Skills & CodeRabbit Governance Matrix

| Domain | Skills Applied | Governance / Verification Output |
|---|---|---|
| **Intent, Architecture & Planning** | `prompt-master`, `gsd-planner`, `writing-plans`, `context7-mcp`, `andrej-karpathy` | Locked spec, small-LLM wave tasks, Context7-verified Next.js 16 / Upstash / Neon patterns |
| **Mobile-First UI/UX & Brand Craft** | `mobile-design`, `ui-skills`, `ui-a11y`, `ux-audit`, `ux-feedback`, `web-design-guidelines`, `favicon` | `360x800` / `390x844` / `412x915` thumb ergonomics, WCAG AA contrast, bespoke `CineQ` SVG/PNG icons |
| **Backend, Redis, Neon & Auth** | `api-engineer`, `clerk-auth`, `neon_neon` MCP, `vercel-deployment` | 180d sliding cookies, Argon2id `@username` sync, Upstash Redis sliding-window limits, `016` safe migration |
| **RecSys, NLU & Technical SEO** | `claude-scientific-skills`, `analytics`, `frontend-seo`, `geo-fundamentals` | 6-axis Similar, Movies-only Franchise Graph, 20 daily MMR picks, PWA shortcuts, `sitemap.ts`, JSON-LD |
| **Security, Code Review & Release Gate** | `security-audit`, `coderabbit-setup`, `coderabbit-config`, `code-review`, `differential-review`, `tdd-workflow`, `playwright-cli`, `gsd-verifier`, **`cineq-release-gate`** (authored via `writing-skills`) | Automated CodeRabbit diff review + cross-user `409` isolation + 4-viewport Chromium Playwright proof |
