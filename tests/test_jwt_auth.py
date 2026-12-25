"""Tests for RFC 8725 JWT auth, distinct audiences, rate limiting, CSRF, headers, and scoping."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend.auth_deps import (
    Principal,
    SlidingWindowRateLimiter,
    login_rate_limiter,
    pair_rate_limiter,
    require_principal,
)
from backend.config import get_settings
from backend.db import get_conn
from backend.main import create_app

ROOT = Path(__file__).resolve().parents[1]


def test_jwt_secret_fails_closed_in_production(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HT_ENV", "production")
    monkeypatch.setenv("HT_JWT_SECRET", "too-short")
    with pytest.raises(RuntimeError):
        get_settings()


def test_production_database_rejects_non_tls_connection_strings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HT_ENV", "production")
    monkeypatch.setenv("HT_JWT_SECRET", "prod-secret-key-at-least-32-bytes-long-database")
    monkeypatch.setenv("DATABASE_URL", "postgresql://user:pass@db.example.test/app?sslmode=disable")

    with pytest.raises(RuntimeError, match="DATABASE_URL must require TLS"):
        get_settings()


def test_jwt_mint_and_verify_access_and_remote_tokens(monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("jwt")
    from backend.auth_tokens import (
        JWTAuthError,
        mint_access_token,
        mint_remote_token,
        verify_access_token,
        verify_remote_token,
    )

    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-secret-key-at-least-32-bytes-long-0001")
    at, _ = mint_access_token(
        profile_id="primary",
        token_version=1,
        scopes=["profile:read", "profile:write"],
        auth_level="password",
    )
    claims = verify_access_token(at)
    assert claims["sub"] == "primary"
    assert claims["ver"] == 1
    assert claims["auth_level"] == "password"

    rmt = mint_remote_token(profile_id="primary", token_version=1)
    rclaims = verify_remote_token(rmt)
    assert rclaims["sub"] == "primary"
    assert rclaims["auth_level"] == "remote"
    assert rclaims["aud"] != claims["aud"], "at+jwt and rmt+jwt must use distinct audiences"
    assert "remote:control" in rclaims["scope"]

    # Cross-type token confusion must be rejected (RFC 8725)
    with pytest.raises(JWTAuthError):
        verify_access_token(rmt)
    with pytest.raises(JWTAuthError):
        verify_remote_token(at)


def test_android_tv_enables_third_party_cookies_and_https_policy() -> None:
    java_src = (ROOT / "android-tv-app" / "src" / "com" / "hometheatre" / "ai" / "tv" / "MainActivity.java").read_text("utf-8")
    assert "setAcceptCookie(true)" in java_src
    assert "setAcceptThirdPartyCookies(webView, true)" in java_src
    assert "MIXED_CONTENT_NEVER_ALLOW" in java_src


def test_csrf_fails_closed_without_origin_in_production(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HT_ENV", "production")
    monkeypatch.setenv("HT_JWT_SECRET", "prod-secret-key-at-least-32-bytes-long-0002")
    monkeypatch.setenv("HT_CORS_ORIGINS", "https://anjanikumarkarlapati.github.io")
    app = create_app()
    client = TestClient(app)

    # OpenAPI docs must be disabled in production
    assert client.get("/docs").status_code == 404
    assert client.get("/openapi.json").status_code == 404

    # Missing Origin/Referer must be rejected (403) in production even with X-Requested-With
    res = client.post(
        "/api/v1/auth/refresh",
        headers={"X-Requested-With": "HomeTheatreAI"},
    )
    assert res.status_code == 403
    assert res.headers.get("x-content-type-options") == "nosniff"
    assert res.headers.get("x-frame-options") == "DENY"
    assert res.headers.get("cache-control") == "no-store"
    assert "max-age=63072000; includeSubDomains; preload" in (res.headers.get("strict-transport-security") or "")


def test_bounded_rate_limiter_enforces_429_and_evicts_old_keys() -> None:
    limiter = SlidingWindowRateLimiter(max_attempts=3, window_seconds=60, namespace="test", max_keys=4)
    for i in range(3):
        limiter.record_failure("10.0.0.1", "primary", now=100.0 + i)
    with pytest.raises(HTTPException) as exc:
        limiter.check("10.0.0.1", "primary", now=105.0)
    assert exc.value.status_code == 429
    assert int(exc.value.headers["Retry-After"]) >= 1

    # Filling beyond max_keys must stay bounded
    for i in range(10):
        limiter.record_failure(f"10.0.1.{i}", "primary", now=200.0 + i)
    assert len(limiter._attempts) <= 4


def test_open_session_removed_and_pair_rate_limiting_and_event_scoping(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-secret-key-at-least-32-bytes-long-0003")
    login_rate_limiter.clear_all()
    pair_rate_limiter.clear_all()


    class _DummyCursor:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return None

        def execute(self, sql: str, params: tuple[Any, ...] = ()) -> None:
            self._sql = " ".join(sql.split()).upper()

        def fetchone(self):
            if "FROM PUBLIC.PROFILES" in self._sql:
                return {"id": "kids", "password_hash": None, "token_version": 1}
            if "UPDATE PUBLIC.PAIRING_CODES" in self._sql:
                return None
            return None

    class _DummyConn:
        def cursor(self):
            return _DummyCursor()

        def commit(self):
            pass

    app = create_app()
    app.dependency_overrides[get_conn] = lambda: _DummyConn()
    client = TestClient(app)

    # Credential-free session creation must not remain routable.
    assert client.post(
        "/api/v1/auth/open-session",
        json={"profile_id": "kids"},
        headers={"X-Requested-With": "HomeTheatreAI"},
    ).status_code == 404

    # /pair enforces rate limit on repeated invalid pairing codes (10 / 900s)
    pair_statuses = []
    for _ in range(11):
        r = client.post(
            "/api/v1/auth/pair",
            json={"code": "BAD123"},
            headers={"X-Requested-With": "HomeTheatreAI"},
        )
        pair_statuses.append(r.status_code)
    assert 429 in pair_statuses

    # Events batch rejects submitting "primary" when authenticated as "guest"
    app.dependency_overrides[require_principal] = lambda: Principal(
        profile_id="guest",
        token_version=1,
        scopes=("profile:read", "profile:write", "events:write"),
        token_type="at+jwt",
        jti="j1",
        auth_level="open",
    )
    spoof = client.post(
        "/api/v1/events/batch",
        json={
            "events": [
                {
                    "profileId": "primary",
                    "eventType": "like",
                    "tmdbId": 579974,
                    "clientEventId": "spoof-1",
                }
            ]
        },
    )
    assert spoof.status_code == 403
    login_rate_limiter.clear_all()
    pair_rate_limiter.clear_all()


def test_public_auth_profile_enumeration_is_removed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-secret-key-at-least-32-bytes-long-enum")
    client = TestClient(create_app())

    response = client.get("/api/v1/auth/profiles")

    assert response.status_code == 404
    assert response.json()["detail"] == "Not Found"


def test_public_health_response_contains_no_database_metadata(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-secret-key-at-least-32-bytes-long-health")

    class _Cursor:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def execute(self, sql: str) -> None:
            assert sql.strip().upper() == "SELECT 1"

        def fetchone(self):
            return (1,)

    class _Conn:
        def cursor(self):
            return _Cursor()

    app = create_app()
    app.dependency_overrides[get_conn] = lambda: _Conn()
    response = TestClient(app).get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_db_rate_limiter_rolls_back_on_error_and_enforces_db_limit() -> None:
    from datetime import datetime, timezone

    class _FailingCursor:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def execute(self, sql: str, _params=()) -> None:
            if "SELECT" in sql.upper() or "INSERT" in sql.upper() or "DELETE" in sql.upper():
                raise RuntimeError("relation public.auth_rate_limits does not exist")

    class _FailingConn:
        def __init__(self) -> None:
            self.rolled_back = 0

        def cursor(self):
            return _FailingCursor()

        def rollback(self) -> None:
            self.rolled_back += 1

        def commit(self) -> None:
            pass

    limiter = SlidingWindowRateLimiter(max_attempts=2, window_seconds=300, namespace="rltest")
    conn = _FailingConn()
    limiter.check_db(conn, "10.0.0.2", "primary")
    limiter.record_failure_db(conn, "10.0.0.2", "primary")
    limiter.reset_db(conn, "10.0.0.2", "primary")
    # Savepoint rollback runs inside cursor; no uncaught exception poisoned the connection.
    assert conn.rolled_back == 0

    class _HitCursor:
        def __init__(self, conn: "_HitConn") -> None:
            self._conn = conn
            self._row = None

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def execute(self, sql: str, _params=()) -> None:
            if "INSERT INTO PUBLIC.AUTH_RATE_LIMITS" in " ".join(sql.split()).upper():
                self._conn.count += 1
                self._row = {
                    "attempt_count": self._conn.count,
                    "window_start": datetime.now(timezone.utc),
                }

        def fetchone(self):
            return self._row

    class _HitConn:
        def __init__(self) -> None:
            self.count = 0

        def cursor(self):
            return _HitCursor(self)

        def commit(self) -> None:
            pass

    hit_limiter = SlidingWindowRateLimiter(max_attempts=10, window_seconds=300, namespace="hittest")
    hconn = _HitConn()
    hconn.count = 10  # simulate another worker having exhausted the DB quota
    with pytest.raises(HTTPException) as exc:
        hit_limiter.hit_db(hconn, "10.0.0.9", "primary")
    assert exc.value.status_code == 429


def test_extract_client_ip_uses_rightmost_trusted_hop(monkeypatch: pytest.MonkeyPatch) -> None:
    from starlette.requests import Request
    from backend.auth_deps import extract_client_ip

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/auth/login",
        "headers": [(b"x-forwarded-for", b"1.2.3.4, 198.51.100.42")],
        "client": ("10.0.0.1", 12345),
    }
    req = Request(scope)
    monkeypatch.setenv("HT_TRUST_PROXY", "true")
    monkeypatch.setenv("HT_TRUSTED_PROXY_HOPS", "1")
    assert extract_client_ip(req) == "198.51.100.42"

    monkeypatch.setenv("HT_TRUST_PROXY", "false")
    assert extract_client_ip(req) == "10.0.0.1"


def test_prod_rejects_dev_fallback_secret_and_origin_null(monkeypatch: pytest.MonkeyPatch) -> None:
    from backend.config import _LOCAL_DEV_FALLBACK_JWT_SECRET

    monkeypatch.setenv("HT_ENV", "production")
    monkeypatch.setenv("HT_JWT_SECRET", _LOCAL_DEV_FALLBACK_JWT_SECRET)
    with pytest.raises(RuntimeError):
        get_settings()

    monkeypatch.setenv("HT_JWT_SECRET", "prod-unique-secret-key-at-least-32-bytes-ok")
    monkeypatch.setenv("HT_CORS_ORIGINS", "https://anjanikumarkarlapati.github.io,*,null")
    cfg = get_settings()
    assert cfg.cors_origins == ["https://anjanikumarkarlapati.github.io"]

    app = create_app()
    client = TestClient(app)
    res_null = client.post(
        "/api/v1/auth/refresh",
        headers={"X-Requested-With": "HomeTheatreAI", "Origin": "null"},
    )
    assert res_null.status_code == 403
    assert "default-src 'none'" in (res_null.headers.get("content-security-policy") or "")
    assert res_null.headers.get("cross-origin-opener-policy") == "same-origin"

    # Oversized (> 4 MiB) and negative Content-Length rejected before route handling
    res_big = client.post(
        "/api/v1/auth/login",
        headers={"Content-Length": str(5 * 1024 * 1024), "X-Requested-With": "HomeTheatreAI"},
        content=b"{}",
    )
    assert res_big.status_code == 413
    res_neg = client.post(
        "/api/v1/auth/login",
        headers={"Content-Length": "-1", "X-Requested-With": "HomeTheatreAI"},
        content=b"{}",
    )
    assert res_neg.status_code == 400


def test_login_timing_dummy_verify_refresh_revocation_and_impression_spoof(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from datetime import datetime, timedelta, timezone

    from backend.auth_deps import login_ip_rate_limiter, refresh_rate_limiter
    from backend.routers import auth as auth_router

    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-secret-key-at-least-32-bytes-long-0088")
    login_rate_limiter.clear_all()
    login_ip_rate_limiter.clear_all()
    refresh_rate_limiter.clear_all()

    dummy_calls: list[str] = []
    monkeypatch.setattr(auth_router, "dummy_verify_password", lambda pw: dummy_calls.append(pw))

    now = datetime.now(timezone.utc)

    class _AuthCursor:
        def __init__(self, mode: str) -> None:
            self._mode = mode
            self._sql = ""

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def execute(self, sql: str, _params=()) -> None:
            self._sql = " ".join(sql.split()).upper()

        def fetchone(self):
            if self._mode == "missing" and "FROM PUBLIC.PROFILES" in self._sql:
                return None
            if self._mode == "pre_pw_refresh" and "FROM PUBLIC.PROFILE_SESSIONS" in self._sql:
                return {
                    "id": "s1",
                    "family_id": "f1",
                    "profile_id": "primary",
                    "refresh_token_hash": "h1",
                    "previous_token_hash": None,
                    "rotated_at": None,
                    "revoked_at": None,
                    "expires_at": now + timedelta(days=1),
                    "created_at": now - timedelta(hours=2),
                    "token_version": 1,
                    "has_password": True,
                    "password_updated_at": now - timedelta(hours=1),
                }
            return None

    class _AuthConn:
        def __init__(self, mode: str) -> None:
            self._mode = mode
            self.committed = False

        def cursor(self):
            return _AuthCursor(self._mode)

        def commit(self) -> None:
            self.committed = True

        def rollback(self) -> None:
            pass

    app = create_app()
    app.dependency_overrides[get_conn] = lambda: _AuthConn("missing")
    client = TestClient(app)

    r_missing = client.post(
        "/api/v1/auth/login",
        json={"profile_id": "nonexistent", "password": "secret"},
        headers={"X-Requested-With": "HomeTheatreAI"},
    )
    assert r_missing.status_code == 401
    assert dummy_calls == ["secret"]

    # Pre-password refresh session must be rejected and revoked even if not yet marked revoked
    refresh_conn = _AuthConn("pre_pw_refresh")
    app.dependency_overrides[get_conn] = lambda: refresh_conn
    client.cookies.set("ht_refresh", "valid-shape-token")
    r_ref = client.post(
        "/api/v1/auth/refresh",
        headers={"X-Requested-With": "HomeTheatreAI"},
    )
    client.cookies.clear()
    assert r_ref.status_code == 401
    assert refresh_conn.committed is True

    # Guest cannot spoof "primary" in /impressions/batch and non-finite score is rejected (422)
    app.dependency_overrides[require_principal] = lambda: Principal(
        profile_id="guest",
        token_version=1,
        scopes=("profile:read", "profile:write", "events:write", "recs:read"),
        token_type="at+jwt",
        jti="j-open",
        auth_level="open",
    )
    r_imp = client.post(
        "/api/v1/impressions/batch",
        json={
            "impressions": [
                {"profileId": "primary", "surface": "home", "position": 0, "tmdbId": 579974}
            ]
        },
    )
    assert r_imp.status_code == 403

    r_nan = client.post(
        "/api/v1/events/batch",
        content='{"events":[{"eventType":"rate","tmdbId":579974,"value":NaN,"clientEventId":"nan-1"}]}',
        headers={"Content-Type": "application/json"},
    )
    assert r_nan.status_code == 422

    # Open session cannot use concierge LLM or evaluate global champion
    assert (
        client.post(
            "/api/v1/profiles/guest/concierge",
            json={"query": "thriller", "useLlm": True},
        ).status_code
        == 403
    )
    assert client.post("/api/v1/profiles/guest/recommendations/evaluate").status_code == 403

    login_rate_limiter.clear_all()
    login_ip_rate_limiter.clear_all()
    refresh_rate_limiter.clear_all()
