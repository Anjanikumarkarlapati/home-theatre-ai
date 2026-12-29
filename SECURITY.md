# Security Policy — Home Theatre AI (Telugu Cinema TV)

Last reviewed: 2026-12-28 (see [docs/SECURITY_AND_REA_AUDIT.md](docs/SECURITY_AND_REA_AUDIT.md) and [docs/API_CONTRACT.md](docs/API_CONTRACT.md))

## Architecture & secret boundaries

| Item | Location | Secret? |
|---|---|---|
| TMDB API key | GitHub secret `TMDB_API_KEY` + untracked local `.env` (build-time pipeline only) | Secret |
| Gemini API key | GitHub secret `GEMINI_API_KEY` + untracked local `.env` (`x-goog-api-key` header only, never URL query string) | Secret |
| Neon Postgres DSN | Server env `DATABASE_URL` + GitHub secret for optional CD seed (never browser JS) | Secret |
| JWT signing secret | Server env `HT_JWT_SECRET` (minimum 32 bytes when `HT_ENV != "local"`) | Secret |
| AgentPhone API key | Local CLI env `AGENTPHONE_API_KEY` (never logged; sent only to `api.agentphone.to`, redirects disabled) | Secret |
| AgentPhone webhook secret | Supabase secret `AGENTPHONE_WEBHOOK_SECRET` (constant-time SHA-256 comparison) | Secret |
| Supabase service role key | Auto-injected into Edge Function runtime only (never in `voice-config.js`, `remote.html`, or client bundles) | Secret |
| Supabase anon key / URL | Public client config (`voice-config.js` / `NEXT_PUBLIC_SUPABASE_*`) for ephemeral Realtime broadcast | Public |
| TV release keystore | Replacement must be stored outside Git and supplied through GitHub secret `SIGNING_KEYSTORE_B64` | Secret; any historical key is compromised |
| Keystore passwords | GitHub secrets `SIGNING_STORE_PASS` / `SIGNING_KEY_PASS` | Secret |
| Movie catalog / social scores | Public metadata exported to `index.html` and `web/public/data/*.json` (no PII) | Public |

## Component security controls

### Next.js web app & Vercel / GitHub Pages (`web/`, `remote.html`)
- Canonical frontend (`web/`) builds as a static export (`output: "export"`) with no server secrets embedded in client bundles.
- Vercel security headers (`CSP`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `HSTS`) harden hosted responses.
- Phone companion (`remote.html`) enforces `referrer=no-referrer`, CSP, `maxlength=120`, HTTPS-only Supabase URL validation (no embedded credentials), refusal of privileged (`sb_secret_` / `service_role`) keys, CSPRNG presence keys, and allowlisted message types/languages with control-character stripping.
- Browser code never references `DATABASE_URL`, `GEMINI_API_KEY`, `TMDB_API_KEY`, or Supabase service-role credentials.

### FastAPI backend & Neon Postgres (`backend/`, `neon/`)
- Profile passwords use Argon2id hashing (`backend/auth_passwords.py`) with legacy PBKDF2 upgrade support and validated cost/iteration parameters.
- Authentication uses signed JWTs (`HT_JWT_SECRET`, issuer/audience validation, `HttpOnly; Secure; SameSite` refresh cookies; `HT_COOKIE_SECURE=false` is rejected outside `local`/`test`) with timing-oracle mitigations, `X-Expected-*` `409` mismatch + cookie-wipe checks on `/state`, and scope checks.
- Neon Auth JWT verification derives expected issuers from `NEON_AUTH_URL` or `NEON_AUTH_JWKS_URL` and enforces `NEON_AUTH_AUDIENCE` when configured.
- `llm_router.py` disables HTTP redirects (`allow_redirects=False`) and validates `NVIDIA_NIM_BASE_URL` (strict HTTPS, no userinfo/query/fragment/private IP literals) before sending provider API keys.
- FastAPI monolith and microservices set `redirect_slashes=False`, emit `X-Request-Id` and `Server-Timing`, and keep `auth-profile` free of eager ML (`numpy`/`sklearn`/`torch`) imports.
- Login/auth/social rate limiting is Redis/DB-backed (`neon/migrations/004_rate_limit_and_security.sql` + bounded L1 fallback) with `HT_TRUST_PROXY`-aware IP extraction and safe rollback on error.
- CORS disallows wildcard `*` origins (`HT_CORS_ORIGINS` allowlist).
- SQL queries use strict `%s` parameterization, with `SAVEPOINT`-guarded `halfvec(768)` exact-scan fallback in recommendations.
- Legacy Supabase schema (`supabase/migrations/20261219_single_profile_recsys.sql`) enables owner-scoped Row Level Security on all 6 tables.

### Supabase Edge Function relay (`supabase/functions/agentphone-webhook/index.ts`)
- Enforces `POST`-only requests (`405`), constant-time SHA-256 shared-secret verification (`x-webhook-secret` header preferred; `?secret=` kept for AgentPhone URL compatibility), 64 KiB streaming body cap (`413`), strict JSON object validation, ASCII control-character stripping, 120-character query cap, HTTPS `SUPABASE_URL` check, and guaranteed channel cleanup (`try/finally`).
- Broadcasts `event: "voice_query"` matching `web/lib/voicePayload.ts` and `web/app/remote/page.tsx`.

### Build pipeline, ML & tooling (`tools/`, `gemini_enrich.py`, `embeddings.py`, `recsys_models/`)
- Gemini API keys travel strictly in the `x-goog-api-key` HTTP header across all enrichment, embedding, and optional RAG explanation callers. Model identifiers and embedding dimensions are validated before constructing API URLs.
- Untrusted movie metadata and search queries passed to Gemini include explicit data-boundary instructions; LLM outputs are length-capped with control characters stripped.
- All cache/JSON writes use atomic temp-file replacement (`NamedTemporaryFile` + `os.replace`).
- `social_pulse.py` enforces year bounds and fetches RSS feeds with explicit timeouts and a 2 MiB size cap before parsing.
- `tools/setup_agentphone.py` blocks HTTP redirects, enforces HTTPS relay URLs without embedded credentials, validates country/area-code inputs, caps response sizes, and redacts webhook secrets from plan/log output.
- Recommendation and RAG critique paths enforce `year >= 2000`, `is_released`, zero hallucinated IDs, zero disliked/excluded-item leakage, word-boundary matching for short language/OTT/movie tokens, and bounded matrix dimensions on JSONB bandit state hydration (zero `pickle`).

### Android TV WebView shell (`android-tv-app/`)
- Renders only the HTTPS GitHub Pages hub (`anjanikumarkarlapati.github.io`); `usesCleartextTraffic="false"`, `allowBackup="false"`, mixed content disabled, file/content access disabled, and SafeBrowsing enabled.
- `@JavascriptInterface` bridge methods (`launchOtt`, `startVoiceSearch`, `playClickSound`, `hasVoiceSearch`) are gated on the trusted HTTPS origin.
- Off-site HTTP/HTTPS navigation is blocked; OTT launches use an allowlisted package/URI table (`tvapp://` and verified OTT schemes/hosts).
- Voice transcripts are passed through `JSONObject.quote()`.
- Note: `CookieManager.setAcceptThirdPartyCookies(webView, true)` is enabled solely for `HttpOnly; Secure; SameSite=None` refresh cookies between GitHub Pages and the HTTPS FastAPI backend.

## Accepted risks & known follow-ups

1. **Historical release keystore is compromised.** The tracked key must be removed from the working tree and Git index, and treated as compromised even after any history purge. Create a replacement key outside Git and update `SIGNING_KEYSTORE_B64`, `SIGNING_STORE_PASS`, and `SIGNING_KEY_PASS` in GitHub Actions secrets before producing a replacement-signed APK. Existing sideload installs signed by the old key may reject updates signed by a replacement key; document the reinstall path for affected devices. Do not purge Git history without separate explicit approval.
2. **Commit author email metadata**: public Git history includes personal commit email metadata; configure a GitHub `noreply` email for future commits to reduce exposure.
3. **Unpinned CDN scripts without SRI**: `remote.html` and the legacy `generate_feed.py` template load `@supabase/supabase-js@2` (and `qrcode@1.5.4` in `generate_feed.py`) from jsDelivr without Subresource Integrity hashes; pin exact versions and add verified `integrity` hashes when next updating those assets.
4. **Legacy hub vs Next.js voice event name**: `agentphone-webhook` broadcasts `voice_query` (matching `web/app/remote/page.tsx` and `web/lib/voicePayload.ts`), whereas the legacy `generate_feed.py` / `remote.html` hub listens on `event: "msg"`.

## Local release builds

```bash
export SIGNING_KEYSTORE_B64="$(base64 -w0 android-tv-app/tv-release.keystore)"
export SIGNING_STORE_PASS="…"   # from your password manager
export SIGNING_KEY_PASS="…"
bash android-tv-app/build_apk.sh
```

## Reporting

Found a security issue? Open a private GitHub security advisory (Security tab -> Report a vulnerability) rather than a public issue.
