# Phase B Implementation Plan — TV Projection QR Google Login, Exclusive D-Pad & APK SHA Pins

> **For agentic workers:** Executed via `superpowers:subagent-driven-development`. No `git commit` / `git push` / live Neon DDL / production deploy — keep all edits in the working tree for user approval at the pre-release gate.

**Goal:** Deliver TV-exclusive Google Sign-In via QR code + automatic Neon sync, fix TV-exclusive D-pad navigation bugs found on the live TV projection (`https://anjanikumarkarlapati.github.io/home-theatre-ai/`), pin real verified GitHub Action commit SHAs in `.github/workflows/build-apk.yml`, and verify every flow via TDD + Playwright across `1280x720`, `1920x1080`, and `390x844`.

**Spec Authority:** User request Turn 4 (permanent TV projection URL `https://anjanikumarkarlapati.github.io/home-theatre-ai/`, TV-exclusive D-pad changes, Google QR sign-in + auto-sync, manual Playwright QA) + `AGENTS.md` + `docs/FULL_STATE_VERIFICATION_MATRIX.md`.

## Global Constraints

1. Canonical TV projection URL: `https://anjanikumarkarlapati.github.io/home-theatre-ai/` (already recorded in `AGENTS.md`).
2. D-pad, focus-trap, and overscan changes are strictly scoped to TV mode (`.ht-tv-mode` / `isTv === true`). Desktop and mobile (`390x844`) behavior must remain unchanged.
3. Zero secrets in URLs, QR codes, logs, `localStorage`, or `sessionStorage`. TV `bridge_token` lives strictly in memory (`memoryBridgeToken` in `web/lib/neonAuth.ts`), never written to web storage.
4. No new npm/pip dependencies and no new database tables — reuse `public.llm_distributed_state` (`state_key`, `meta_json`, `expires_at`) via `web/lib/server/distributedStore.ts` (Upstash Redis REST -> Neon L2 -> L1 memory).
5. Cross-origin CORS allowlist strictly via `web/lib/server/cors.ts`. No wildcard `*`, no `home-theatre-*.vercel.app` regex.
6. Do NOT run `git commit`, `git push`, live Neon DDL, or production deploy.
7. Static export safety (`HT_STATIC_EXPORT=1` removes `web/app/api/` during Pages build): any Vitest test importing `@/app/api/...` must use dynamic variable specifier imports.
8. Strict TDD (RED failing test -> GREEN minimal implementation -> focused verify). Never spawn subagents from inside an implementer or reviewer.

---

### Task B1: TV Google QR Device-Auth API

**Files:**
- Modify: `web/lib/server/distributedStore.ts`
- Create: `web/app/api/auth/tv-pair/route.ts`
- Create: `web/app/api/auth/tv-pair/approve/route.ts`
- Create: `web/__tests__/tvQrGoogleLogin.test.ts`

**Requirements:**
1. In `web/lib/server/distributedStore.ts`, add JSON helpers reusing existing `memJson` L1 map (bounded by `MAX_MEM_ENTRIES`), Upstash Redis REST pipeline, and Neon `public.llm_distributed_state`:
   - `distributedPutJson<T>(rawKey: string, value: T, ttlMs: number, deps?: StoreDeps): Promise<DistributedTier>`
   - `distributedGetJson<T>(rawKey: string, deps?: StoreDeps): Promise<T | null>`
   - `distributedConsumeJson<T>(rawKey: string, deps?: StoreDeps): Promise<T | null>` (atomic single-use consume: Redis `GETDEL` or fallback `GET`+`DEL`, Neon `DELETE FROM public.llm_distributed_state WHERE state_key = $1 AND expires_at > now() RETURNING meta_json`, L1 delete).
   - Clear `memJson` inside `clearDistributedMemoryStore()`.
   - Also keep `rawKey` prefixed `ht:j:` and cleaned with `cleanKey()`.
2. In `web/app/api/auth/tv-pair/route.ts`:
   - `export const runtime = "nodejs"; export const dynamic = "force-dynamic";`
   - `OPTIONS`: `handleCorsPreflight(request)` (`credentials: false`).
   - `POST`: enforce `isAllowedOrigin(request, { requireOrigin: true })` (403 via `rejectDisallowedOrigin` if missing/disallowed), enforce distributed rate limit `tvpair:start:<ip>` (20/60s -> 429 with `Retry-After`). Generate 6-char CSPRNG code from unambiguous alphabet `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (check collision once), 32-byte base64url `pollSecret`, store `{ pollSecretHash: sha256Hex(pollSecret), status: "pending", createdAt: Date.now() }` under `tvpair:${code}` with TTL `300_000` ms. Return `201 { code, pollSecret, expiresInSec: 300 }` with `no-store`, `nosniff`, `applyCorsHeaders(request, res)` (`credentials: false`).
   - `GET`: enforce `isAllowedOrigin(request)` (403 on bad origin), rate limit `tvpair:poll:<ip>` (60/60s). Validate query params `code` (`/^[A-Z2-9]{6}$/` after uppercase trim) and `secret` (16..128 chars). Fetch via `distributedGetJson`; if missing return `404 { status: "expired" }`. Verify `sha256Hex(secret)` against `record.pollSecretHash` via `crypto.timingSafeEqual` (mismatch -> `403 { error: "Invalid poll secret." }`). If `status === "pending"` return `200 { status: "pending" }`. If `status === "approved"`, atomically consume via `distributedConsumeJson`; if null return `404 { status: "expired" }` (blocks replay/race). Return `200 { status: "approved", profile_id: consumed.profile_id, user: consumed.user, bridge_token: consumed.bridge_token }`.
3. In `web/app/api/auth/tv-pair/approve/route.ts`:
   - `OPTIONS`: `handleCorsPreflight(request, { credentials: true })`.
   - `POST`: enforce `isAllowedOrigin(request)`, rate limit `tvpair:approve:<ip>` (20/60s). Pre-parse body cap (4096 bytes) via `Content-Length` + `request.arrayBuffer()` before `JSON.parse`. Authenticate phone via `resolveRequestGoogleIdentity(request, { requireCsrfForCookie: true })` (401 if null). Validate JSON `{ code }` matching `/^[A-Z2-9]{6}$/`. Fetch pending record; if missing return `404`; if `status !== "pending"` return `409`. Call `ensureGoogleProfileRow(resolved.identity)` to get canonical `profileId`, issue 24h bridge token `issueGoogleBridgeToken(enrichedIdentity, 86_400)`, store updated approved record `{ ...record, status: "approved", profile_id: profileId, user: { id, email, name, image }, bridge_token, approvedAt: Date.now() }` with TTL `120_000` ms. Return `200 { ok: true, code, user: { name, email } }` (never echo `bridge_token` to phone) with `credentials: true` CORS headers.
4. `web/__tests__/tvQrGoogleLogin.test.ts` (dynamic variable specifier imports for `@/app/api/...`): test full lifecycle (start -> pending -> bad secret 403 -> unauth approve 401 -> auth approve -> approved poll returns `bridge_token` once -> replay poll 404 -> double approve 409 -> expired 404 -> bad/missing origin 403 -> oversized approve body 413 -> `distributedPutJson`/`Get`/`Consume` L1 + mock Neon SQL).

---

### Task B2: `setMemoryGoogleBridgeToken`, TV QR Login UI, Remote Approval & Auto-Sync

**Files:**
- Modify: `web/lib/neonAuth.ts`
- Modify: `web/components/PairPhoneModal.tsx`
- Modify: `web/app/remote/page.tsx`
- Modify: `web/components/ProfileGate.tsx`
- Modify: `web/app/page.tsx`
- Extend: `web/__tests__/tvQrGoogleLogin.test.ts`

**Requirements:**
1. `web/lib/neonAuth.ts`:
   - Export `setMemoryGoogleBridgeToken(token: string | null): boolean` — sets `memoryBridgeToken` only if `isUnexpiredJwt(token, 0)`, clears if null/empty, never touches `localStorage`/`sessionStorage`.
   - Export `TvPairStartResult`, `TvPairPollResult`, and 3 small typed helpers reusing `resolveBridgeApiBase()`:
     - `startTvGooglePair(): Promise<TvPairStartResult>` (`POST ${base}/api/auth/tv-pair/`, `mode: crossOrigin ? "cors" : undefined`, `credentials: crossOrigin ? "omit" : "same-origin"`).
     - `pollTvGooglePair(code: string, pollSecret: string): Promise<TvPairPollResult>` (`GET ${base}/api/auth/tv-pair/?code=...&secret=...`).
     - `approveTvGooglePair(code: string, bearerToken?: string | null): Promise<{ ok: boolean; code: string; user?: { name?: string; email?: string } }>` (`POST ${base}/api/auth/tv-pair/approve/`, sends `X-Requested-With: HomeTheatreAI` + optional `Authorization: Bearer ...`, `credentials: crossOrigin ? "omit" : "same-origin"`).
   - Export `buildTvGoogleLoginUrl(code: string, origin?: string): string` returning `${resolvedOrigin}${basePath}/remote/?mode=tv-login&code=${encodeURIComponent(code)}` (never includes `pollSecret` or `bridge_token`).
2. `web/components/PairPhoneModal.tsx`:
   - Add optional props: `mode?: "voice" | "google-login"` (default `"voice"`), `onGoogleAuthenticated?: (payload: { profileId: string; user: NeonAuthUser; bridgeToken: string }) => void`.
   - In `mode === "google-login"`: call `startTvGooglePair()`, display QR for `buildTvGoogleLoginUrl(code)`, show 6-char code, live status ("Waiting for phone approval..."), countdown timer, Retry button on error/expiry, and poll `pollTvGooglePair` every 2500 ms until `approved` (calls `onGoogleAuthenticated` + closes) or `expired` or modal closes/unmounts (clears timer + cancels in-flight). Keep `mode === "voice"` unchanged.
3. `web/app/remote/page.tsx`:
   - When `?mode=tv-login` is present: show dedicated Google TV sign-in approval card for `#<CODE>` instead of the voice mic controls.
   - Check `getNeonAuthSession()` + `getNeonAuthToken()` on mount. If unauthenticated and `isNeonAuthConfigured()`, render **"Continue with Google"** (`signInWithGoogle(window.location.href)`). If authenticated, show Google email/name + **"Sign In on TV #<CODE>"** calling `approveTvGooglePair(code, token)`. Show clear success ("TV #<CODE> signed in — your ratings & watchlist are syncing.") or error with retry. Keep default voice/share `/remote/` untouched.
4. `web/components/ProfileGate.tsx`:
   - Add optional props: `onOpenGoogleQr?: () => void`, `suspended?: boolean` (default `false`).
   - When `isTv && neonGoogleEnabled && onOpenGoogleQr`, render prominent primary button `#ht-gate-tv-qr-btn` **"Sign in with Google via QR Code"** above `#ht-gate-tv-code-btn` **"Use Phone / TV Code"**, with crisp one-line guidance ("Scan with your phone to sign in with Google and auto-sync your library."). Remove dead-end passive warning text when `onOpenGoogleQr` is provided.
   - Desktop/mobile (`!isTv`) renders unchanged!
5. `web/app/page.tsx`:
   - Track `pairMode` (`"voice" | "google-login"`). Wire `onOpenGoogleQr` and `onOpenTvCode` on `ProfileGate` (passing `suspended={pairOpen}`), pass `mode={pairMode}` and `onGoogleAuthenticated={handleTvGoogleAuthenticated}` to `PairPhoneModal` on both Gate and Home mounts.
   - `handleTvGoogleAuthenticated`: call `setMemoryGoogleBridgeToken(bridgeToken)`, upsert Google profile via `findOrCreateGoogleProfile` (using canonical `profileId` when email-shaped), persist to `profiles`, reset `centralHydratedProfileRef.current = null`, unlock profile (`setUnlockedProfileId`, `setActiveProfileId`), set `pairOpen(false)`, toast `Signed in as ${displayName} · Syncing your library`.
6. Tests in `web/__tests__/tvQrGoogleLogin.test.ts`: verify `setMemoryGoogleBridgeToken` rejects expired/malformed JWTs and accepts valid ones without touching storage, `buildTvGoogleLoginUrl` never leaks secrets, and client helpers hit exact endpoints/headers.

---

### Task B3: TV-Exclusive D-Pad Navigation Fixes (`.ht-tv-mode` / `isTv` ONLY)

**Files:**
- Modify: `web/lib/spatialNav.ts`
- Modify: `web/components/ProfileGate.tsx`
- Modify: `web/app/page.tsx`
- Modify: `web/app/globals.css`
- Create: `web/__tests__/tvDpadExclusive.test.ts`

**Requirements:**
1. `web/lib/spatialNav.ts`:
   - Add optional `strictAxis?: boolean` (default `false`) to `findBestSpatialCandidate` and `moveSpatialFocus`.
   - When `strictAxis === true` and moving `"left"` or `"right"`, reject candidates whose vertical center offset `Math.abs(cc.y - oc.y)` exceeds `Math.max(origin.height, r.height) * 0.9 + 24`. This prevents `ArrowRight` from a centered button jumping rows down into an unrelated footer button like `Set password`.
   - When `strictAxis` is false/omitted, behavior is identical to before.
2. `web/components/ProfileGate.tsx`:
   - Strictly when `isTv === true` and `!suspended`:
     - On Gate main view (`!selected && !showAdd && !settingPwFor`), auto-focus the primary control (`#ht-gate-tv-qr-btn` -> `#ht-gate-tv-code-btn` -> first `[data-profile-id]` -> `#ht-gate-add-btn`) if focus is currently on `document.body` or outside `#ht-profile-gate`.
     - Attach a scoped `keydown` handler inside `#ht-profile-gate` handling `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight` via `moveSpatialFocus(dir, { container: gateRef.current, strictAxis: true })`, skipping `INPUT`/`TEXTAREA`/`SELECT` elements and skipping entirely when `suspended === true` (so `PairPhoneModal` keeps focus!).
   - Zero behavioral change when `isTv === false`.
3. `web/app/page.tsx`:
   - Pass `strictAxis: deviceProfile.isTv` to `moveSpatialFocus` on TV Home.
4. `web/app/globals.css`:
   - Under `.ht-tv-mode` ONLY, add crisp visible D-pad focus rings for `#ht-profile-gate button:focus-visible`, `#ht-pair-modal button:focus-visible`, `#ht-pair-modal a:focus-visible` (`outline: 3px solid #FFFFFF; outline-offset: 3px;`, zero `backdrop-filter`).
5. `web/__tests__/tvDpadExclusive.test.ts`:
   - Reproduce exact Gate geometry (`Use Phone / TV Code` at top-center vs `Set password` 400px down & slightly right): assert `strictAxis: true` returns `null` for `ArrowRight`, while `strictAxis: false` keeps legacy behavior.
   - Verify same-row `ArrowLeft`/`ArrowRight` (`Anjani` <-> `Set password`) and vertical `ArrowDown`/`ArrowUp` (`QR` -> `TV Code` -> `Add profile` -> `Guest/Set password` -> back up) work cleanly under `strictAxis: true`.

---

### Task B4: Pin Real Verified GitHub Action Commit SHAs in `.github/workflows/build-apk.yml`

**Files:**
- Modify: `.github/workflows/build-apk.yml`

**Requirements:**
Replace tag refs with exact verified commit SHAs from `gh api` (keeping `# v4` / `# v2` comments, no other workflow changes):
- `actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4`
- `actions/setup-java@cf277c60eb25467037889841efdb72551f06f6c3 # v4`
- `actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4`
- `softprops/action-gh-release@3bb12739c298aeb8a4eeaf626c5b8d85266b0e65 # v2`

Verify YAML parses cleanly via Python `yaml.safe_load` and all 4 SHAs match 40 hex chars.

---

### Task B5: Full Static, Dynamic & Manual Playwright TV Projection QA (Controller)

- Run `tsc --noEmit`, `npx vitest run` (0 exclusions), `npm run build` (dynamic), `HT_STATIC_EXPORT=1` Pages export dry-run (restore `web/app/api/`), `pytest tests/test_nextjs_parity.py`.
- Run Playwright script verifying:
  - `1280x720 ?tv=1` Gate D-pad (auto-focus QR, `ArrowRight` does NOT jump to `Set password`, `ArrowDown` reaches TV Code -> Add -> Guest, `ArrowLeft/Right` toggles Guest <-> `Set password`, `ArrowUp` returns cleanly).
  - Open TV QR Modal (`#ht-gate-tv-qr-btn`) -> SVG QR rendered, URL contains `?mode=tv-login&code=` and NO secret/token -> mock `/api/auth/tv-pair/` pending -> approved -> unlocks Google profile -> auto-fetches mocked `/api/profile/state/` -> renders TV Home with synced data -> Escape/modal restore focus -> Rail/Hero D-pad -> Movie Modal -> Escape restores card focus.
  - `1920x1080 ?tv=1` zero overflow, zero `backdrop-filter`.
  - `390x844` mobile Gate (zero `.ht-tv-mode` class, no TV QR button, standard Google button + Guest intact) and `390x844` `/remote/?mode=tv-login&code=AB23CD` approval flow.
- Visually inspect screenshots; fix any bug discovered.

---

### Task B6: Final Whole-Branch Review & Memory Sync

- Dispatch final reviewer (`pro`) over the combined Phase B diff package.
- Update `docs/FULL_STATE_VERIFICATION_MATRIX.md`, `working.md` (local only), and run `graphify update .`.
- Stop at pre-release gate for user approval of `git rm --cached working.md`, commit, `git push origin main`, live Neon migration `014`, and Vercel `NVIDIA_NIM_API_KEY`.
