# JWT Profile & Password Authentication Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace optional static `HT_API_TOKEN` and client-side PBKDF2 default hashes with server-side Argon2id password hashing, RFC 8725 JWT access tokens (`at+jwt` / `rmt+jwt`), `HttpOnly` rotating refresh tokens with reuse detection, single-use phone QR pairing codes, and strict per-profile authorization across FastAPI, Neon Postgres 17, `web/`, and the Android TV WebView APK.

**Architecture:** FastAPI enforces stateless `HS256` JWT validation (`PyJWT`) paired with an indexed `profiles.token_version` lookup in Neon Postgres 17 for immediate revocation on password change or logout-all. Refresh tokens are opaque 256-bit CSPRNG strings stored only as SHA-256 digests in `profile_sessions` and delivered strictly via `HttpOnly; Secure; SameSite=None; Path=/api/v1/auth` cookies shared across HTTPS GitHub Pages and the HTTPS-loaded Android TV WebView (`CookieManager.setAcceptThirdPartyCookies(webView, true)`).

**Tech Stack:** Python 3.12+, FastAPI `>=0.115.0`, `PyJWT>=2.9.0`, `pwdlib[argon2]>=0.2.1`, `psycopg[binary]>=3.2.0`, `psycopg_pool>=3.2.0`, Neon Postgres 17, TypeScript / Next.js 15 + Vitest (`web/`), Android Java WebView (`android-tv-app/`).

**Spec:** `docs/superpowers/specs/2026-12-21-system-design-architecture.md`

## Global Constraints

- Pin new backend deps in root `requirements-backend.txt`: `PyJWT>=2.9.0`, `pwdlib[argon2]>=0.2.1`, `psycopg_pool>=3.2.0` (never install abandoned `python-jose` or `passlib`).
- Signing allowlist is fixed to `algorithms=["HS256"]` using `HT_JWT_SECRET` (`>= 32` UTF-8 bytes / 256-bit entropy); reject `alg: "none"`, `jku`, `x5u`, and dynamic header algorithm switching.
- `typ` headers: `"at+jwt"` (`aud="home-theatre-ai-web"`, `exp=15m`) and `"rmt+jwt"` (`aud="home-theatre-ai-remote"`, `exp=2h`); `iss="home-theatre-ai-api"`, `leeway=10`.
- Zero `PRIMARY_DEFAULT_HASH` literals remain in `backend/auth_passwords.py`, `neon/schema.sql`, `web/lib/passwordHash.ts`, or `frontend/src/passwordHash.js`.
- Zero static auth/pairing secrets in public frontend bundles (`NEXT_PUBLIC_API_TOKEN`, `VITE_API_TOKEN`, `NEXT_PUBLIC_FIXED_PAIR_CODE`).
- Never add a client-selectable header (such as `X-HT-Transport`) that moves refresh tokens out of `HttpOnly` cookies into JSON bodies.
- Backend must run over HTTPS in non-local environments (`AndroidManifest.xml:51` enforces `usesCleartextTraffic="false"` and `MainActivity.java:126` enforces `MIXED_CONTENT_NEVER_ALLOW`).
- Fail closed: when `HT_ENV != "local"` and `HT_JWT_SECRET` is missing or `< 32` bytes, app startup raises `RuntimeError`.
- Exact `profile_id` regex: `^[a-zA-Z0-9_-]{1,64}$`; max `EventIn.meta` and `CustomItemUpsert.payload` serialized size: `4096` bytes (`max_event_meta_bytes`).
- Cookie name: `ht_rt`, attributes `HttpOnly; Secure; SameSite=None; Path=/api/v1/auth` (`Secure` may be omitted ONLY when `HT_ENV == "local"` and request scheme is `http`).

## Review Focus

1. **Refresh token replay vs concurrent multi-tab refresh:** Two simultaneous `/auth/refresh` calls with the same cookie inside `5s` succeed without revoking the session; replaying that same token after `5s` revokes the entire `family_id` and returns `401`.
2. **Open-profile privilege escalation:** A JWT with `auth_level="open"` attempting `PUT /profiles/{id}/password`, `DELETE /profiles/{id}`, `POST /concierge` with `use_llm=True`, or accessing a different `profile_id` receives `403`.
3. **Cross-JWT & algorithm confusion:** Passing an `"rmt+jwt"` token to `/api/v1/events/batch`, an `"at+jwt"` token to a remote-only check, or a forged `alg="none"` token returns `401`.
4. **Password change revocation & legacy PBKDF2 upgrade:** Logging in with a legacy `pbkdf2_sha256$100000$...` hash upgrades `profiles.password_hash` to `$argon2id$`; changing the password without `current_password` returns `401/403`, and changing it validly increments `token_version` so pre-change access JWTs immediately return `401`.
5. **CSRF & cross-profile batch spoofing:** Calling `/auth/refresh` or `/auth/logout` with an untrusted `Origin` or missing `X-Requested-With: HomeTheatreAI` returns `403`; posting `/events/batch` containing any event whose `profile_id != principal.profile_id` returns `403` and inserts `0` rows.

---

## File Structure

- Modify: `requirements-backend.txt` — pin `PyJWT`, `pwdlib[argon2]`, `psycopg_pool`
- Modify: `backend/config.py` — add `jwt_secret`, `env`, `cookie_secure`, validate fail-closed
- Modify: `backend/auth_passwords.py` — Argon2id hashing + PBKDF2 upgrade-on-verify; remove `PRIMARY_DEFAULT_HASH`
- Create: `neon/migrations/002_jwt_auth.sql` — `profiles.token_version`, `profile_sessions`, `pairing_codes`, `impressions.client_impression_id` partial unique index
- Modify: `neon/schema.sql` — mirror migration cleanly and remove hardcoded PBKDF2 seed hash
- Create: `backend/auth_tokens.py` — JWT encode/decode (RFC 8725), opaque refresh token + SHA-256 helpers, pairing code helpers
- Create: `backend/auth_deps.py` — `Principal`, `require_principal`, CSRF/Origin guard, in-memory sliding login lockout
- Create: `backend/routers/auth.py` — `/auth/profiles`, `/auth/login`, `/auth/open-session`, `/auth/refresh`, `/auth/logout`, `/auth/pairing-code`, `/auth/pair`
- Modify: `backend/main.py` — enable `allow_credentials=True`, allow `X-Requested-With`, mount `auth.router`, drop optional static `HT_API_TOKEN` bypass
- Modify: `backend/schemas.py` — add auth DTOs, `profile_id` regex, `4096B` JSONB validators, `client_impression_id`, `current_password`
- Modify: `backend/routers/profiles.py`, `backend/routers/events.py`, `backend/routers/recommendations.py`, `backend/routers/catalog.py` — enforce `require_principal` & strict profile scoping
- Create: `web/lib/authClient.ts` — in-memory access JWT store, single-flight refresh mutex, `X-Requested-With` helper
- Modify: `web/lib/apiClient.ts` — use `credentials: "include"` + Bearer `at+jwt` + auto-refresh retry; remove `NEXT_PUBLIC_API_TOKEN` and `NEXT_PUBLIC_FIXED_PAIR_CODE`
- Modify: `web/lib/passwordHash.ts` & `frontend/src/passwordHash.js` — remove `PRIMARY_DEFAULT_HASH`
- Modify: `android-tv-app/src/com/hometheatre/ai/tv/MainActivity.java` — enable `CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)`
- Test: `tests/test_auth_passwords.py`, `tests/test_jwt_auth.py`, `tests/test_profile_passwords.py`, `tests/test_fastapi_backend.py`, `web/__tests__/authClient.test.ts`

---

### Task 1: Dependencies, Auth Config & Argon2id Upgrade-on-Verify

**Files:**
- Modify: `requirements-backend.txt`
- Modify: `backend/config.py:19-44`
- Modify: `backend/auth_passwords.py:1-62`
- Test: `tests/test_auth_passwords.py` (new)

**Interfaces:**
- Consumes: `os.getenv` (`HT_JWT_SECRET`, `HT_ENV`, `HT_CORS_ORIGINS`, `DATABASE_URL`)
- Produces:
  - `Settings(database_url: str, cors_origins: list[str], jwt_secret: str, env: str, cookie_secure: bool, ...)`
  - `hash_password(password: str) -> str` (Argon2id `$argon2id$...`)
  - `verify_and_upgrade_password(password: str, stored_hash: str | None) -> tuple[bool, str | None]`
  - `is_legacy_hash(stored_hash: str | None) -> bool`

- [ ] **Step 1: Write the failing test in `tests/test_auth_passwords.py`**

```python
import hashlib
import pytest
from backend.auth_passwords import hash_password, verify_and_upgrade_password
from backend.config import Settings

def test_hash_password_uses_argon2id_and_verifies():
    h = hash_password("correct-horse-battery")
    assert h.startswith("$argon2id$")
    ok, upgraded = verify_and_upgrade_password("correct-horse-battery", h)
    assert ok is True and upgraded is None
    bad, bad_up = verify_and_upgrade_password("wrong", h)
    assert bad is False and bad_up is None

def test_legacy_pbkdf2_verifies_and_returns_argon2id_upgrade():
    salt = b"\x01" * 16
    dk = hashlib.pbkdf2_hmac("sha256", b"legacy-pass", salt, 100_000)
    legacy = f"pbkdf2_sha256$100000${salt.hex()}${dk.hex()}"
    ok, upgraded = verify_and_upgrade_password("legacy-pass", legacy)
    assert ok is True and upgraded is not None and upgraded.startswith("$argon2id$")
    bad, bad_up = verify_and_upgrade_password("nope", legacy)
    assert bad is False and bad_up is None

def test_settings_fails_closed_without_strong_jwt_secret_in_prod(monkeypatch):
    monkeypatch.setenv("HT_ENV", "production")
    monkeypatch.setenv("HT_JWT_SECRET", "short")
    with pytest.raises(RuntimeError, match="HT_JWT_SECRET"):
        Settings.from_env()
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/test_auth_passwords.py -v`  
Expected: FAIL with `ImportError` for `verify_and_upgrade_password` / `AssertionError` for Argon2id prefix and missing `RuntimeError`.

- [ ] **Step 3: Update `requirements-backend.txt`, `backend/config.py`, and `backend/auth_passwords.py`**

Add `PyJWT>=2.9.0`, `pwdlib[argon2]>=0.2.1`, and `psycopg_pool>=3.2.0` to `requirements-backend.txt` (and install locally in the active venv). In `backend/config.py`, add `env` (default `"local"`), `jwt_secret` (from `HT_JWT_SECRET`), `cookie_secure` (`env != "local"` unless overridden), and raise `RuntimeError` when `env != "local"` and `len(jwt_secret.encode("utf-8")) < 32`. In `backend/auth_passwords.py`, remove `PRIMARY_DEFAULT_HASH`, hash with `pwdlib.PasswordHash.recommended()`, verify Argon2id directly (returning `(True, None)`), and keep constant-time `pbkdf2_sha256` verification strictly to return `(True, hash_password(password))` for transparent upgrade-on-verify. Keep password length bounds `1..128`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest tests/test_auth_passwords.py -v`  
Expected: PASS (3 passed).

- [ ] **Step 5: Commit**

```bash
git add requirements-backend.txt backend/config.py backend/auth_passwords.py tests/test_auth_passwords.py
git commit -m "feat(auth): add Argon2id hashing with PBKDF2 upgrade-on-verify and fail-closed config"
```

---

### Task 2: Neon Schema Migration (`002_jwt_auth.sql`) & Seed Cleanup

**Files:**
- Create: `neon/migrations/002_jwt_auth.sql`
- Modify: `neon/schema.sql:19-80,144-156`
- Test: `tests/test_jwt_auth_schema.py` (new)

**Interfaces:**
- Consumes: Existing 11 tables in `neon/schema.sql`
- Produces:
  - Column `public.profiles.token_version INT NOT NULL DEFAULT 1`
  - Table `public.profile_sessions` (`id`, `family_id`, `profile_id`, `token_hash UNIQUE`, `is_used`, `used_at`, `child_token_hash`, `revoked`, `expires_at`, `created_at`)
  - Table `public.pairing_codes` (`id`, `code_hash UNIQUE`, `profile_id`, `device_id`, `used`, `expires_at`, `created_at`)
  - Column `public.impressions.client_impression_id TEXT` + partial unique index `uq_impressions_profile_client_id` on `(profile_id, client_impression_id) WHERE client_impression_id IS NOT NULL`

- [ ] **Step 1: Write the failing test in `tests/test_jwt_auth_schema.py`**

```python
from pathlib import Path

def test_migration_and_schema_define_auth_tables_and_drop_default_hash():
    mig = Path("neon/migrations/002_jwt_auth.sql").read_text(encoding="utf-8")
    schema = Path("neon/schema.sql").read_text(encoding="utf-8")
    for text in (mig, schema):
        assert "token_version" in text
        assert "CREATE TABLE IF NOT EXISTS public.profile_sessions" in text
        assert "family_id" in text and "child_token_hash" in text
        assert "CREATE TABLE IF NOT EXISTS public.pairing_codes" in text
        assert "client_impression_id" in text
        assert "uq_impressions_profile_client_id" in text
    assert "pbkdf2_sha256$100000$c3a7efc3cc471d914b693d79554ef2a0$" not in schema
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/test_jwt_auth_schema.py -v`  
Expected: FAIL with `FileNotFoundError` for `neon/migrations/002_jwt_auth.sql`.

- [ ] **Step 3: Create `neon/migrations/002_jwt_auth.sql` and update `neon/schema.sql`**

Write idempotent DDL (`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS` on `token_hash`, `family_id`, `code_hash`, and `CREATE UNIQUE INDEX IF NOT EXISTS uq_impressions_profile_client_id`). In `neon/schema.sql`, set the seeded `'primary'` profile `password_hash` to `NULL` (initial password is set via CLI/first-run setup, never committed in SQL).

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest tests/test_jwt_auth_schema.py -v`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add neon/migrations/002_jwt_auth.sql neon/schema.sql tests/test_jwt_auth_schema.py
git commit -m "feat(db): add jwt session, pairing code, and idempotent impression schema"
```

---

### Task 3: JWT Token Service, Refresh Hashing & `require_principal` Dependency

**Files:**
- Create: `backend/auth_tokens.py`
- Create: `backend/auth_deps.py`
- Test: `tests/test_jwt_auth.py` (new — unit tests for tokens, CSRF, scopes, lockout)

**Interfaces:**
- Consumes: `backend.config.get_settings`, `backend.db.get_conn`
- Produces:
  - `JWT_ISSUER = "home-theatre-ai-api"`, `AUD_WEB = "home-theatre-ai-web"`, `AUD_REMOTE = "home-theatre-ai-remote"`, `ACCESS_TTL_SECONDS = 900`, `REMOTE_TTL_SECONDS = 7200`, `REFRESH_TTL_DAYS = 30`, `PAIRING_TTL_SECONDS = 120`, `REFRESH_GRACE_SECONDS = 5`
  - `create_access_token(profile_id: str, auth_level: Literal["open", "password"], token_version: int, scopes: frozenset[str], secret: str) -> str`
  - `create_remote_token(profile_id: str, device_id: str, secret: str) -> str`
  - `decode_token(token: str, secret: str, *, expected_typ: str, expected_aud: str) -> dict[str, Any]`
  - `generate_refresh_token() -> tuple[str, str]` (`raw_token, sha256_hex`)
  - `hash_token(raw: str) -> str`
  - `generate_pairing_code() -> tuple[str, str]` (`6-char uppercase CSPRNG alphanumeric, sha256_hex`)
  - `Principal(profile_id: str, auth_level: Literal["open", "password", "remote"], scopes: frozenset[str], token_version: int, device_id: str | None = None)`
  - `require_principal(*required_scopes: str, require_password_level: bool = False, allowed_typ: str = "at+jwt") -> Callable`
  - `require_csrf(request: Request) -> None`
  - `LoginRateLimiter` (`max_failures=5`, `window_seconds=900`)

- [ ] **Step 1: Write the failing tests in `tests/test_jwt_auth.py`**

```python
import pytest
import jwt
from fastapi import HTTPException
from backend.auth_tokens import (
    AUD_REMOTE, AUD_WEB, create_access_token, create_remote_token,
    decode_token, generate_pairing_code, generate_refresh_token,
)
from backend.auth_deps import LoginRateLimiter

SECRET = "s" * 40

def test_access_and_remote_tokens_reject_cross_typ_and_alg_none():
    at = create_access_token("primary", "password", 1, frozenset({"profile:read"}), SECRET)
    rmt = create_remote_token("primary", "tv-1", SECRET)
    assert decode_token(at, SECRET, expected_typ="at+jwt", expected_aud=AUD_WEB)["sub"] == "primary"
    with pytest.raises(jwt.InvalidTokenError):
        decode_token(rmt, SECRET, expected_typ="at+jwt", expected_aud=AUD_WEB)
    with pytest.raises(jwt.InvalidTokenError):
        decode_token(at, SECRET, expected_typ="rmt+jwt", expected_aud=AUD_REMOTE)
    none_tok = jwt.encode({"sub": "primary", "iss": "home-theatre-ai-api", "aud": AUD_WEB}, "", algorithm="none")
    with pytest.raises(jwt.InvalidTokenError):
        decode_token(none_tok, SECRET, expected_typ="at+jwt", expected_aud=AUD_WEB)

def test_refresh_token_and_pairing_code_helpers():
    raw_rt, h_rt = generate_refresh_token()
    assert len(raw_rt) >= 40 and len(h_rt) == 64 and raw_rt != h_rt
    code, h_code = generate_pairing_code()
    assert len(code) == 6 and code.isalnum() and len(h_code) == 64

def test_login_rate_limiter_locks_after_5_failures():
    lim = LoginRateLimiter(max_failures=5, window_seconds=900)
    for _ in range(5):
        lim.check(("primary", "1.2.3.4"))
        lim.record_failure(("primary", "1.2.3.4"))
    with pytest.raises(HTTPException) as exc:
        lim.check(("primary", "1.2.3.4"))
    assert exc.value.status_code == 429
    lim.reset(("primary", "1.2.3.4"))
    lim.check(("primary", "1.2.3.4"))
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/test_jwt_auth.py -v`  
Expected: FAIL with `ModuleNotFoundError: No module named 'backend.auth_tokens'`.

- [ ] **Step 3: Implement `backend/auth_tokens.py` and `backend/auth_deps.py`**

In `auth_tokens.py`, pass `headers={"typ": expected_typ}` on encode, enforce `algorithms=["HS256"]`, `issuer=JWT_ISSUER`, `audience=expected_aud`, `leeway=10`, and `options={"require": ["exp", "iat", "nbf", "sub", "iss", "aud"]}` on decode, then verify `jwt.get_unverified_header(token).get("typ") == expected_typ` (raising `jwt.InvalidTokenError` otherwise). In `auth_deps.py`, `require_principal` verifies Bearer token, checks `SELECT token_version FROM public.profiles WHERE id = %s` (rejecting mismatched `tv` or deleted profile with `401`), enforces `required_scopes` and `require_password_level` (`403`). `require_csrf` verifies exact `Origin` in `settings.cors_origins` and `X-Requested-With == "HomeTheatreAI"` (`403` otherwise).

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest tests/test_jwt_auth.py -v`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/auth_tokens.py backend/auth_deps.py tests/test_jwt_auth.py
git commit -m "feat(auth): implement RFC 8725 JWT tokens, principal dependency, CSRF guard, and lockout"
```

---

### Task 4: Auth Router, Refresh Rotation & FastAPI CORS Wiring

**Files:**
- Create: `backend/routers/auth.py`
- Modify: `backend/main.py:1-77`
- Modify: `backend/schemas.py` (add `AuthProfileCreateRequest`, `AuthLoginRequest`, `AuthOpenSessionRequest`, `AuthTokenResponse`, `PairingCodeRequest`, `PairingCodeResponse`, `PairRequest`, `RemoteTokenResponse`)
- Test: `tests/test_jwt_auth.py` (append integration tests using mocked/test `psycopg` connection)

**Interfaces:**
- Consumes: `hash_password`, `verify_and_upgrade_password` (Task 1), `profile_sessions` / `pairing_codes` (Task 2), `auth_tokens` + `auth_deps` (Task 3)
- Produces:
  - `POST /api/v1/auth/profiles` -> `201 {profile, access_token, expires_in, auth_level}` + `Set-Cookie: ht_rt`
  - `POST /api/v1/auth/login` -> `200 {access_token, expires_in, auth_level: "password"}` + `Set-Cookie: ht_rt` (revokes prior cookie family)
  - `POST /api/v1/auth/open-session` -> `200 {access_token, expires_in, auth_level: "open"}` + `Set-Cookie: ht_rt` (requires `password_hash IS NULL`, IP rate-limited)
  - `POST /api/v1/auth/refresh` (CSRF guarded) -> `200 {access_token, expires_in, auth_level}` + rotated `ht_rt` cookie (`5s` grace window; replay outside grace revokes entire `family_id`)
  - `POST /api/v1/auth/logout` (CSRF guarded) -> `204`, revokes cookie `family_id`, clears `ht_rt`
  - `POST /api/v1/auth/pairing-code` (`require_principal("pairing:create")`) -> `200 {code, expires_in: 120}`
  - `POST /api/v1/auth/pair` (IP rate-limited) -> `200 {remote_token, expires_in: 7200}` (`typ="rmt+jwt"`, `scopes=["remote:control"]`, no cookie)

- [ ] **Step 1: Write the failing tests in `tests/test_jwt_auth.py` (pins Review Focus #1, #3, #5)**

Add tests asserting:
1. `test_refresh_grace_window_and_replay_revokes_family`: calling `/api/v1/auth/refresh` twice within `5s` with the same `ht_rt` returns `200` both times; replaying that rotated token after `6s` returns `401` and marks every row in `family_id` `revoked=True`.
2. `test_refresh_and_logout_reject_bad_origin_or_missing_csrf_header`: missing `X-Requested-With: HomeTheatreAI` or `Origin: https://evil.example` returns `403`.
3. `test_login_upgrades_legacy_pbkdf2_hash_in_db`: successful `/auth/login` against legacy PBKDF2 triggers `UPDATE public.profiles SET password_hash = %s` with `$argon2id$`.
4. `test_pairing_code_is_single_use_and_issues_scoped_remote_jwt`: first `/auth/pair` returns `200` with `typ="rmt+jwt"` and no `Set-Cookie: ht_rt`; second call with same code returns `401`.
5. `test_open_session_rejects_password_protected_profile`: calling `/auth/open-session` on a profile with `password_hash IS NOT NULL` returns `403`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pytest tests/test_jwt_auth.py -v`  
Expected: FAIL (404 / missing `backend.routers.auth`).

- [ ] **Step 3: Implement `backend/routers/auth.py`, auth DTOs in `backend/schemas.py`, and wire `backend/main.py`**

In `backend/main.py`, replace `allow_credentials=False` with `allow_credentials=True`, add `"X-Requested-With"` to `allow_headers`, mount `auth.router` under `/api/v1`, and remove the global optional static `HT_API_TOKEN` dependency (individual routes enforce `require_principal` in Task 5). Never inspect or honor any header that asks to return `ht_rt` in JSON.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_jwt_auth.py -v`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/routers/auth.py backend/main.py backend/schemas.py tests/test_jwt_auth.py
git commit -m "feat(auth): add auth router, rotating HttpOnly refresh cookies, and pairing codes"
```

---

### Task 5: Enforce `require_principal`, Profile Scoping & Input Hardening

**Files:**
- Modify: `backend/schemas.py:222-292,326-343`
- Modify: `backend/routers/profiles.py:13,63-125,618-674` (and all profile sub-routes)
- Modify: `backend/routers/events.py:72-173`
- Modify: `backend/routers/recommendations.py` (apply `require_principal`)
- Modify: `backend/routers/catalog.py` (apply `require_principal("recs:read")`)
- Test: `tests/test_profile_passwords.py`, `tests/test_fastapi_backend.py`

**Interfaces:**
- Consumes: `Principal`, `require_principal` (Task 3), `hash_password`, `verify_and_upgrade_password` (Task 1)
- Produces:
  - `EventIn.profile_id` and `ImpressionIn.profile_id` validated with regex `^[a-zA-Z0-9_-]{1,64}$`
  - `ImpressionIn.client_impression_id: str | None = Field(default=None, max_length=160)`
  - `EventIn.meta` and `CustomItemUpsert.payload` reject serialized JSON `> 4096` bytes (`422`)
  - `PasswordSetRequest` includes `current_password: str | None = Field(default=None, max_length=128)`
  - `PUT /api/v1/profiles/{profile_id}/password` requires `require_principal("profile:security", require_password_level=True)`, verifies `current_password` when hash exists, increments `token_version`, revokes all other `profile_sessions`, rotates caller cookie
  - `GET /api/v1/events` requires `profile_id` and asserts `profile_id == principal.profile_id`
  - `POST /api/v1/events/batch` & `/impressions/batch` assert every item's `profile_id == principal.profile_id` (else `403`, atomic zero-row insert) and use `ON CONFLICT (profile_id, client_impression_id) WHERE client_impression_id IS NOT NULL DO NOTHING`
  - `POST /api/v1/profiles/{profile_id}/concierge` rejects `use_llm=True` unless `"concierge:llm" in principal.scopes` (`403`)

- [ ] **Step 1: Write the failing tests in `tests/test_profile_passwords.py` and `tests/test_fastapi_backend.py` (pins Review Focus #2, #3, #4, #5)**

Assert:
1. Open-profile JWT calling `PUT /profiles/p1/password`, `DELETE /profiles/p1`, or `POST /profiles/p1/concierge` (`use_llm=True`) -> `403`.
2. Password change without `current_password` when hash exists -> `401`; valid change bumps `token_version` and pre-change access JWT immediately returns `401`.
3. `POST /api/v1/events/batch` with any item having `profile_id != principal.profile_id` -> `403` and `0` rows inserted; `EventIn.meta` > 4096 bytes -> `422`; invalid `profile_id` chars (`"a/../b"`) -> `422`.
4. `GET /api/v1/events` omitting `profile_id` -> `422`; passing another profile's `profile_id` -> `403`.
5. Re-posting `POST /api/v1/impressions/batch` with the same `client_impression_id` inserts `0` duplicate rows.
6. Passing an `"rmt+jwt"` token to `/api/v1/events/batch` -> `401`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pytest tests/test_profile_passwords.py tests/test_fastapi_backend.py -v`  
Expected: FAIL on missing auth/scope checks, missing `client_impression_id`, and unbounded JSONB.

- [ ] **Step 3: Apply `require_principal`, validators, and idempotency across schemas and routers**

Remove `PRIMARY_DEFAULT_HASH` import from `backend/routers/profiles.py`. Enforce `principal.profile_id == profile_id` on every profile-scoped route (keeping `GET /api/v1/profiles` as a non-sensitive summary list or scoped appropriately — never returning `password_hash`). Wrap batch profile mismatch check *before* the insert loop so partial spoofed writes never commit.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_profile_passwords.py tests/test_fastapi_backend.py -v`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/schemas.py backend/routers/profiles.py backend/routers/events.py backend/routers/recommendations.py backend/routers/catalog.py tests/test_profile_passwords.py tests/test_fastapi_backend.py
git commit -m "fix(security): enforce JWT principal scoping, password revocation, JSONB caps, and impression idempotency"
```

---

### Task 6: Client Auth Manager, Secret Removal & Android TV `CookieManager`

**Files:**
- Create: `web/lib/authClient.ts`
- Modify: `web/lib/apiClient.ts:14-174`
- Modify: `web/lib/passwordHash.ts:1-15`
- Modify: `frontend/src/passwordHash.js:1-10`
- Modify: `android-tv-app/src/com/hometheatre/ai/tv/MainActivity.java:113-146`
- Test: `web/__tests__/authClient.test.ts` (new)

**Interfaces:**
- Consumes: `/api/v1/auth/*` routes (Task 4), `apiClient` base URL
- Produces:
  - `getAccessToken(): string | null`, `setAccessToken(token: string | null): void` (memory only — never `localStorage`)
  - `refreshAccessToken(): Promise<string | null>` (single-flight promise dedup across concurrent callers; sends `credentials: "include"` + `X-Requested-With: HomeTheatreAI`)
  - `authFetch(input: string, init?: RequestInit): Promise<Response>` (injects `Authorization: Bearer`, retries once on `401` after `refreshAccessToken()`)
  - Zero `PRIMARY_DEFAULT_HASH`, zero `NEXT_PUBLIC_API_TOKEN`, zero `NEXT_PUBLIC_FIXED_PAIR_CODE`

- [ ] **Step 1: Write the failing test in `web/__tests__/authClient.test.ts`**

```ts
import { describe, expect, it, vi } from "vitest";
import { authFetch, getAccessToken, refreshAccessToken, setAccessToken } from "../lib/authClient";

describe("authClient", () => {
  it("deduplicates concurrent refresh calls into one network request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ access_token: "tok-1", expires_in: 900, auth_level: "password" }), { status: 200 })
    );
    const [a, b] = await Promise.all([refreshAccessToken(), refreshAccessToken()]);
    expect(a).toBe("tok-1");
    expect(b).toBe("tok-1");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, opts] = fetchSpy.mock.calls[0];
    expect(opts?.credentials).toBe("include");
    expect((opts?.headers as Record<string, string>)["X-Requested-With"]).toBe("HomeTheatreAI");
    fetchSpy.mockRestore();
  });

  it("retries once on 401 after refreshing token and keeps token in memory only", async () => {
    setAccessToken("expired");
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "fresh" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const res = await authFetch("https://api.example/api/v1/events/batch", { method: "POST" });
    expect(res.status).toBe(200);
    expect(getAccessToken()).toBe("fresh");
    fetchSpy.mockRestore();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix web test -- authClient.test.ts`  
Expected: FAIL (`Cannot find module '../lib/authClient'`).

- [ ] **Step 3: Implement `web/lib/authClient.ts`, update `apiClient.ts`, remove default hashes, and enable WebView cookies**

Remove `NEXT_PUBLIC_API_TOKEN` and `NEXT_PUBLIC_FIXED_PAIR_CODE` from `web/lib/apiClient.ts` and switch requests to `authFetch` (`credentials: "include"`). Remove `PRIMARY_DEFAULT_HASH` from `web/lib/passwordHash.ts` and `frontend/src/passwordHash.js` (keep pure local-only PBKDF2 helper strictly for offline household lock UX labeled non-cryptographic). In `MainActivity.java` right after creating `webView`, call `CookieManager.getInstance().setAcceptCookie(true); CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);` (API 21+).

- [ ] **Step 4: Run verification suite**

Run: `npm --prefix web run typecheck && npm --prefix web test && npm --prefix web run build`  
Expected: All PASS with zero TS errors and clean static export.

- [ ] **Step 5: Commit**

```bash
git add web/lib/authClient.ts web/lib/apiClient.ts web/lib/passwordHash.ts frontend/src/passwordHash.js android-tv-app/src/com/hometheatre/ai/tv/MainActivity.java web/__tests__/authClient.test.ts
git commit -m "feat(web,tv): add in-memory JWT client with single-flight refresh and WebView third-party cookies"
```

---

## Self-Review (5-Point `writing-plans` Check)

1. **Spec coverage:** Every JWT/auth/schema/CSRF/pairing/WebView requirement in `docs/superpowers/specs/2026-12-21-system-design-architecture.md` Sections 5–6 maps cleanly to Tasks 1–6.
2. **Step scan:** Every step is one concrete action with exact signatures, assertions, commands, and zero `"Step 1-4"` shortcuts or `"TBD"`s.
3. **Type consistency:** `Principal`, `require_principal`, `verify_and_upgrade_password`, `ht_rt`, `X-Requested-With: HomeTheatreAI`, `at+jwt`/`rmt+jwt`, and `client_impression_id` match the spec and Cross-Plan Contract verbatim.
4. **Review Focus:** All 5 failure modes map directly to named tests in Tasks 4, 5, and 6.
5. **Proportion:** Concise signatures + targeted test assertions only (no bloated file transcripts).
