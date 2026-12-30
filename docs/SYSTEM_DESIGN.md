# Home Theatre AI — Unified System Design

**Last Updated:** 2026-12-25  
**Codebase Baseline:** `5673503` (cross-device/ecosystem parity, `htmlparser2` v12, Neon L2 `shared_link_cache`, dual-key Gemini failover, GitHub Pages `build_type: "workflow"` → Vercel CORS bridge)  
**Consolidated From:**
- [ARCHITECTURE_PLAN.md](ARCHITECTURE_PLAN.md)
- [DEEP_RESEARCH_AND_ROADMAP.md](DEEP_RESEARCH_AND_ROADMAP.md)
- [CROSS_PLATFORM_DEVICE_RESEARCH.md](CROSS_PLATFORM_DEVICE_RESEARCH.md)
- [SOCIAL_LINK_WATCHLIST_RESEARCH.md](SOCIAL_LINK_WATCHLIST_RESEARCH.md)
- [REEL_DETECTION_SCALE_RESEARCH.md](REEL_DETECTION_SCALE_RESEARCH.md)
- [RECSYS_ARCHITECTURE.md](RECSYS_ARCHITECTURE.md)

> **NotebookLM Grounding Status:** The `Research` notebook (`notebooks/c378d730-701a-4956-9f96-d109304d1b64`) contains `7` `ACTIVE` sources (5 official docs + both research reports). Live `ask_notebook` Q&A returned `"Asking notebooks is currently available only to early-access users."`, so this design synthesizes those ingested markdown/source documents directly alongside live repository verification.

---

## 1. End-to-End Architecture

```mermaid
flowchart TD
    subgraph Devices["Universal Device Layer"]
        MobA["Android Phone/Tablet\n(Chrome PWA share_target)"]
        MobI["iOS / iPadOS\n(Shortcuts / Capacitor Share Ext)"]
        TV["Smart TVs\n(Android TV, Tizen, webOS, Fire TV, tvOS)"]
        Desk["Desktop\n(Win / macOS / Linux PWA or Tauri 2.0)"]
    end

    subgraph Client["Next.js 16 Client (web/)"]
        PA["platformAdapter.ts\n(device caps + TV Back keys)"]
        SN["spatialNav.ts\n(O(1) D-pad + focus memory)"]
        SW["public/sw.js v2\n(catalog JSON SWR + offline shell)"]
        HLC["hlcSync.ts\n(HLC + LWW-Element-Set CRDT)"]
        BC["BroadcastChannel\n(0 ms same-origin tabs)"]
        SM["shareMatcher.ts\n(7 platforms + Reel patterns + tracking strip)"]
    end

    subgraph Server["Server APIs & RecSys (Vercel + FastAPI)"]
        CORS["cors.ts + Rate Limiter\n(Pages → Vercel allowlist)"]
        PS["/api/profile/state\n(Direct Neon Auth JWT sync)"]
        SLR["sharedLinkResolver.ts\n(DNS/SSRF-safe oEmbed + OG + Vision)"]
        GEM["geminiServer.ts\n(Dual-key failover: Key 1 voice, Key 2 rank)"]
        DR["decisionClient.ts\n(/api/recs/decision-rerank)"]
        FA["FastAPI Backend (backend/)\n+ PersonalRecSysPipeline"]
    end

    subgraph Data["Storage & Realtime Boundary"]
        Local["Browser localStorage\n(Guest ^guest[-_] ONLY)"]
        Neon["Neon Postgres 17\n(migrations 007–013, immutable email PK + L2 link cache)"]
        NR["Neon Realtime (Optional / PG18+)\n(Ready once upgraded to PG18/19; RLS off)"]
    end

    MobA --> PA
    MobI --> PA
    TV --> SN
    Desk --> PA
    PA --> SW
    PA --> SM
    PA --> BC
    HLC --> BC
    SM --> CORS
    CORS --> SLR
    CORS --> PS
    CORS --> DR
    SLR --> GEM
    DR --> GEM
    HLC --> Local
    HLC --> PS
    PS --> Neon
    DR --> FA
    FA --> Neon
    Neon --> NR
    NR --> PA
```

---

## 2. Core Subsystems & Implemented Modules

### 2.1 Universal Cross-Platform Adapter (`web/lib/platformAdapter.ts` + `web/lib/deviceProfile.ts`)
- Detects runtime across `ios`, `android`, `android_tv`, `tizen`, `webos`, `fire_tv`, `tvos`, `roku_tv`, `vidaa_tv`, `smart_tv`, `desktop`, and `web` (including iPadOS desktop-mode UAs via `maxTouchPoints > 1`, HarmonyOS, PlayStation/Xbox consoles, Vizio/SmartCast, and 2-in-1 touch laptops like Surface/Yoga/Chromebook).
- `web/app/layout.tsx` sets `colorScheme: "dark"` on `viewport` and `formatDetection: { telephone: false, address: false, email: false }`; `web/app/globals.css` adds landscape notch/Dynamic Island `env(safe-area-inset-left/right)` padding and `touch-action: manipulation` on interactive controls.
- Exposes explicit capability flags (`isTenFootTv`, `isMobile`, `supportsWebShareApi`, `supportsWebShareTarget`, `supportsBroadcastChannel`, `recommendedShareFlow`).
- Handles the Safari/WebKit Share Target gap explicitly: iOS routes to `ios_shortcut_or_native` (Apple Shortcuts or Capacitor v8+ Swift Share Extension with App Groups), Android routes to `web_share_target`, and desktop/TV route to `paste_or_qr`.
- Pairs with `web/lib/spatialNav.ts` (Samsung Tizen `10009`, LG webOS `461`, Android TV `4`/`GoBack`, `Escape`, O(1) rail sibling movement, velocity-adaptive scrub cadence) and `web/lib/deviceProfile.ts` (overscan safe-zones, `.ht-tv-mode` zero-blur GPU guardrail, hardware/remote-key TV auto-sensing, `?tv=1`/`?tv=0` override, and `phone_remote` vs `built_in_mic` voice routing).

### 2.2 Offline & Multi-Device Sync (`web/public/sw.js` + `web/lib/hlcSync.ts`)
- Service Worker `v2` (`ht-pwa-shell-v2`, `ht-pwa-data-v2`) serves `/data/*.json` split catalogs via **stale-while-revalidate** while bypassing `/api/*` and keeping network-first fallback for icons/manifest.
- `web/lib/hlcSync.ts` implements a deterministic **Hybrid Logical Clock (HLC)** and **LWW-Element-Set CRDT** (`createLwwSet`, `lwwAdd`, `lwwRemove`, `lwwHas`, `lwwValues`, `mergeLwwSets`) so watchlist/like/dislike/watched mutations converge deterministically across phone, laptop, and TV with zero lost offline edits.
- Same-origin tabs synchronize immediately through `createCrossTabSyncChannel()` (`BroadcastChannel`).
- Guest accounts (`^guest[-_]`) remain strictly **device-local** and are blocked from central Neon writes both in client (`getProfileStorageMode`) and database (`chk_profiles_no_guest_id` in migration `007`).

### 2.3 Multi-Platform Social Reel & Link → Watchlist (`web/lib/shareMatcher.ts` + `web/lib/server/sharedLinkResolver.ts`)
- Upgraded strict HTTPS allowlist to **7 platforms** (full design in [REEL_DETECTION_SCALE_RESEARCH.md](REEL_DETECTION_SCALE_RESEARCH.md)):
  - **Instagram** (`instagram.com`, `www.instagram.com`, `m.instagram.com`, `instagr.am`)
  - **Threads** (`threads.net`, `www.threads.net`, `threads.com`, `www.threads.com`)
  - **Facebook** (`facebook.com`, `www.facebook.com`, `m.facebook.com`, `fb.watch`, `fb.com`, `www.fb.com`)
  - **X / Twitter** (`x.com`, `www.x.com`, `twitter.com`, `www.twitter.com`, `mobile.twitter.com`)
  - **YouTube & Shorts** (`youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtube-nocookie.com`, `www.youtube-nocookie.com`, `youtu.be`)
  - **TikTok** (`tiktok.com`, `www.tiktok.com`, `m.tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com`)
  - **Reddit** (`reddit.com`, `www.reddit.com`, `old.reddit.com`, `m.reddit.com`, `redd.it`)
- Added **`htmlparser2` v12 streaming SAX** HTML parsing (OpenGraph, Twitter Cards, `<title>`, allowlisted oEmbed discovery; replaced `open-graph-scraper-lite@3.0.0` to eliminate 10 `cheerio@1.2.0` GHSA DoS advisories), **JSON-LD `VideoObject`/`SocialMediaPosting`/`Movie`**, TikTok public hydration JSON (`__UNIVERSAL_DATA_FOR_REHYDRATION__` / `SIGI_STATE`), **2-pass link-preview User-Agent retry** (`WhatsApp/2.23.20.0`), and **`oembed.thumbnailUrl`** preservation for Gemini Vision fallback when short-form text is missing or generic filler.
- Added **Neon L2 persistent metadata cache** (`public.shared_link_cache`, migration `012_shared_link_cache.sql`, 24h TTL, fail-open to L1 in-memory cache; strictly public metadata only — zero PII, zero cookies, zero raw image bytes).
- Added `canonicalizeShareUrl()` stripping tracking query parameters (`igsh`, `igshid`, `si`, `s`, `t`, `fbclid`, `tt_from`, `is_from_webapp`, `sender_device`, `feature`, `ref*`, `utm_*`) while preserving meaningful params (e.g., YouTube `v`).
- Expanded `ALLOWED_OEMBED_HOSTS` to `www.youtube.com`, `publish.twitter.com`, `www.tiktok.com`, `graph.threads.net`, `graph.facebook.com`, and `www.reddit.com`, plus canonical cache keys (`ig:`, `threads:`, `fb:`, `x:`, `yt:`, `tt:`, `rd:`).
- **Meta oEmbed Reconciliation:** `fetchPlatformOEmbed()` calls `graph.facebook.com/v25.0/{instagram_oembed,oembed_post}` **only** when `META_OEMBED_TOKEN` (sent via `Authorization: Bearer` header) is set or `META_OEMBED_TOKENLESS=1` is explicitly enabled — avoiding unsolicited Graph API calls by default while keeping YouTube, X, TikTok, Threads, and Reddit open and tokenless. On any refusal it degrades cleanly to link-preview OG/JSON-LD + Gemini Vision + Pending Share Inbox.
- **Security Invariants:** Strict HTTPS-only allowlists, no IP literals, per-hop DNS/private-IP SSRF guard (`assertPublicDns` / `isPrivateOrReservedIp`), manual redirect hop re-validation, `credentials: "omit"`, bounded response sizes (`300 KB` HTML / `4 MB` images), metadata-only L1+L2 caching, per-IP rate limiting, and non-fatal `tier: "pending"` degradation when `GEMINI_API_KEY` is absent.

### 2.4 Direct `/api/profile/state` Neon Sync, Neon Realtime & Database Schema (`neon/migrations/007`–`018`)
- `007_google_central_vs_local_guest.sql`: enforces Google identity uniqueness, `chk_profiles_no_guest_id`, `ignored` movie list type, `profile_in_progress`, and `profile_pending_shares`.
- `008_share_history_and_daily_bedtime.sql`: adds `profile_share_history` (`url`, `source_host`, `tmdb_id`, `resolved_title`, `action IN ('auto_added', 'pending', 'removed')`) for Google accounts only.
- `011_pending_shares_parity.sql`: canonical `profile_pending_shares` columns + non-partial unique index `uq_profile_pending_shares_profile_url`.
- `012_shared_link_cache.sql`: public metadata-only L2 cache (`public.shared_link_cache`, `idx_shared_link_cache_expires_at`, 24h TTL, RLS off, zero PII/image bytes) shared across Vercel serverless instances.
- `013_google_email_pk_and_immutability.sql`: makes normalized lowercase Google email (`lower(btrim(google_email))`, preserving dots/`+tags`) the immutable primary key (`public.profiles.id`) for all Google accounts across every website and device; upgrades all 13 child FKs to `ON UPDATE CASCADE ON DELETE CASCADE`; merges duplicate same-email rows non-destructively; enforces `chk_profiles_google_email_pk`, `idx_profiles_google_email_lower_uniq`, and `BEFORE INSERT OR UPDATE` trigger `trg_profiles_immutable_google_identity` (`SQLSTATE 23514` on any change to `id`, `google_email`, `account_type`, `auth_provider`, or `password_hash`).
- `014_security_distributed_state_and_recsys.sql` *(applied)*: adds `public.llm_distributed_state` (Tier-2 distributed rate-limit/cooldown state), `chk_profiles_no_email_for_non_google`, `movie_open` event type, per-profile `uq_user_events_profile_client_event`, and per-surface `profile_recommendations` PK `(profile_id, surface, tmdb_id)` + `rank`.
- `015_data_durability_and_dev_safety.sql` *(applied)*: adds owner-only `public.schema_migrations` ledger, append-only `public.profile_state_audit_log` (no FK cascade), `trg_audit_*` triggers across 8 user tables, and `trg_guard_google_profile_delete`.
- `016_cineq_storage_local_accounts_and_catalog_ott.sql` *(applied)*: adds cross-browser `@username` `local_username` on `public.profiles`, `collection_id`/`collection_name`/`ott_first_seen_at`/`is_ott_available` on `public.catalog_movies`, and `ht_prune_expired_ephemeral_state()` TTL janitor. Migrations `014`–`016` remain SHA-256 immutable.
- `017_catalog_visual_embeddings.sql` *(ready to branch-drill before prod apply)*: creates `public.catalog_visual_embeddings` (`halfvec(768)` exact scan, zero HNSW while `K < 10,000`) with `ENABLE` + `FORCE ROW LEVEL SECURITY` (`catalog_visual_embeddings_read` / `catalog_visual_embeddings_write_owner`).
- `018_audit_log_redaction.sql` *(ready to branch-drill before prod apply)*: replaces `ht_archive_user_data()` to redact `password_hash` from `profiles` audit snapshots (keeping `015` immutable and skipping no-op timestamp bumps), pins `SET search_path = public, pg_temp` on `ht_archive_user_data()`, `ht_guard_google_profile_delete()`, and `ht_prune_expired_ephemeral_state()`, and guards `DELETE FROM public.llm_distributed_state` with `to_regclass(...)`.
- **Least-Privilege DB Roles (`neon/operations/role_bootstrap_template.sql`):** `ht_runtime` (`SELECT/INSERT/UPDATE/DELETE` on app tables + `SELECT` on catalog/model tables; `weekly-update.yml` daily picks sync expects `ht_runtime`), `ht_catalog_writer` (`SELECT/INSERT/UPDATE` only on `catalog_movies`, `catalog_embeddings`, `catalog_visual_embeddings` for `CATALOG_DATABASE_URL`), and owner-only `profile_state_audit_log` + `schema_migrations`.
- **Live Neon Snapshot (`winter-scene-97280118` / `br-tiny-forest-bivdwpkl`, PG 17, `aws-ap-southeast-1`):** `catalog_movies=1350` (`year<2000=0`, `is_dubbed=45`), `catalog_embeddings=1213/1350` (`89.9%`; `137` remaining after free-tier HTTP `429`), `profiles=4` (`3` Google accounts keyed by immutable lowercase email PK + `1` local `primary` row), `profile_ratings=23`, `profile_movie_lists=58`, `shared_link_cache=1`.
- Direct `/api/profile/state` route: Next.js API route verifies Neon Auth JWT (`401` if missing/invalid), falls back to `neon_auth."user"` if JWT omits `email`, blocks `^guest[-_]` IDs, auto-migrates any legacy `g_*`/`google-*` profile to its email PK, and reads/writes profile state directly against Neon Postgres with `Cache-Control: no-store`. Supports `syncMode: "merge"` (non-destructive initial login hydration) and `syncMode: "authoritative"` (authenticated mutations, including cleared ratings, un-watched toggles, removed watchlist items, and dismissed shares).
- **Active Sync Architecture:** `/api/profile/state` (verified Neon Auth JWT + live session gate on `ProfileGate`, visible reconnect banner if Brave Shields/cookies expire on a domain) + `focus`/`visibilitychange`/`online`/12s authoritative auto-refresh + client-side `hlcSync.ts` (HLC + LWW-Element-Set CRDT) + `BroadcastChannel` (0 ms same-origin tabs). In `PlusProfileModal`, Google cloud sync is locked permanently on (user toggle removed).
- **Neon Realtime (PG 17 → PG 18/19 upgrade required):** Live Neon (`aws-ap-southeast-1`, PostgreSQL `17`) returns `HTTP 400: Neon Realtime requires PostgreSQL 18 or 19` on `enable_realtime`. Run a planned major upgrade to **PG 18/19** on a branch drill first, then enable Realtime for allowed origins (`https://home-theatre-ai.vercel.app`, `https://anjanikumarkarlapati.github.io`) with `NEON_REALTIME_URL` (client-safe URL) and server-only `NEON_REALTIME_SECRET`. Leave RLS off on any table queried by Neon Realtime (note `catalog_visual_embeddings` from `017` enforces RLS and must be excluded from live queries). Write authority remains gated through verified `/api/profile/state` requests returning `pg_current_xact_id()::text` when optimistic `awaitTxId()` is adopted.

### 2.5 Dual-Key Gemini Task-Divided Failover, Security Headers & Vercel Connect Env Matrix
- **Dual-Key Failover (`web/lib/server/geminiServer.ts`):**
  - `GEMINI_API_KEY_1` handles **interactive/voice** routes (`/api/nlp/nlu`, `/api/nlp/nlg`, `/api/nlp/tts`, `/api/nlp/transcribe`).
  - `GEMINI_API_KEY_2` handles **ranking/decisions/vision** routes (`/api/share/match`, `/api/recs/decision-rerank`).
  - `withGeminiKeyFailover()` retries once on the alternate key when the primary throws HTTP `429` or `503` (never logging key values). `/api/nlp/transcribe` adds a `gemini-3.8-flash` audio fallback if `gemini-3.5-transcribe` fails; on static export or network outage, `useGeminiVoiceMic.ts` falls back to browser `SpeechRecognition`.
- **GitHub Pages → Vercel CORS Bridge (`web/lib/server/cors.ts` + `web/lib/apiClient.ts` + `web/lib/nlpClient.ts` + `web/lib/decisionClient.ts`):**
  - GitHub Pages is configured with **`build_type: "workflow"`** (deploying `web/out/` cleanly without legacy branch overwrites) and injects `NEXT_PUBLIC_VERCEL_API_URL=https://home-theatre-ai.vercel.app`.
  - Off-origin clients route `/api/profile/state/`, `/api/nlp/*/`, `/api/resolve-shared-link/`, `/api/share/match/`, and `/api/recs/decision-rerank/` (with trailing slashes to avoid `308` preflight redirects) directly to live Vercel (`dpl_5hukjCAtPYBBRd7jD9TRZ6JMJiDU`), while Vercel/localhost builds stay same-origin.
  - All `15` Next.js API routes enforce exact Origin allowlisting (`https://home-theatre-ai.vercel.app`, `https://anjanikumarkarlapati.github.io`, `http://localhost:3000`, `http://127.0.0.1:3000` — no third-party preview regex wildcard), `OPTIONS 204` preflight handling, `403` rejection for unexpected cross-origin `Origin` headers, and rate limiting with `Retry-After`. No wildcard `Access-Control-Allow-Origin: *` is emitted.
- **Unified Edge Security Headers:** `vercel.json`, `web/vercel.json` (byte-identical), `web/next.config.ts`, `docker/nginx.conf`, `docker/nginx-microservices.conf`, `k8s/ingress.yaml`, and `k8s/microservices/ingress.yaml` align on `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), geolocation=(), payment=(), usb=(), browsing-topics=(), microphone=(self)`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`, `Cross-Origin-Resource-Policy` (`same-origin` for HTML, `cross-origin` for `/api/*`), `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, `X-DNS-Prefetch-Control: off`, and scoped CSP (`default-src 'none'; frame-ancestors 'none'; base-uri 'none'` on API routes; `upgrade-insecure-requests` enabled on Vercel/K8s HTTPS, omitted on local HTTP Docker Compose).

| Variable / Credential | Scope | Provisioning Mechanism | Runtime Notes |
| --- | --- | --- | --- |
| `VERCEL_OIDC_TOKEN` | Vercel server runtime | Auto-injected by Vercel (pull locally with `vercel env pull`) | Authenticates `@vercel/connect` (`getToken()`) for short-lived scoped OAuth/API-key connectors (e.g., future GitHub/Slack/MCP triggers) without long-lived provider keys in env |
| `DATABASE_URL` | Server / backend only | Vercel Env / K8s Secret (`ht_runtime` role) | TLS Neon Postgres DSN; never exposed to client bundle |
| `CATALOG_DATABASE_URL` | CI / CronJob only | GitHub Secret (`ht_catalog_writer` role) | Scoped to catalog & embedding upserts in `weekly-update.yml` |
| `HT_JWT_SECRET` | FastAPI backend only | K8s Secret / Hosting Env (`>=32` bytes) | Fails fast on startup if missing or weak in prod |
| `NEON_REALTIME_SECRET` | Server only *(post-PG18)* | `neon env pull --service realtime` -> Vercel Env | Seals live SQL queries; never expose with `NEXT_PUBLIC_` |
| `NEON_REALTIME_URL` / `NEXT_PUBLIC_NEON_REALTIME_URL` | Public WebSocket URL *(post-PG18)* | `neon env pull --service realtime` | Safe for browser Realtime client after PG17→PG18/19 upgrade |
| `GEMINI_API_KEY_1` / `GEMINI_API_KEY_2` / `GEMINI_API_KEY` | Server / backend only | Vercel Env / K8s Secret | Sent strictly in `x-goog-api-key` header; dual-key failover |
| `NVIDIA_NIM_API_KEY` / `TMDB_API_KEY` | Server / CI only | Vercel Env / K8s Secret / GitHub Secret | Sent strictly via `Authorization: Bearer` header where supported |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Server only | Vercel Env / K8s Secret | Tier-1 rate-limit/cooldown store ahead of Neon L2 |
| `NEXT_PUBLIC_VERCEL_API_URL` / `NEXT_PUBLIC_NEON_AUTH_URL` | Public client config | GitHub Pages build vars / Vercel Env | Non-secret public HTTPS origins only |

### 2.6 Multilingual Persona & Recommendation Invariants
- Language-scoped ranking (`te`, `hi`, `en`) strictly suppresses disliked movies (`dislikes` + ratings `<= 2`), passes negative preferences (`Avoid Genres`, `Disliked Examples`, `Preferred Language`) into `buildPersonaSummary()` for `gemini-decision-2` reranking, and keeps `Dubbed Movies` unified for Telugu (`activeLang === "te"`) while excluding horror/gore from `Bedtime & Wind-Down`.

---

## 3. Three-Persona Multilingual Verification Matrix

Verified by automated suites `web/__tests__/threePersonasAndFixes.test.ts` and `web/__tests__/threePersonasSystemDesign.test.ts`:

| Persona | Language | Taste & Dislikes | Share Link Inputs Verified | Device & Sync Checks Verified |
| --- | --- | --- | --- | --- |
| **Aarav** (`guest_te_01`) | Telugu (`te`) | Likes `RRR` (Action/Thriller); dislikes `Agent` | Instagram Reel (Android `text`-embedded URL + `igsh`/`utm_source` stripped) & Threads post (`threads.net/.../post/...`) | `device_local` only; `Dubbed Movies` label; Bedtime filters horror; `HIT: The First Case` ranks #1; `Agent` excluded |
| **Priya** (`guest_hi_02`) | Hindi (`hi`) | Likes `12th Fail` (Feel-Good/Drama); dislikes `Tumbbad` (Horror) | YouTube Shorts (`?si=` stripped) & X/Twitter post | Phone ↔ Laptop HLC/LWW-Element-Set CRDT merge resolves offline add/remove deterministically; `Zindagi Na Milegi Dobara` ranks #1; `Tumbbad` excluded |
| **Daniel** (`guest_en_03`) | English (`en`) | Likes `Interstellar` (Sci-Fi/Mystery); dislikes `Knives Out` | TikTok (`vm.tiktok.com` / `tiktok.com/.../video/...`) & Facebook Video (`fb.watch` / `facebook.com`) | iOS Safari (`ios_shortcut_or_native`, `supportsWebShareTarget: false`) vs Samsung Tizen TV (`isTenFootTv: true`, Back keyCode `10009`); `Arrival` ranks #1; `Knives Out` excluded |

---

## 4. Next Implementation Steps — Superpowers TDD Execution Plan

> Full Hybrid RAG, Vector DB, and Past→Present→Future RecSys literature backing is in [RECSYS_IMPROVEMENT_RESEARCH.md](RECSYS_IMPROVEMENT_RESEARCH.md). Default NotebookLM workspace: **`Research`** (`notebooks/c378d730-701a-4956-9f96-d109304d1b64`).

### Track A — Hybrid RAG, Vector DB & RecSys v3 (TDD-gated)
1. **Task A1 (`009_hybrid_fts_and_propensity.sql`)**: Draft/apply generated `tsv tsvector ('simple')` + GIN index on `public.catalog_movies` and `propensity DOUBLE PRECISION` (`0 < p <= 1`) on `public.impressions`. *(Requires user approval before running against live Neon.)*
2. **Task A2 (Single-SQL Hybrid RRF)**: Add failing unit test + implement `hybrid_search_catalog()` in `backend/services/movie_search.py` fusing `ts_rank_cd` + `halfvec(768)` cosine distance (`1/(60+r_lex) + 1/(60+r_vec)`).
3. **Task A3 (Dual-Horizon Decay + Unfiltered Anchors)**: Update `recsys_models/_features.py` (`half_life = 5d` short-term vs `120d` long-term, completion-weighted utility) and `backend/routers/recommendations.py` (build taste vector from full catalog before applying `lang`/`platform`/`max_runtime` filters). Verify via `tests/test_recsys_models.py` + `tests/test_recsys_api.py`.
4. **Task A4 (Context-Aware LinUCB + Weight Cache + Facet MMR)**: Add `hour_bucket`, `is_weekend`, `device_class` to `recsys_models/gbdt_ranker.py`; cache fitted artifacts per `(profile_id, event_count, last_event_id)` in `backend/recsys_runtime.py`; enforce max 1 same-director/franchise in top 5 + fresh-release (`<= 30d`) residual bonus (Pinterest *Warmer for Less*, `arXiv:2512.17277`).
5. **Task A5 (Counterfactual Offline Eval Gate)**: Add clipped SNIPS & Doubly Robust estimators (Schnabel et al., `arXiv:1602.05352`) to `recsys_models/offline_eval.py` and gate champion promotion alongside Temporal CV `NDCG@10`.
6. **Task A6 (`pgvector 0.8+` Scale Trigger)**: Keep exact scan while `K < 10,000`; once `K >= 10,000`, enable `hnsw (embedding halfvec_cosine_ops)` + `SET LOCAL hnsw.iterative_scan = 'relaxed_order'`.

### Track B — Universal Device & Native Share Tracks
1. **Android screenshot sharing**: Upgrade `web/app/manifest.ts` + `sw.js` with `POST` `multipart/form-data` `params.files` (`image/*`) route handler into `/share/`.
2. **iOS Share Sheet**: Publish an Apple Shortcuts action targeting `/share/?url=...`, then add a **Capacitor v8+** wrapper with a Swift Share Extension + App Groups container.
3. **Desktop & Smart TV packaging**: Optional Tauri 2.0 desktop build; package static export for Tizen `.wgt` / webOS `.ipk`; apply `008_share_history_and_daily_bedtime.sql` to live Neon Postgres when deploying.


## 2026-12-30 Architecture Sync (`egm-lite` Drift Closure)
- **Database Security & RLS (`019_rls_indexes_and_audit_definer.sql`)**: All `23/23` `public.*` tables have `ENABLE` + `FORCE ROW LEVEL SECURITY` with tenant isolation policies (`current_setting('app.profile_id', true)` + `neondb_owner` compatibility); `ht_archive_user_data()` runs `SECURITY DEFINER SET search_path = public, pg_temp`; composite indexes added on `custom_items` and `profile_recommendations`.
- **Frontend Code Splitting & Distinct 10-Foot TV Cinema Edition**: 10 heavy modals/views in `web/app/page.tsx` are code-split via `next/dynamic({ ssr: false })`; static export (`HT_STATIC_EXPORT=1`) uses `web/scripts/build.mjs` and injects `<meta http-equiv="Content-Security-Policy">` in `web/app/layout.tsx`; GitHub TV (`https://anjanikumarkarlapati.github.io/home-theatre-ai/`) runs the OLED + Spotlight Gold 10-foot Cinema Edition (`#ht-tv-cinema-stage`, `#ht-tv-quick-dock`, `#ht-tv-mood-ribbon`, zero GPU blur, universal modal focus/TV-Back traps).
- **Cross-TV & Multi-Ecosystem Adapter**: `web/lib/platformAdapter.ts` and `web/lib/deviceProfile.ts` use unified word-boundary UA detection across Android TV, Google TV (`crkey`/`sabrina`/`boreal`), Samsung Tizen, LG webOS, Fire TV (`\baft[a-z0-9]{1,5}\b`)/Vega OS, Apple tvOS, Roku, VIDAA, Vizio SmartCast, iOS Safari, Android Chrome PWA, and Desktop.
