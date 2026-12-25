# Home Theatre AI — Unified System Design

**Last Updated:** 2026-12-24  
**Codebase Baseline:** `c978b42` + cross-platform / HLC sync / multi-platform social-link upgrades  
**Consolidated From:**
- [ARCHITECTURE_PLAN.md](ARCHITECTURE_PLAN.md)
- [DEEP_RESEARCH_AND_ROADMAP.md](DEEP_RESEARCH_AND_ROADMAP.md)
- [CROSS_PLATFORM_DEVICE_RESEARCH.md](CROSS_PLATFORM_DEVICE_RESEARCH.md)
- [SOCIAL_LINK_WATCHLIST_RESEARCH.md](SOCIAL_LINK_WATCHLIST_RESEARCH.md)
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
        SM["shareMatcher.ts\n(6 platforms + tracking strip)"]
    end

    subgraph Server["Server APIs & RecSys"]
        SLR["sharedLinkResolver.ts\n(SSRF-safe oEmbed + OG + Vision)"]
        DR["decisionClient.ts\n(/api/recs/decision-rerank)"]
        FA["FastAPI Backend (backend/)\n+ PersonalRecSysPipeline"]
    end

    subgraph Data["Storage Boundary"]
        Local["Browser localStorage\n(Guest ^guest[-_] ONLY)"]
        Neon["Neon Postgres\n(migrations 007 & 008, Google accounts)"]
    end

    MobA --> PA
    MobI --> PA
    TV --> SN
    Desk --> PA
    PA --> SW
    PA --> SM
    PA --> BC
    HLC --> BC
    SM --> SLR
    HLC --> Local
    HLC --> FA
    DR --> FA
    FA --> Neon
```

---

## 2. Core Subsystems & Implemented Modules

### 2.1 Universal Cross-Platform Adapter (`web/lib/platformAdapter.ts`)
- Detects runtime across `ios`, `android`, `android_tv`, `tizen`, `webos`, `fire_tv`, `tvos`, `desktop`, and `web`.
- Exposes explicit capability flags (`isTenFootTv`, `isMobile`, `supportsWebShareApi`, `supportsWebShareTarget`, `supportsBroadcastChannel`, `recommendedShareFlow`).
- Handles the Safari/WebKit Share Target gap explicitly: iOS routes to `ios_shortcut_or_native` (Apple Shortcuts or Capacitor v8+ Swift Share Extension with App Groups), Android routes to `web_share_target`, and desktop/TV route to `paste_or_qr`.
- Pairs with `web/lib/spatialNav.ts` (Samsung Tizen `10009`, LG webOS `461`, Android TV `4`/`GoBack`, `Escape`, O(1) rail sibling movement, velocity-adaptive scrub cadence).

### 2.2 Offline & Multi-Device Sync (`web/public/sw.js` + `web/lib/hlcSync.ts`)
- Service Worker `v2` (`ht-pwa-shell-v2`, `ht-pwa-data-v2`) serves `/data/*.json` split catalogs via **stale-while-revalidate** while bypassing `/api/*` and keeping network-first fallback for icons/manifest.
- `web/lib/hlcSync.ts` implements a deterministic **Hybrid Logical Clock (HLC)** and **LWW-Element-Set CRDT** (`createLwwSet`, `lwwAdd`, `lwwRemove`, `lwwHas`, `lwwValues`, `mergeLwwSets`) so watchlist/like/dislike/watched mutations converge deterministically across phone, laptop, and TV with zero lost offline edits.
- Same-origin tabs synchronize immediately through `createCrossTabSyncChannel()` (`BroadcastChannel`).
- Guest accounts (`^guest[-_]`) remain strictly **device-local** and are blocked from central Neon writes both in client (`getProfileStorageMode`) and database (`chk_profiles_no_guest_id` in migration `007`).

### 2.3 Multi-Platform Social Link → Watchlist (`web/lib/shareMatcher.ts` + `web/lib/server/sharedLinkResolver.ts`)
- Expanded strict HTTPS allowlist to **6 platforms**:
  - **Instagram** (`instagram.com`, `www.instagram.com`, `m.instagram.com`)
  - **Threads** (`threads.net`, `www.threads.net`, `threads.com`, `www.threads.com`)
  - **Facebook** (`facebook.com`, `www.facebook.com`, `m.facebook.com`, `fb.watch`)
  - **X / Twitter** (`x.com`, `www.x.com`, `twitter.com`, `www.twitter.com`, `mobile.twitter.com`)
  - **YouTube** (`youtube.com`, `www.youtube.com`, `m.youtube.com`, `youtu.be`)
  - **TikTok** (`tiktok.com`, `www.tiktok.com`, `m.tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com`)
- Added `canonicalizeShareUrl()` stripping tracking query parameters (`igsh`, `igshid`, `si`, `s`, `t`, `fbclid`, `tt_from`, `is_from_webapp`, `sender_device`, `feature`, `ref*`, `utm_*`) while preserving meaningful params (e.g., YouTube `v`).
- Expanded `ALLOWED_OEMBED_HOSTS` to `www.youtube.com`, `publish.twitter.com`, `www.tiktok.com`, `graph.threads.net`, and `graph.facebook.com`, plus shortcode cache prefixes (`ig:`, `threads:`, `fb:`, `x:`, `yt:`, `tt:`).
- **Meta oEmbed Reconciliation:** `ARCHITECTURE_PLAN`/`DEEP_RESEARCH` noted Meta's token/field removals, while 2026 sources note tokenless public single-post endpoints. `fetchPlatformOEmbed()` handles **both** safely: it calls `graph.facebook.com/v25.0/{instagram_oembed,oembed_post}` **only** when `META_OEMBED_TOKEN` (sent via `Authorization: Bearer` header) is set or `META_OEMBED_TOKENLESS=1` is explicitly enabled — avoiding unsolicited Graph API calls by default while keeping YouTube, X, TikTok, and Threads open and tokenless. On any refusal it degrades cleanly to Open Graph + Gemini Vision + Pending Share Inbox.
- **Security Invariants:** Strict HTTPS-only allowlists, no IP literals, manual redirect hop re-validation, `credentials: "omit"`, bounded response sizes (`300 KB` HTML / `4 MB` images), metadata-only caching, per-IP rate limiting, and non-fatal `tier: "pending"` degradation when `GEMINI_API_KEY` is absent.

### 2.4 Database Schema (`neon/migrations/007` & `008`)
- `007_google_central_vs_local_guest.sql`: enforces Google identity uniqueness, `chk_profiles_no_guest_id`, `ignored` movie list type, `profile_in_progress`, and `profile_pending_shares`.
- `008_share_history_and_daily_bedtime.sql`: adds `profile_share_history` (`url`, `source_host`, `tmdb_id`, `resolved_title`, `action IN ('auto_added', 'pending', 'removed')`) for Google accounts only.

### 2.5 Multilingual Persona & Recommendation Invariants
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
