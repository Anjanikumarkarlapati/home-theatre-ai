# Home Theatre AI — Whole-System Architecture & Security Specification

**Date:** 2026-12-21  
**Status:** Proposed (Ready for Plan Execution)  
**Baseline Repo Commit:** `b61da38` (`c:\Users\anjan\Desktop\TV\home-theatre-ai`)  
**Implementation Sub-Plans:**
1. [`docs/superpowers/plans/2026-12-21-01-contracts-and-bridge-fixes.md`](../plans/2026-12-21-01-contracts-and-bridge-fixes.md) — Canonical contract, TV bridge, API route mismatch, voice relay, Muse/refit/pulse bugs
2. [`docs/superpowers/plans/2026-12-21-02-jwt-profile-auth.md`](../plans/2026-12-21-02-jwt-profile-auth.md) — RFC 8725 JWT auth, Argon2id upgrade, `HttpOnly` refresh rotation, pairing codes, endpoint hardening
3. [`docs/superpowers/plans/2026-12-21-03-feedback-loop-and-tv-ux.md`](../plans/2026-12-21-03-feedback-loop-and-tv-ux.md) — Degraded-mode state machine, opt-in sync flush, dwell-gated TV impressions, inline dismiss, director cap
4. [`docs/superpowers/plans/2026-12-21-04-surface-recsys-and-velocity.md`](../plans/2026-12-21-04-surface-recsys-and-velocity.md) — Per-surface rankers, canonical entity dedup, 24h vs 7d trending velocity, `frontend/` retirement
5. [`docs/superpowers/plans/2026-12-21-05-gated-ml-and-ci-deploy.md`](../plans/2026-12-21-05-gated-ml-and-ci-deploy.md) — `profile_model_state` caching, gated CV/calibration, HTTPS backend CI/deploy, keystore rotation runbook

---

## 1. Executive Summary & Architectural Goals

`home-theatre-ai` serves a ~1,302–1,324 title multilingual (Telugu, Hindi, English) movie catalog across a static Next.js 15 web hub (`web/`), an Android TV WebView APK (`android-tv-app/`), a legacy single-file TV hub (`index.html`), and a phone QR voice remote (`web/app/remote/page.tsx`). An optional FastAPI + Neon Lakebase Postgres 17 backend provides multi-profile persistence, event logging, hybrid vector/ML recommendations, and concierge search.

This architecture upgrades the system without premature distributed infrastructure:
1. **Modular Monolith over Microservices** (Fowler *Monolith First*): one FastAPI backend, one Neon Postgres 17 database with exact `halfvec(768)` scan (`<10k` items), zero Redis/Kafka/separate vector DB.
2. **Surface-Separated 6-Stage Recommendation Funnel** (Meta/Instagram AI System Cards + `xai-org/x-algorithm` blueprint): `QueryHydrate -> Multi-Source Retrieve -> Candidate Hydrate -> Cheap Pre-Score Filter -> Multi-Action/Value Score -> Selector & Diversity Rerank -> Async SideEffect`.
3. **Zero-Secret Static Edge + Real Server-Side JWT Auth** (RFC 8725 + OAuth 2.1 BCP + FastAPI `PyJWT` / `pwdlib[argon2]`): eliminate all hardcoded default hashes and `NEXT_PUBLIC_*` / `VITE_*` tokens; separate `open`, `password`, and `remote` scopes.
4. **Local-First Degraded-Mode Resilience**: static GitHub Pages and the Android TV APK remain fully usable with zero outbound telemetry when offline, unconfigured, or awaiting opt-in sync consent.

---

## 2. Canonical Cross-Plan Contract

Every sub-plan locks to these exact identifiers and values (persisted in `shared/recsys_contract.json`):

| Key | Value | Notes |
|---|---|---|
| `primary_profile_id` | `"primary"` | Transparently migrates legacy local `"anjani"` in `web/lib/profileStore.ts` |
| `recency_half_life_days_long` | `180` | Floor `0.55` (long-term taste profile) |
| `recency_half_life_days_short` | `45` | Floor `0.20` (short-term session/recent taste window) |
| `daily_rotation_band_width` | `0.16` | Deterministic daily tie-break band |
| `preview_debounce_ms` | `400` | D-pad focus preview debounce |
| `dwell_impression_ms` | `1500` | Minimum TV card focus dwell before emitting an impression |
| `min_release_year` | `2000` | CI-enforced floor across all languages |
| `director_fatigue_cap_per_rail` | `2` | Max titles per director/franchise in a single rail |
| `max_event_meta_bytes` | `4096` | Max serialized UTF-8 byte length of `EventIn.meta` / `CustomItemUpsert.payload` |
| `local_event_ring_capacity` | `2000` | Soft cap (evict synced oldest first); hard cap `5000` |

**Shared Cross-Layer Types:**
- `SyncMode = "LOCAL_ONLY" | "ONLINE_DEGRADED" | "ONLINE_SYNCED"`
- `SurfaceId = "home" | "muse" | "continue_watching" | "weeknight_sub2h" | "trending_velocity" | "because_you_watched"`
- `VoiceCommandPayload = { type: "voice_query", query: string, ts: number, source: "remote" | "agentphone" }`
- Ranking functions: `rankSurface` (TypeScript) / `rank_surface` (Python)
- Entity dedup functions: `canonicalEntityId` (TypeScript) / `canonical_entity_id` (Python)
- Backend principal: `Principal(profile_id: str, auth_level: Literal["open", "password", "remote"], scopes: frozenset[str], token_version: int)`

---

## 3. C4 Architecture Diagrams

### 3.1 C4 Level 1 — System Context

```mermaid
flowchart TB
    TVU["Living-Room TV User<br/>(D-Pad / Voice)"]
    WEBU["Desktop / Mobile User<br/>(Browser)"]
    PHU["Phone QR Remote User<br/>(Voice / Control)"]
    SYS["Home Theatre AI<br/>(Static Hub + Optional Sync API)"]
    TMDB["TMDB Metadata API"]
    GEM["Gemini API<br/>(Optional Concierge / Enrichment)"]
    SUPA["Supabase Edge / Realtime<br/>(Optional Voice Relay)"]
    OTT["Subscribed OTT Apps<br/>(Deep Links)"]

    TVU -->|"D-pad, voice, OTT launch"| SYS
    WEBU -->|"Browse, rate, dismiss"| SYS
    PHU -->|"6-char QR pair -> remote commands"| SYS
    SYS -->|"Deep link intents"| OTT
    SYS -.->|"Offline weekly enrich"| TMDB
    SYS -.->|"Circuit-broken optional calls"| GEM
    SYS -.->|"Optional voice command relay"| SUPA
```

### 3.2 C4 Level 2 — Container Diagram

```mermaid
flowchart TB
    subgraph Offline["Offline Catalog & Eval Pipeline (GitHub Actions / CLI)"]
        GF["generate_feed.py + social_pulse.py + recommender.py"]
        EMB["embeddings.py (768d int8 -> halfvec)"]
        ENRICH["agent_reach_sources.py / gemini_enrich.py /<br/>genre_expansion.py / telugu_classifier.py"]
        EXP["tools/export_web_catalog.py<br/>-> web/public/data/*.json + index.html"]
    end

    subgraph Edge["Static Edge & Native Shell (Zero Secrets in Bundle)"]
        GHP["GitHub Pages: web/<br/>(Next.js 15 static export)"]
        APK["Android TV APK (MainActivity.java)<br/>Loads HTTPS GitHub Pages + HTAndroidBridge<br/>(CookieManager 3rd-party cookies, no file://, no cleartext)"]
        RMT["Phone Remote: web /remote<br/>(in-memory rmt+jwt)"]
        LEG["Legacy TV Hub: index.html<br/>(Strangler Fig parity -> deprecate frontend/ Vite)"]
    end

    subgraph Backend["FastAPI Modular Monolith (HTTPS Required in Non-Local)"]
        AUTH["auth/ (PyJWT, pwdlib Argon2id,<br/>pairing_codes, lockout limiter)"]
        CAT["catalog/ + recommendations/<br/>(6-stage funnel, train_models=False)"]
        EVT["events/ (idempotent batch,<br/>fresh-conn BackgroundTasks SideEffects)"]
        CON["concierge/ (Agentic RAG,<br/>Cache-Aside + Circuit Breaker)"]
    end

    subgraph Data["Persistence & External"]
        NEON[("Neon Lakebase Postgres 17<br/>profiles (+token_version), profile_sessions,<br/>pairing_codes, user_events, impressions (+client_impression_id),<br/>catalog_embeddings halfvec(768), profile_model_state")]
        EXT["TMDB / Gemini / Optional Supabase Voice"]
    end

    ENRICH --> GF --> EMB --> EXP
    EXP --> GHP & LEG
    APK -->|"Loads HTTPS"| GHP
    GHP & APK -->|"HTTPS Bearer at+jwt + HttpOnly ht_rt cookie<br/>(X-Requested-With: HomeTheatreAI)"| AUTH & CAT & EVT & CON
    RMT -->|"HTTPS Bearer rmt+jwt (remote:control only)"| AUTH
    AUTH & CAT & EVT & CON --> NEON
    CON -.->|"Circuit Breaker"| EXT
```

### 3.3 C4 Level 3 — Backend & 6-Stage Recommendation Funnel Component View

```mermaid
flowchart LR
    REQ["HTTP Request<br/>(surface, filters, Principal)"] --> QH["0. Query Hydration<br/>(long 180d + short 45d taste,<br/>dismissed/seen, session window)"]
    QH --> SRC["1. Multi-Source Retrieval<br/>(In-pool taste + Cross-lang Muse +<br/>Continue Watching + Trending Velocity)"]
    SRC --> HYD["2. Candidate Hydration<br/>(metadata, halfvec(768) exact cosine,<br/>canonical_entity_id, velocity delta)"]
    HYD --> F1["3a. Cheap Universal Filters<br/>(entity dedup, year >= 2000,<br/>released, seen/dismissed)"]
    F1 --> F2["3b. Surface / User Filters<br/>(OTT sub, runtime cap, family-safe;<br/>Muse bypasses lang filter only)"]
    F2 --> SC["4. Deterministic Scorer<br/>(Stage 0 / cached profile_model_state;<br/>per-surface weights; gated multi-action)"]
    SC --> SEL["5. Selector & Diversity Rerank<br/>(MMR + director cap <= 2 +<br/>'why this?' evidence anchor)"]
    SEL --> RESP["JSON Response<br/>(items + muse_discoveries + badges)"]
    SEL -.->|"fresh DB conn<br/>(post-teardown safe)"| SE["6. Async SideEffects<br/>(dwell-gated impressions,<br/>idempotent events, eval logs)"]
```

**FastAPI Lifecycle Constraint:** Per FastAPI `>=0.106.0` semantics, `yield` dependency teardown executes *before* `BackgroundTasks`. Therefore Stage 6 SideEffects receive only serializable primitives (profile ID, item IDs, surface, scores) and open a fresh connection from `psycopg_pool` — never reusing `Depends(get_conn)`.

---

## 4. Degraded-Mode State Machine (Offline vs Online Contract)

```mermaid
stateDiagram-v2
    [*] --> LOCAL_ONLY
    LOCAL_ONLY --> ONLINE_SYNCED: Opt-in sync ON + /health OK + valid JWT
    LOCAL_ONLY --> ONLINE_DEGRADED: Opt-in sync ON + backend unreachable / refresh fail
    ONLINE_SYNCED --> ONLINE_DEGRADED: Network error / 5xx / timeout / 401 refresh fail
    ONLINE_DEGRADED --> ONLINE_SYNCED: Exponential backoff retry succeeds + JWT valid
    ONLINE_SYNCED --> LOCAL_ONLY: User toggles sync OFF or logs out
    ONLINE_DEGRADED --> LOCAL_ONLY: User toggles sync OFF or logs out
```

| Mode | Auth Behavior | Ranking Engine | Event / Impression Storage | Outbound Network |
|---|---|---|---|---|
| **`LOCAL_ONLY`** | Local profile switcher UX (**explicitly labeled household privacy screen, NOT cryptographic auth**) | Static `/data/catalog-*.json` + `tasteEngine.ts` (`shared/recsys_contract.json`) | Local ring buffer (`2000` soft / `5000` hard, never drops unsynced first) | **0** `/api/v1/*` requests |
| **`ONLINE_DEGRADED`** | Retains last valid local view; shows non-blocking "Offline — queued locally" banner on protected writes | Seamless fallback to local `tasteEngine.ts` over cached catalog JSON | Append to local outbox with backoff; never discard unacknowledged `client_event_id`s | Periodic `/health` + refresh retry only |
| **`ONLINE_SYNCED`** | In-memory `at+jwt` (`15m`) + rotating `HttpOnly` `ht_rt` cookie (`30d`); `Principal.profile_id` strictly scopes all routes | Server 6-stage funnel (`train_models=False`, cached `profile_model_state`) with local fallback on latency budget breach | Batched idempotent `POST /api/v1/events/batch` + `impressions/batch`; prune ONLY server-acked IDs | HTTPS API calls with `credentials: "include"` |

---

## 5. Production JWT Auth & Profile/Password Security Architecture

### 5.1 Library Stack (Pinned in `requirements-backend.txt`)
- **`PyJWT>=2.9.0`**: Actively maintained JWT library (replaces abandoned `python-jose`).
- **`pwdlib[argon2]>=0.2.1`**: FastAPI's current recommended password-hashing library using Argon2id (replaces unmaintained `passlib`).
- **`psycopg_pool>=3.2.0`**: Connection pooling for FastAPI routes and fresh-connection `BackgroundTasks`.
- **Transparent PBKDF2-to-Argon2id Migration**: Existing `pbkdf2_sha256$<iters>$<salt>$<dk>` hashes remain verifiable via constant-time fallback strictly inside `verify_and_upgrade_password()`. On successful verify, the server immediately returns a fresh Argon2id hash and updates `profiles.password_hash` in Postgres.
- **Eliminate Hardcoded Defaults & Public Secrets**:
  - Remove `PRIMARY_DEFAULT_HASH` from all 4 files (`backend/auth_passwords.py`, `neon/schema.sql`, `web/lib/passwordHash.ts`, `frontend/src/passwordHash.js`).
  - Remove `NEXT_PUBLIC_API_TOKEN`, `VITE_API_TOKEN`, and `NEXT_PUBLIC_FIXED_PAIR_CODE` completely.

### 5.2 RFC 8725 JWT Specification
- **Signing algorithm**: Fixed server-side allowlist `algorithms=["HS256"]` using a `>=256`-bit CSPRNG secret (`HT_JWT_SECRET`). Reject `alg: "none"`, `jku`, `x5u`, and any dynamic header-driven algorithm selection (prevents algorithm/key confusion).
- **Explicit header typing (`typ`)**:
  - Access tokens: `typ: "at+jwt"`, `aud: "home-theatre-ai-web"`, `exp: now + 900s` (`15m`).
  - Phone remote tokens: `typ: "rmt+jwt"`, `aud: "home-theatre-ai-remote"`, `exp: now + 7200s` (`2h`).
- **Required validated claims (`leeway=10s`)**: `iss="home-theatre-ai-api"`, `aud`, `sub` (profile ID matching `^[a-zA-Z0-9_-]{1,64}$`), `iat`, `nbf`, `exp`, `tv` (`profiles.token_version` checked via indexed PK read), `auth_level` (`"open" | "password" | "remote"`), `scopes`.

### 5.3 Privilege Matrix (Open vs Password vs Remote)

| `auth_level` | Issued By | `scopes` | Allowed | Denied (`403`) |
|---|---|---|---|---|
| **`open`** | `POST /api/v1/auth/open-session` (only when `password_hash IS NULL`, IP rate-limited) | `profile:read`, `profile:write`, `events:write`, `recs:read` | Own profile read/update, ratings, lists, events, impressions, deterministic recs (`use_llm=false`) | Any other `profile_id`, `password:change`, `profile:security`, `profile:delete`, pairing code creation for protected profiles, paid `use_llm=true` concierge |
| **`password`** | `POST /api/v1/auth/login` (Argon2id verify, `5` fails / `15m` lockout per `(profile_id, ip)`) or `POST /api/v1/auth/profiles` | Adds `profile:security`, `concierge:llm`, `pairing:create` | Full CRUD on **own** `profile_id` only, password change, profile delete, pairing code generation, LLM concierge | Any cross-`profile_id` read/write (`sub != target_profile_id` -> `403`) |
| **`remote`** | `POST /api/v1/auth/pair` (consumes single-use hashed 6-char CSPRNG code, `ttl=120s`) | `remote:control` | Sending remote navigation/voice commands scoped to `device_id` / `profile_id` | Watch history, events, ratings, profile mutations, refresh token issuance |

### 5.4 Verified Android TV WebView & Cookie Transport (No Spoofable Headers)
Live inspection of `android-tv-app/src/com/hometheatre/ai/tv/MainActivity.java:122-127,152-158` and `AndroidManifest.xml:51` confirms:
- The TV APK does **NOT** load `file://` URLs (`setAllowFileAccess(false)`). It loads **HTTPS GitHub Pages** (`PAGES_HOST`), with `MIXED_CONTENT_NEVER_ALLOW` and `usesCleartextTraffic="false"`.
- Therefore **`WebViewAssetLoader` is NOT needed**.
- Instead, the FastAPI backend **must run over HTTPS** in non-local deployments, and `MainActivity.java` enables `CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)` so the TV WebView shares the exact same secure transport as Web:
  - **Access JWT (`15m`)**: held **in JS memory only** (never `localStorage`).
  - **Refresh Token (`30d`)**: opaque 256-bit CSPRNG token stored **only as SHA-256 hex digest** in `profile_sessions`, delivered exclusively via `ht_rt` cookie (`HttpOnly; Secure; SameSite=None; Path=/api/v1/auth`). *(Never add a client-selectable header like `X-HT-Transport` to return refresh tokens in JSON — any XSS payload could spoof it and exfiltrate the refresh token.)*
  - **CSRF + CORS Protection**: `CORSMiddleware` uses `allow_credentials=True` with an **exact origin allowlist** (never `*`), and allows `X-Requested-With`. State-changing cookie routes (`/auth/refresh`, `/auth/logout`) require BOTH an exact allowlisted `Origin` header AND `X-Requested-With: HomeTheatreAI`.

### 5.5 Refresh Token Rotation & Auth Sequences

```mermaid
sequenceDiagram
    autonumber
    participant C as Web / Android TV WebView
    participant API as FastAPI /api/v1/auth
    participant DB as Neon Postgres 17
    C->>API: POST /login {profile_id, password}
    API->>DB: Check lockout + SELECT password_hash, token_version
    API->>API: verify_and_upgrade_password() (Argon2id or PBKDF2->Argon2id)
    API->>DB: Revoke prior cookie family (if any) + INSERT profile_sessions (family_id, SHA256(rt))
    API-->>C: 200 {access_token (15m), expires_in, auth_level} + Set-Cookie ht_rt (HttpOnly; Secure; SameSite=None)
    C->>API: POST /api/v1/events/batch (Authorization: Bearer access_token)
    API->>API: Verify HS256 sig, iss, aud, typ="at+jwt", exp, tv==DB.tv, ev.profile_id==sub
    API-->>C: 200 {status, received, inserted, duplicates}
    Note over C,API: Access JWT expired -> silent refresh (single-flight client mutex)
    C->>API: POST /api/v1/auth/refresh (Cookie: ht_rt, Origin allowlisted, X-Requested-With: HomeTheatreAI)
    API->>DB: SELECT ... FOR UPDATE by SHA256(ht_rt)
    alt is_used == true and outside 5s grace window
        API->>DB: UPDATE profile_sessions SET revoked = TRUE WHERE family_id = ?
        API-->>C: 401 Session Revoked (replay detected)
    else is_used == true and within 5s grace window
        API-->>C: 200 {access_token} (idempotent concurrent tab retry)
    else Valid unused token
        API->>DB: Mark is_used=TRUE, used_at=now(), child_token_hash + INSERT child row (same family_id)
        API-->>C: 200 {access_token} + Set-Cookie rotated ht_rt
    end
```

```mermaid
sequenceDiagram
    autonumber
    participant TV as TV Hub (auth_level: open|password)
    participant API as FastAPI /api/v1/auth
    participant DB as Neon Postgres 17
    participant PH as Phone QR Remote (/remote)
    TV->>API: POST /api/v1/auth/pairing-code {device_id} (Bearer at+jwt)
    API->>DB: INSERT pairing_codes (SHA256(6-char code), profile_id, device_id, expires_at=+120s)
    API-->>TV: 200 {code, expires_in: 120} -> render QR
    PH->>API: POST /api/v1/auth/pair {code, device_id} (rate-limited)
    API->>DB: SELECT ... FOR UPDATE WHERE code_hash=? AND used=FALSE AND expires_at > now()
    API->>DB: UPDATE pairing_codes SET used = TRUE
    API-->>PH: 200 {remote_token (typ=rmt+jwt, aud=remote, scope=[remote:control], 2h)}
    PH->>API: Voice/control command (Bearer rmt+jwt)
```

---

## 6. Data Schema Overview & Migration (`neon/migrations/002_jwt_auth.sql`)

Existing 11 tables in `neon/schema.sql` remain intact (`profiles`, `profile_addons`, `profile_movie_lists`, `profile_recommendations`, `user_events`, `impressions`, `profile_model_state`, `catalog_embeddings`, `custom_items`, `profile_ratings`, `catalog_movies`).

**Additive Security Migration:**
- `profiles`: `ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;` (remove hardcoded PBKDF2 default hash from seed).
- `profile_sessions`: `id UUID PK`, `family_id UUID NOT NULL`, `profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE`, `token_hash TEXT NOT NULL UNIQUE`, `is_used BOOLEAN NOT NULL DEFAULT FALSE`, `used_at TIMESTAMPTZ`, `child_token_hash TEXT`, `revoked BOOLEAN NOT NULL DEFAULT FALSE`, `expires_at TIMESTAMPTZ NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- `pairing_codes`: `id UUID PK`, `code_hash TEXT NOT NULL UNIQUE`, `profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE`, `device_id TEXT NOT NULL`, `used BOOLEAN NOT NULL DEFAULT FALSE`, `expires_at TIMESTAMPTZ NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- `impressions`: `ADD COLUMN IF NOT EXISTS client_impression_id TEXT;` + partial unique index `uq_impressions_profile_client_id ON public.impressions (profile_id, client_impression_id) WHERE client_impression_id IS NOT NULL`.
- Cleanup job query (run opportunistically / scheduled): purge `profile_sessions` where `expires_at < now()` or `revoked = TRUE` older than 7 days, and expired `pairing_codes`.

---

## 7. CI/CD & Deployment Architecture

Existing 7 workflows stay focused (`ci.yml`, `_python-tests.yml`, `ui-tests.yml`, weekly catalog update, Pages deploy, APK build, etc.). Key additions handled in Plan 05:
1. **`backend-ci-deploy.yml`**: Runs `py_compile`, backend/auth `pytest`, builds container image, and deploys FastAPI behind **HTTPS** TLS termination with required env vars (`DATABASE_URL`, `HT_JWT_SECRET`, `HT_ENV=production`, `HT_CORS_ORIGINS`). No fallback to unauthenticated mode when `HT_ENV != "local"`.
2. **Keystore & Secret Hygiene**: `android-tv-app/tv-release.keystore` is tracked in git — Plan 05 adds a runbook to untrack and rotate safely without breaking existing APK update signatures unexpectedly.

---

## 8. ADR 001 — Architectural Decisions & Verified Reference Sources

| Decision | Choice | Why | Reference Source |
|---|---|---|---|
| **Backend topology** | Modular Monolith (`FastAPI` + `Neon Postgres 17`) | Avoids microservice premium at ~1.3k–10k items | Fowler *MonolithFirst* (`martinfowler.com`); `codenamev/ai-software-architect` |
| **Legacy convergence** | Strangler Fig + ACL (`shared/recsys_contract.json`, retire `frontend/`) | Eliminates 3-way drift without risky big-bang rewrite | Fowler *StranglerFigApplication*; [Azure ACL](https://learn.microsoft.com/en-us/azure/architecture/patterns/anti-corruption-layer); [Microservices.io ACL](https://microservices.io/patterns/anti-corruption-layer.html) |
| **Vector storage** | Exact `halfvec(768)` scan in Neon Postgres | `1.0` recall faster than HNSW below `10k` rows; co-located SQL+vectors | [GCP AI/ML Architecture](https://cloud.google.com/architecture/ai-ml) (AlloyDB/Cloud SQL co-location) |
| **Read/write separation & resilience** | CQRS + Cache-Aside + Circuit Breaker | Separates hot ranking from event ingestion; protects optional Gemini/TMDB | [Azure CQRS](https://learn.microsoft.com/en-us/azure/architecture/patterns/cqrs), [Cache-Aside](https://learn.microsoft.com/en-us/azure/architecture/patterns/cache-aside), [Circuit Breaker](https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker), [Event-Driven](https://learn.microsoft.com/en-us/azure/architecture/guide/architecture-styles/event-driven) |
| **Offline ML gating** | Versioned `profile_model_state` + `stage1_gate_ready` CV | Blocks hot-path overfitting/refit lag | [Azure MLOps](https://learn.microsoft.com/en-us/azure/architecture/reference-architectures/ai/mlops-mlflow) |
| **Ranking funnel** | Surface-separated 6-stage funnel + multi-action value model | Matches verified industry separation & async side-effects | Meta Engineering (*Explore 2019/2023*, *Journey to 1000 models*, *HSTU ICML 2024* concept only); Meta Transparency Center AI System Cards; `github.com/xai-org/x-algorithm` (`HomeMixer`/`Thunder`/`Phoenix`/`SideEffect`) |
| **LLM agents** | Async concierge/explanation only (`agentic_rag.py`, `muse_agent.py`) | Never put multi-agent LLMs on hot ranking path | `github.com/sarwarbeing-ai/Agentic_Design_Patterns`; [AWS Architecture Center](https://aws.amazon.com/architecture/) |
| **Repo architecture tooling** | Mermaid in `docs/superpowers/` + optional DeepWiki/GitDiagram MCP | Low-drift docs directly beside code | `https://mcp.deepwiki.com/mcp` (`docs.devin.ai`), `https://gitdiagram.com/mcp`, `ai-architect.tools/codebase` |
| **JWT & password hashing** | `PyJWT` + `pwdlib[argon2]` + `HttpOnly` RT rotation | Official FastAPI security stack; RFC 8725 & OAuth 2.1 compliant | FastAPI security docs; RFC 8725; OAuth 2.1 BCP |

*(Note on proprietary Meta constants: exact weights, creator caps, and freshness half-lives are `[INFERRED/UNAVAILABLE]` publicly and are NOT claimed or copied as Meta numbers.)*

---

## 9. Market Failure Matrix & YAGNI Cut List

| Competitor / Engine | Key Failure Mode Solved by `home-theatre-ai` |
|---|---|
| Netflix / Prime / JioHotstar | Filter bubble + placebo thumbs-down + D-pad autoplay poisoning + rent/buy clutter + duplicate dubbed tiles |
| Plex / Jellyfin / Stremio | Forced cloud telemetry or static rows or brittle multi-addon chains |
| Trakt / Letterboxd / JustWatch / TMDB | No room/mood context, black-box popularity bias, static cumulative "Popular" instead of 24h vs 7d velocity |
| Gorse / Recombee / TFRS / LightFM / naive `pgvector` RAG | Multi-store ops overhead, SaaS PII lock-in, Python 3.12+ breakage (LightFM), post-filter starvation & LLM latency |

**Explicitly Deferred / Rejected (YAGNI at 1.3k–10k items):**
- HNSW / `hnsw.iterative_scan` rebuilds
- Microservices split, Redis, Kafka, ARQ, Transactional Outbox, separate vector DB
- HSTU 1.5T-param transducers, Andromeda GPU hierarchical tree indexing, live online GPU training, ad auctions
- `WebViewAssetLoader` (APK already loads HTTPS GitHub Pages)
- Client-header refresh-token downgrade (`X-HT-Transport`)
- LightGBM or `CalibratedClassifierCV` ranking before `stage1_gate_ready` (`>=500` labeled rows, `>=50` negatives)
