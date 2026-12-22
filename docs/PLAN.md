# Home Theatre AI — Build Plan

## Phase 1: current architecture and confirmed findings

Repository `HEAD` is `06e2338`, after the cited `f0ceec7` review. The `web/` app is Next.js with `output: "export"`; FastAPI is in `backend/`; Postgres DDL and migrations are in `neon/`; and the Android TV app is a WebView shell. `frontend/` is deprecated. There is no `docs/implementation_plan.md` in the checkout; the supplied `C:\Users\anjan\Downloads\implementation_plan (1).md` is the voice plan and is incorporated below.

The current sign-in addition is Neon Auth / Better Auth Google OAuth (`web/lib/neonAuth.ts`, `web/app/page.tsx`). It associates a Google user ID with a browser profile. It does not issue a household-scoped FastAPI session or provide the target ownership boundary. The app still exposes `POST /api/v1/auth/open-session`; `GET /api/v1/auth/profiles` queries the global profile table without authentication; and `/api/v1/profiles` uses profile-scoped tokens rather than household membership. These findings need to be replaced by server-verified Google identity and household authorization.

Confirmed from code: `android-tv-app/tv-release.keystore` is tracked; `SECURITY.md` calls the tracked copy an accepted risk; `web/next.config.ts` is a static export; Vercel CSP contains wildcard hosts and `media-src 'self'`; `web/lib/authClient.ts` falls back to `http://127.0.0.1:8000`; the web password helper uses 100,000 PBKDF2 rounds and accepts one-character passwords; the phone remote uses public Supabase Realtime while the app does not provide an authenticated household relay; and the schema seeds a global `primary` profile named Anjani. Local profile data is browser storage and is not a security boundary. Google Auth present in the current commit is not sufficient for the proposed product.

The working tree already contains user edits in `graphify-out/`, `web/tsconfig.tsbuildinfo`, `working.md`, and `scratch/`. Preserve those files. Do not stage them as part of this work.

## Target architecture

- One production origin serves the static Next.js export and proxies `/api/*` to FastAPI. GitHub Pages cannot provide that proxy or the configured response headers, so it cannot be the authenticated production host. Select one canonical Vercel domain and redirect/retire the Pages deployment after an approved release.
- Google Identity Services runs only in regular browsers. FastAPI issues a single-use nonce and validates the Google ID token signature, issuer, audience, expiry, and nonce. Identity is keyed by Google `sub`. The server then issues a short-lived in-memory access token and rotating `Secure; HttpOnly; SameSite=Lax` refresh cookie. No Google sign-in UI runs in Android WebView.
- A household is the authorization tenant. Members are Google identities with owner/adult roles; viewing profiles belong to a household and are not logins; devices represent signed-in clients. Every profile, rating, list, event, recommendation, import, and relay query derives `household_id` from the verified server principal and checks profile membership in SQL.
- TV authorization uses a short-lived one-time device code flow. TV retains the secret device code, displays the human code and QR, and polls. A member signs in on `/activate`, checks TV details/code, then explicitly approves or denies with CSRF protection. Store only hashes of codes and invites; rate-limit issuance, approval, and polling.
- Guest mode remains local-only. Queued account data is tagged with a stable household identity and cannot replay under another account. The import is explicit, idempotent, supports removal events, and uses server-validated ordering timestamps.
- NLP runs once in FastAPI. Static web calls same-origin `/api/nlp/*`, rewritten to `/api/v1/nlp/*`. All four calls require a signed-in member, per-household limits, and a daily cost cap. Audio is at most 3 MB and 15 seconds; no audio is stored. NLU model comes from `GEMINI_NLU_MODEL`; verify availability and use a currently listed Flash-Lite model if `gemini-helium` cannot be called. Code enforces the exact Indian OTT unavailability sentence. Show a first-use notice that audio and queries are sent to Google.
- Keep the existing warm dark palette and `web/lib/spatialNav.ts`. Replace the duplicate voice UI with one reply card. Phone remote traffic uses an authenticated backend relay with TV acknowledgement. TV native bridge accepts only the selected production origin.

## Database migration

Add a forward migration under `neon/migrations/` and a matching rollback script. Create `households`, `members`, `devices`, `device_codes`, and `invites`; add `household_id` to `profiles`; and link sessions to members/devices while retaining refresh-token family rotation/reuse revocation. Add foreign keys, unique constraints, indexes for household-scoped lookups, expiry/use fields and code hashes. Update dependent tables and every backend query so tenant isolation is enforced in SQL. Do not trust any client-supplied household ID.

Backfill existing profiles and related data into one owner household using the existing owner’s verified Google `sub` after the owner is identified. Make the backfill a separately reviewable, repeatable operation with a dry-run/count report. Do not run it against a live database without explicit approval. Rollback must be safe only before household data is created; document that limitation and do not silently discard tenant data.

## Files likely to change

- Auth and authorization: `backend/routers/auth.py`, `backend/auth_deps.py`, `backend/auth_tokens.py`, `backend/config.py`, `backend/schemas.py`, new backend auth/household/device routers and services, and related auth tests.
- Data: `neon/schema.sql`, new `neon/migrations/*`, rollback SQL, migration/backfill instructions, and all profile/event/recommendation query modules under `backend/routers/`.
- Web auth/session/API: `web/lib/neonAuth.ts`, `web/lib/authClient.ts`, `web/lib/apiClient.ts`, `web/lib/profileStore.ts`, `web/app/page.tsx`, `web/app/layout.tsx`, login/setup/account/profile/activation screens, and web tests.
- Hosting/security: root and `web/vercel.json`, `web/next.config.ts` if needed, `.env.example` files, deployment workflows, `SECURITY.md`, and `README.md`. Keep static export; do not add Next.js NLP route handlers.
- TV/remote: Android `MainActivity` and manifest, TV WebView origin configuration, `web/lib/tvBridge.ts`, `web/lib/spatialNav.ts`, `web/app/remote/page.tsx`, `web/components/PairPhoneModal.tsx`, and remote tests.
- Voice: FastAPI NLP router/service and NLP schemas, `web/components/SmartSearchBox.tsx`, `web/components/VoiceAssistantModal.tsx`, `web/app/remote/page.tsx`, `web/lib/voicePayload.ts`, CSP/media policy, requirements, and voice tests. Retain exactly one reply card.
- UX, privacy and release: navigation/profile/account components, design tokens, `docs/BUGS.md`, privacy page, PWA/service worker configuration, and release checklist.

## Endpoint contracts to implement

All JSON errors use `{ "error": { "code": "...", "message": "..." } }`; validation errors may include a safe `fields` map. Never return tokens/codes in errors.

| Endpoint | Request | Success |
| --- | --- | --- |
| `POST /api/v1/auth/nonce` | `{}` | `{nonce, expires_in}`; HttpOnly/CSRF-bound nonce cookie or equivalent one-use server record |
| `POST /api/v1/auth/google` | `{credential, nonce}` | `{access_token, token_type, expires_in, member, household, needs_setup}` plus rotating refresh cookie |
| `POST /api/v1/auth/refresh` | CSRF header + refresh cookie | Rotated access response and refresh cookie; reuse revokes token family |
| `POST /api/v1/auth/signout` | `{}` | `{signed_out: true}`; revoke this device/session and clear cookie |
| `POST /api/v1/auth/signout-everywhere` | `{}` | `{signed_out: true, sessions_revoked: n}` |
| `POST /api/v1/auth/device/start` | `{device_name, device_type}` | `{device_code, user_code, verification_uri, expires_in, interval}`; device code is TV-only secret |
| `POST /api/v1/auth/device/approve` | `{user_code, decision: "approve"|"deny"}` | `{status: "approved"|"denied"}`; member auth and CSRF required |
| `POST /api/v1/auth/device/token` | `{device_code}` | Pending/slow-down/denied/expired OAuth-style errors or issued session tokens |
| `GET /api/v1/devices` | authenticated | `{devices:[{id,name,type,last_used_at,current}]}` |
| `PATCH /api/v1/devices/{id}` | `{name}` | `{device}`; household scoped |
| `DELETE /api/v1/devices/{id}` | `{}` | `204`; revocation effective on next request |
| `POST /api/v1/invites` | `{role:"adult"}` | `{invite_url, expires_at}`; URL secret shown once, 48-hour TTL |
| `POST /api/v1/invites/accept` | `{token}` | `{household, member}`; explicit conflict response if already in another household |
| `DELETE /api/v1/invites/{id}` | `{}` | `204`; owner only |
| `/api/v1/household/profiles` | create/list/update/delete profile schemas | Household-scoped profiles; last profile deletion rejected; kid/private PIN checks server-side |
| `POST /api/v1/household/import` | `{destination_profile_id, idempotency_key, events:[...]}` | `{imported, skipped, conflicts}`; duplicate event IDs are no-ops |
| `GET /api/v1/household/export` | authenticated | Household ratings and lists export |
| `DELETE /api/v1/account` | recent Google reauthentication + explicit scope | `{deleted:...}` or owner transfer/whole-household-required error |
| `POST /api/v1/nlp/transcribe` | audio multipart; max 3 MB/15 sec | `{transcript, language}` |
| `POST /api/v1/nlp/nlu` | `{query, context?}` | validated normalized intent/constraints object |
| `POST /api/v1/nlp/nlg` | `{query, constraints, catalog_results, context?}` | SSE `data` chunks and terminal event; grounded to supplied catalog |
| `POST /api/v1/nlp/tts` | `{text, language?}` | audio response, not stored |

Remote relay message/ack schemas will include a server-issued device ID, household-bound message ID, bounded command payload, and TV acknowledgement. The phone reports delivered only after that acknowledgement.

## Voice plan corrections that take priority

The supplied plan proposes duplicate Next.js server routes and changing away from static export. Both conflict with the master prompt: implement NLU, NLG, transcription and TTS once in FastAPI, preserve static export, and rewrite `/api/nlp/*` to `/api/v1/nlp/*`. All four endpoints require signed-in household membership, per-household rate limits and daily cost caps; guests use local search only. Cap audio at 3 MB/15 seconds, not 5 MB. Validate Gemini model availability through `GEMINI_NLU_MODEL`; propose a listed Flash-Lite model if needed. Add `blob:` to `media-src`. On TV use native voice search or phone remote and hide unusable mic controls. Keep a single written reply card. Add the exact unavailability sentence in code. Submit on Enter/Ask/end-of-speech; auto-submit after pause only at three or more words and cancel prior requests. Treat latency goals as measured goals. Disclose Google processing before first voice use and do not store audio.

## Phases and verification gates

1. Audit and plan (this document). Await owner approval before Phase 2.
2. Urgent fixes: provide owner-run signing key rotation steps, remove key from tracking, correct `SECURITY.md`, remove open-session. History purge remains a separate explicit decision; old key stays compromised even after purge.
3. Households: migration/backfill, tenant-scoped permissions and cross-household authorization tests.
4. Sign-in: GIS verification, nonce, session rotation, same-origin API, headers, guest entry and onboarding.
5. TV: device flow, activation UI, TV navigation and Android origin trust.
6. Household features: imports, invites, profiles, screen-lock PIN, devices, relay, export and deletion.
7. UI/UX: responsive navigation and required screen states; phone/laptop/TV wireframes or screenshots for review before implementation.
8. Voice: FastAPI implementation and single reply card.
9. Release: offline queue/service worker, privacy page, bug/use-case matrix and release checklist.

At each approved phase, run existing and new relevant tests, report exact output, manual checks, untested hardware, decisions and next phase, then wait. Do not run tests merely as part of this planning phase. Browser acceptance targets are 390x844, 1440x900 and 960x540 with keyboard-only TV navigation. Mock Google verification in automated tests; two-household real account verification and physical devices remain manual. No production migration, deployment, DNS/Google Cloud change, history rewrite, or destructive deletion without explicit approval.

## Risks and open decisions

- **Hosting**: Vercel static export plus an external rewrite is the proposed path. Confirm the backend host, production hostname and whether GitHub Pages is retired/redirected before deployment. Pages cannot supply the required proxy and security headers.
- **Existing account/data mapping**: the current Neon Auth user/profile relation is browser-oriented. Confirm the owner’s Google account and safe mapping before the backfill. Friend’s household data must remain isolated.
- **Rollback**: a schema rollback after live household creation can destroy or orphan data; only use it before data exists or after an approved export and recovery plan.
- **TV key**: public repository history contains the tracked signing key. Treat it as compromised; a history purge does not make it safe. Owner must create/store a replacement outside Git and update signing secrets.
- **Google and Gemini setup**: verify existing Cloud OAuth consent/client setup, allowed origins, Gemini model access, plan data terms and spending limits before enabling production.
- **Privacy**: supply a contact email for the privacy page. Choose retention periods for logs and household deletion audit records.
- **Catalog safety**: certification metadata is not established as reliable in the current catalog. Identify a licensed/current source before promising kids filtering; otherwise label the limitation and block unknown-rated titles.
- **Family rules**: confirm member removal/ownership transfer policy and whether household deletion by owner is allowed with other adults.
- **Network/offline**: browser storage is not a security boundary. Define guest/local data clearing semantics and household-bound sync queue keying before implementation.
- **Voice availability**: the supplied model names may not be public or enabled. Confirm via API key/model list before choosing actual models; do not put Gemini keys in browser code or URL parameters.
- **Platform scope**: Samsung Tizen/LG webOS testing and iPhone installed-web-app behavior require real hardware; Fire TV behavior must be checked independently. Apple TV, Roku and Fire TV Vega remain out of scope.

## Owner-managed environment values

Set only in local secret storage and hosting dashboards, never commit values: `GOOGLE_CLIENT_ID`, `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, `NEXT_PUBLIC_API_BASE_URL`, `HT_ENV`, `HT_JWT_SECRET`, `HT_CORS_ORIGINS`, `DATABASE_URL`, `GEMINI_API_KEY`, `GEMINI_NLU_MODEL`. Confirm and reuse valid existing OAuth configuration. Do not print secrets in logs or reports.

## Official references

- Google Identity Services server-side verification (signature, issuer, audience, expiry, `sub`, CSRF): https://developers.google.com/identity/gsi/web/guides/verify-google-id-token
- Google Identity Services integration and branded button requirements: https://developers.google.com/identity/gsi/web/guides/integrate
- Android WebView JavaScript bridge trusted-origin rules: https://developer.android.com/develop/ui/views/layout/webapps/native-api-access-jsbridge
- Vercel external rewrites and same-origin proxy behavior: https://vercel.com/docs/routing/rewrites and https://vercel.com/docs/headers
- RFC 8628 device authorization grant: https://www.rfc-editor.org/rfc/rfc8628
