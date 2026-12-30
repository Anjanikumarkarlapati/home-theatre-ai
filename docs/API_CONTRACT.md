# CineQ / Home Theatre AI — API Contract

Last verified: 2026-12-30 (FastAPI monolith + 3 microservices + 15 Next.js API routes; Postman v2.1 collection at `postman/cineq-api.postman_collection.json`)

## Global Conventions

- **Trailing-slash redirect policy**:
  - FastAPI (`backend/main.py`, `backend/microservices.py`): `redirect_slashes=False`. All routes use canonical non-trailing-slash paths (no 307 redirect loops that break CORS preflight).
  - Next.js (`web/next.config.ts`): `trailingSlash: true`, `skipTrailingSlashRedirect: true`. API routes handle both `/api/<route>` and `/api/<route>/` without 308 redirects.
- **Response headers**:
  - `X-Request-Id`: echoed when matching `^[A-Za-z0-9._-]{1,64}$`, otherwise generated UUID hex across **both** FastAPI and all 15 Next.js API routes.
  - `X-API-Version`: `2026-12` emitted uniformly on every FastAPI and Next.js API response.
  - `X-RateLimit-Limit` / `X-RateLimit-Remaining`: emitted on rate-limited FastAPI and Next.js endpoints (alongside `Retry-After` on `429`).
  - `X-Limit` / `X-Offset` / `X-Next-Offset`: emitted on paginated FastAPI collection reads (`/ratings`, `/lists/{list_type}`, `/addons`, `/custom-items`, `/events`).
  - `Server-Timing`: `app;dur=<ms>` (FastAPI global middleware) or `total;dur=<ms>` (Next.js AI/similar/resolve-shared-link routes including `clip_frames` and `screenshot`).
  - `X-CineQ-LLM-Tier`: `gemini` | `nim` | `cache` | `deterministic` on LLM routes (both Next.js and FastAPI).
  - `X-Accel-Buffering: no` on SSE streaming routes (`POST /api/nlp/nlg`, `POST /api/v1/nlp/nlg`).
  - `X-CineQ-Service`: `auth-profile` | `recsys` | `ai-social` on microservice apps.
  - `Cache-Control: no-store` on auth, profile, state, AI/NLP, social, recommendations, events, errors (`>=400`); `public, max-age=120..300` on FastAPI `/api/v1/catalog/search` and `/api/v1/catalog/similar/{movie_id}` (both monolith and `recsys` microservice).
  - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin` (Next.js pages use `same-origin-allow-popups` for OAuth), `Strict-Transport-Security` when `cookie_secure=True`.
- **CORS & CSRF**:
  - Strict exact origin allowlists (`HT_CORS_ORIGINS` on FastAPI, `API_ALLOWED_ORIGINS` / `API_ALLOWED_PREVIEW_ORIGINS` + exact `VERCEL_URL`/`VERCEL_BRANCH_URL` on Next.js). Wildcard `*` and `Origin: null` are rejected.
  - `Access-Control-Allow-Credentials: true` only on cookie-auth routes in Next.js (`google-session`, `local-account`, `profile/state`, `tv-pair/approve`) and FastAPI credentialed endpoints.
  - Allowed headers: `Authorization, Content-Type, X-Requested-With, X-TV-Poll-Secret, X-Expected-Profile-Email, X-Expected-Local-User, X-Expected-Profile-Id, X-Request-Id`.
  - Exposed headers: `Retry-After, X-CineQ-LLM-Tier, X-Request-Id, X-API-Version, X-RateLimit-Limit, X-RateLimit-Remaining, X-Limit, X-Offset, X-Next-Offset, Server-Timing, X-Response-Time-Ms, X-Cache`.
  - Cookie-authenticated mutations (and all `POST /api/auth/local-account/` actions) require `X-Requested-With: HomeTheatreAI` plus allowlisted `Origin`/`Referer`.
- **Session lifetimes & revocation**:
  - Next.js `ht_google_bridge` & `ht_local_session` cookies: **30-day** TTL (`BRIDGE_TTL_SEC = 2_592_000`, sliding renew at `<23d`), embedding `tv` (`token_version`) verified against `public.profiles.token_version` (15s L1 cache) and bumped on logout / household-to-Google conversion. Cross-origin JSON bearers (`bridge_token` / `local_token`) are issued ONLY for cross-origin callers with a **900s** TTL.
- **Expected-identity guard**:
  - `X-Expected-Profile-Email`, `X-Expected-Local-User`, `X-Expected-Profile-Id` mismatch returns HTTP `409`, wipes session cookie (`Max-Age=0`), and returns zero user rows (Next.js `google-session`, `profile/state`; FastAPI `GET/PUT /api/v1/profiles/{profile_id}/state`).
- **Error envelopes**:
  - FastAPI: `{"detail": "<scrubbed message>"}` (422 returns `[{"type","loc","msg"}]` with `input`/`ctx`/`url` stripped; 500 never leaks SQL/DSNs/tracebacks; 413 rejects payloads > 4 MiB; 400 rejects negative/invalid `Content-Length`).
  - Next.js: `{"error": "<message>"}` (or `{ok: false, error: "..."}` on `/api/similar` and `/api/resolve-shared-link`).
- **Authentication & Isolation**:
  - FastAPI `at+jwt` (`Authorization: Bearer`) and `rmt+jwt` (distinct audience `<aud>:remote`), HS256 >=32B secret, `tv` version check against `profiles.token_version`.
  - Neon Auth Google JWT (`verify_neon_auth_jwt` / `verifyNeonAuthBearerToken`): asymmetric algs only (`RS256`, `ES256`, `EdDSA`), `email_verified=true`, issuer derived from `NEON_AUTH_URL` or `NEON_AUTH_JWKS_URL`, optional `NEON_AUTH_AUDIENCE` check.
  - `^guest[-_]` IDs blocked from central Neon tables.

## FastAPI Endpoints

### Health (All Services)
| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/healthz` | None | Liveness probe (`{"status":"ok"}`), zero DB calls |
| GET | `/readyz`, `/health` | None | Readiness probe (`SELECT 1`), `503` on DB error, no metadata leaked |

### Auth & Profile Service (`auth-profile`, zero-ML)
| Method | Path | Auth / Guard | Request -> Response |
|---|---|---|---|
| POST | `/api/v1/auth/login` | CSRF, rate-limited (DB+Redis+L1) | `LoginRequest` -> `AuthTokenResponse` + `ht_refresh` cookie |
| POST | `/api/v1/auth/google` | CSRF, rate-limited | `GoogleAuthExchangeRequest` (`neonToken`) -> `AuthTokenResponse` (clears prior household password on conversion) |
| POST | `/api/v1/auth/refresh` | CSRF, `ht_refresh` cookie, 5s grace | -> rotated `AuthTokenResponse` (replay outside grace revokes family & bumps `token_version`) |
| POST | `/api/v1/auth/logout` | CSRF | -> `204`, revokes family, bumps `token_version`, clears cookie |
| POST | `/api/v1/auth/pairing-code` | `profile:read` (non-open) | -> `PairingCodeResponse` (`code`, `expires_in`) |
| POST | `/api/v1/auth/pair` | CSRF, global+IP rate-limited | `PairExchangeRequest` -> `AuthTokenResponse` (`rmt+jwt`) |
| GET | `/api/v1/profiles` | `profile:read` | -> `[ProfileSummaryResponse]` (caller only) |
| POST | `/api/v1/profiles` | `profile:security` (non-open) | `ProfileCreate` -> `201 ProfileSummaryResponse` (rejects `@`/guest IDs) |
| GET/PATCH/DELETE | `/api/v1/profiles/{profile_id}` | `profile:read/write/security`, owner | Profile CRUD (primary delete returns `409`) |
| GET | `/api/v1/profiles/{profile_id}/overview` | `profile:read`, owner | -> `ProfileOverviewResponse` |
| GET | `/api/v1/profiles/{profile_id}/export` | `profile:read`, owner | -> `ProfileOverviewResponse` (`no-store`) |
| GET/POST/DELETE | `/api/v1/profiles/{profile_id}/addons[/{addon_key}]` | `profile:read/write`, owner, RL | Paginated (`limit`/`offset` + `X-Limit`/`X-Offset`/`X-Next-Offset`) |
| GET/PUT/DELETE | `/api/v1/profiles/{profile_id}/ratings[/{tmdb_id}]` | `profile:read/write`, owner, RL | 1..5 stars; paginated GET; invalidates cached recs |
| GET/PUT/DELETE | `/api/v1/profiles/{profile_id}/lists/{list_type}[/{tmdb_id}]` | `profile:read/write`, owner, RL | `like`/`dislike`/`ignored`/`watchlist`/`watched`/`recommendation`; paginated GET |
| GET/PUT | `/api/v1/profiles/{profile_id}/recommendations` | `profile:read/write`, owner, RL | Batched `UNNEST` precomputed upsert |
| GET/PUT/DELETE | `/api/v1/profiles/{profile_id}/custom-items[/{tmdb_id}]` | `profile:read/write`, owner, RL | Custom JSONB items (<=4 KiB); paginated GET |
| PUT | `/api/v1/profiles/{profile_id}/password` | `profile:write` (+`profile:security` if rotating), owner | Argon2id hash, bumps `token_version`, revokes sessions (blocked on Google accounts) |
| POST | `/api/v1/profiles/{profile_id}/verify-password` | `profile:read`, owner, rate-limited | Constant-time verify + PBKDF2->Argon2id upgrade |
| GET/PUT | `/api/v1/profiles/{profile_id}/state` | `profile:read/write`, central, owner, `X-Expected-*`, RL | Batched `UNNEST` state sync; `authoritative` mode has `>=3 -> 0` mass-wipe `409` breaker across 10 collections |
| POST | `/api/v1/events/batch` | `events:write`, central, owner, RL | Batched `UNNEST` idempotent ingest (max 500), rejects spoofed `profileId` (`403`) |
| GET | `/api/v1/events` | `profile:read`, RL | Paginated caller events (`X-Limit`/`X-Offset`/`X-Next-Offset`) |
| POST | `/api/v1/impressions/batch` | `events:write`, central, owner, RL | Batched `UNNEST` idempotent impressions ingest (max 500) |

### RecSys & Catalog Service (`recsys`, read-only contract check)
| Method | Path | Auth | Schema |
|---|---|---|---|
| GET | `/api/v1/profiles/{profile_id}/recommendations/precomputed` | `recs:read`, owner | `RecommendationGenerateResponse` |
| POST | `/api/v1/profiles/{profile_id}/recommendations/generate` | `recs:read`, owner, RL | `RecommendationGenerateRequest` -> `RecommendationGenerateResponse` |
| POST | `/api/v1/profiles/{profile_id}/recommendations/retrain` | `profile:write`, owner, RL | -> `RetrainTriggerResponse` |
| GET | `/api/v1/profiles/{profile_id}/recommendations/metrics` | `recs:read`, owner | -> `OfflineEvalMetricsResponse` |
| POST | `/api/v1/profiles/{profile_id}/recommendations/evaluate` | `profile:security` (`primary` or `recsys:admin`) | -> `OfflineEvalMetricsResponse` |
| POST | `/api/v1/profiles/{profile_id}/concierge` | `recs:read` (+`concierge:llm` if `useLlm=true`), RL | `ConciergeRequest` -> `ConciergeResponse` |
| GET | `/api/v1/catalog/search` | `require_any_principal` | `?q=&lang=&limit=` -> array |
| GET/POST | `/api/v1/catalog/smart-search` | `require_any_principal`, RL | `SmartSearchRequest` -> `SmartSearchResponse` |
| GET | `/api/v1/catalog/hybrid-search` | `require_any_principal` | `?q=&lang=&limit=` -> Hybrid RAG payload |
| GET | `/api/v1/catalog/similar/{movie_id}` | `require_any_principal` | `?lang=&limit=&exclude=` + `Server-Timing`, `X-Cache` |

### AI, Assistant & Social Service (`ai-social`)
| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/api/v1/social/predict` | Public, RL (Redis -> bounded L1, proxy-aware IP) | `SocialPredictRequest` (`extra="forbid"`, `tmdb_id <= 2^31-1`) -> `SocialPredictResponse` |
| GET | `/api/v1/social/model-info` | Public | `erfp-v1` metadata |
| POST | `/api/v1/assistant/chat` | `require_any_principal`, RL | `AssistantChatRequest` -> `AssistantChatResponse` (read-only contract check) |
| POST | `/api/v1/nlp/nlu` | `require_principal` (`concierge:llm`), RL | `NluRequest` -> parsed constraints JSON (`X-CineQ-LLM-Tier: gemini`) |
| POST | `/api/v1/nlp/nlg` | `require_principal` (`concierge:llm`), RL | `NlgRequest` -> SSE `text/event-stream` (`X-CineQ-LLM-Tier: gemini`) |
| POST | `/api/v1/nlp/transcribe` | `require_principal` (`concierge:llm`), RL | `TranscribeRequest` (audio <= 3 MiB, pre-decode length check) -> `{"transcript"}` |
| POST | `/api/v1/nlp/tts` | `require_principal` (`concierge:llm`), RL | `TtsRequest` -> `audio/wav` (`X-CineQ-LLM-Tier: gemini`) |

## Next.js API Routes (All 15 Routes)

All cost-bearing LLM routes pass through `withLlmAuthAndLimits` (allowlisted `Origin` OR authenticated session JWT; pre-parse `Content-Length` + raw byte cap; distributed Redis -> Neon L2 -> L1 per-IP RPM + 300/day guest budget).

| Route | Methods | Auth / Guards | Key Headers / Notes |
|---|---|---|---|
| `/api/healthz` | GET | None | Lightweight probe `{ok: true, status: "ok"}`, `no-store`, `X-Request-Id`, `X-API-Version` |
| `/api/health/cache` | GET, OPTIONS | Origin allowlist, RL 30/min | Read-only `{ok, activeTier, upstashConfigured, neonConfigured, geminiConfigured, nimConfigured, latencyMs}` (booleans only, no key counts) |
| `/api/auth/google-session` | GET, POST, DELETE, OPTIONS | Origin allowlist, RL 60/min, CSRF on cookie/DELETE, `X-Expected-Profile-Email` (409 + wipe) | Sets 30d `ht_google_bridge` HttpOnly cookie (`tv` versioned; bumped on DELETE); returns 900s `bridge_token` only for cross-origin callers |
| `/api/auth/local-account` | POST, OPTIONS | Origin allowlist, RL 15/min, 8 KiB pre-parse cap, CSRF on all POST actions, fail-fast `HT_JWT_SECRET >= 32` | scrypt N=16384; sets 30d `ht_local_session` cookie (`tv` versioned; bumped on logout); returns 900s `local_token` only for cross-origin callers |
| `/api/auth/tv-pair` | POST, GET, OPTIONS | `POST` requires Origin; RL 20/min start, 60/min poll (L1 block shield); `X-TV-Poll-Secret` timing-safe | 6-char CSPRNG code (32-char alphabet, zero modulo bias); atomic consume |
| `/api/auth/tv-pair/approve` | POST, OPTIONS | Origin allowlist, RL 20/min, 4 KiB cap, Google auth + CSRF on cookie | Atomic CAS `pending -> approved`, 24h `tv`-versioned TV bridge token |
| `/api/profile/state` | GET, PUT, OPTIONS | Origin allowlist, RL 60/min, Google/local auth, CSRF on cookie PUT, `X-Expected-*` (409 + wipe), 512 KiB pre-parse cap | Atomic `sql.transaction` + batched `UNNEST`; `authoritative` mode enforces `>=3 -> 0` mass-wipe `409` circuit breaker across 9 collections |
| `/api/nlp/nlu` | POST, OPTIONS | `withLlmAuthAndLimits` (32 KiB, 30 RPM; authenticates Google & local sessions) | Gemini -> NIM failover; `X-CineQ-LLM-Tier: cache\|gemini\|nim`, `Server-Timing` |
| `/api/nlp/nlg` | POST, OPTIONS | `withLlmAuthAndLimits` (64 KiB, 30 RPM) | Sanitizes `body.nlu`; JSON or SSE (`X-Accel-Buffering: no`); Gemini -> NIM failover; `X-CineQ-LLM-Tier: gemini\|nim`, `Server-Timing` |
| `/api/nlp/transcribe` | POST, OPTIONS | `withLlmAuthAndLimits` (~7.25 MB, 15 RPM) | Multipart or JSON audio <= 5 MB; `X-CineQ-LLM-Tier: gemini`, `Server-Timing` |
| `/api/nlp/tts` | POST, OPTIONS | `withLlmAuthAndLimits` (16 KiB, 20 RPM) | Allowlisted voice; `X-CineQ-LLM-Tier: gemini`, `Server-Timing` |
| `/api/recs/decision-rerank` | POST, OPTIONS | `withLlmAuthAndLimits` (64 KiB, 30 RPM) | Clamps client `baseScore` to `[0.25, 0.75]`; `X-CineQ-LLM-Tier: cache\|gemini`, `Server-Timing` |
| `/api/resolve-shared-link` | POST, OPTIONS | `withLlmAuthAndLimits` (8 MiB, 20 RPM) | Modes: `link`, `screenshot`, `clip_frames`, `audio_listen`; SSRF-guarded redirects + DNS checks; `X-CineQ-LLM-Tier`, `Server-Timing` |
| `/api/share/match` | POST, OPTIONS | `withLlmAuthAndLimits` (64 KiB, 25 RPM) | Rejects non-movie Reels; `X-CineQ-LLM-Tier: gemini`, `Server-Timing` |
| `/api/similar` | GET, OPTIONS | Origin check (403 on bad Origin), RL 60/5min | `?q=` search or `?tmdbId=&mode=&limit=`; `Server-Timing`, `X-Response-Time-Ms`, `X-Cache` |
