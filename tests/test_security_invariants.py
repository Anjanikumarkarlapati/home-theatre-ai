"""Security & Redis HybridCache invariant tests (Task 2 — TDD RED->GREEN)."""

from __future__ import annotations

import sys
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.auth_deps import Principal, require_any_principal, require_principal
from backend.auth_tokens import JWTAuthError, verify_neon_auth_jwt
from backend.cache import HybridCache
from backend.config import Settings
from backend.db import get_conn
from backend.main import create_app
from backend.routers import auth as auth_router


def _principal(profile_id: str = "primary") -> Principal:
    return Principal(
        profile_id=profile_id,
        token_version=1,
        scopes=("profile:read", "profile:write", "events:write", "recs:read", "profile:security"),
        token_type="at+jwt",
        jti="jti-sec-test",
        auth_level="password",
    )


def _make_fake_conn(fetchone_seq: list[dict | None] | None = None):
    executed: list[tuple[str, tuple | None]] = []
    seq = list(fetchone_seq or [])

    class _FakeCursor:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def execute(self, sql: str, params=None):
            executed.append((sql, params))

        def fetchone(self):
            return seq.pop(0) if seq else None

        def fetchall(self):
            return []

    class _FakeConn:
        def cursor(self):
            return _FakeCursor()

        def commit(self):
            pass

        def rollback(self):
            pass

    return _FakeConn(), executed


def _build_test_client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "t" * 48)
    app = create_app()
    fake_conn, _ = _make_fake_conn()
    app.dependency_overrides[require_principal] = lambda: _principal()
    app.dependency_overrides[require_any_principal] = lambda: _principal()
    app.dependency_overrides[get_conn] = lambda: fake_conn
    return TestClient(app)


def test_settings_defaults_to_production_and_refuses_missing_jwt_secret(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("HT_ENV", raising=False)
    monkeypatch.delenv("HT_JWT_SECRET", raising=False)
    with pytest.raises(RuntimeError, match="HT_JWT_SECRET"):
        Settings.from_env()


def test_local_settings_generates_ephemeral_secret_instead_of_literal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("HT_ENV", "local")
    monkeypatch.delenv("HT_JWT_SECRET", raising=False)
    s1 = Settings.from_env()
    s2 = Settings.from_env()
    assert len(s1.jwt_secret.encode("utf-8")) >= 32
    assert s1.jwt_secret != "local-dev-only-insecure-ephemeral-secret-32b!"
    assert s1.jwt_secret != s2.jwt_secret


def test_create_household_profile_rejects_email_shaped_id_and_scrubs_password(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _build_test_client(monkeypatch)
    res = client.post(
        "/api/v1/profiles",
        json={
            "id": "victim@gmail.com",
            "displayName": "Attacker",
            "password": "SuperSecretPassword123!",
            "confirmPassword": "SuperSecretPassword123!",
        },
    )
    assert res.status_code == 422
    assert "SuperSecretPassword123!" not in res.text
    for err in res.json()["detail"]:
        assert "input" not in err
        assert "ctx" not in err


def test_google_exchange_clears_preexisting_household_password_and_revokes_sessions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "t" * 48)
    monkeypatch.setattr(
        auth_router,
        "verify_neon_auth_jwt",
        lambda _token, **_kw: {
            "sub": "google-sub-123",
            "email": "victim@gmail.com",
            "name": "Victim",
            "avatar_url": "https://example.com/a.png",
        },
    )
    monkeypatch.setattr(auth_router.google_auth_rate_limiter, "hit_db", lambda *_a, **_kw: None)
    monkeypatch.setattr(auth_router, "_set_refresh_cookie", lambda *_a, **_kw: None)
    monkeypatch.setattr(auth_router, "extract_client_ip", lambda _req: "127.0.0.1")

    conn, executed = _make_fake_conn(
        [
            {
                "id": "victim@gmail.com",
                "display_name": "Victim",
                "account_type": "household",
                "token_version": 1,
            },
            None,
        ]
    )
    app = create_app()
    app.dependency_overrides[get_conn] = lambda: conn
    client = TestClient(app)

    res = client.post(
        "/api/v1/auth/google",
        json={"neonToken": "eyJhbGciOiJFZERTQSJ9.dummy_payload.sig_value"},
        headers={"X-Requested-With": "HomeTheatreAI"},
    )
    assert res.status_code == 200, res.text

    joined_sql = "\n".join(sql for sql, _ in executed)
    assert "password_hash = NULL" in joined_sql
    assert "account_type = 'google'" in joined_sql
    assert "token_version = COALESCE(token_version, 1) + 1" in joined_sql
    assert "DELETE FROM public.profile_sessions" in joined_sql


def test_oversized_payload_413_preserves_cors_headers(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _build_test_client(monkeypatch)
    res = client.post(
        "/api/v1/auth/login",
        content=b"x" * (4 * 1024 * 1024 + 1024),
        headers={"Origin": "https://home-theatre-ai.vercel.app"},
    )
    assert res.status_code == 413
    assert res.headers.get("access-control-allow-origin") == "https://home-theatre-ai.vercel.app"


def test_verify_neon_auth_jwt_requires_email_verified_and_issuer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import jwt as pyjwt
    from cryptography.hazmat.primitives.asymmetric import rsa

    priv = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pub = priv.public_key()
    cfg = Settings(
        database_url="",
        cors_origins=[],
        env="test",
        jwt_secret="s" * 40,
        neon_auth_url="https://ep-test.neonauth.aws.neon.tech/neondb/auth",
        neon_auth_jwks_url="https://ep-test.neonauth.aws.neon.tech/neondb/auth/.well-known/jwks.json",
    )
    unverified_tok = pyjwt.encode(
        {
            "sub": "u1",
            "email": "u1@example.com",
            "email_verified": False,
            "iss": "https://ep-test.neonauth.aws.neon.tech/neondb/auth",
            "exp": int(time.time()) + 300,
        },
        priv,
        algorithm="RS256",
    )
    with pytest.raises(JWTAuthError, match="email"):
        verify_neon_auth_jwt(unverified_tok, settings=cfg, signing_key=pub)

    missing_iss_tok = pyjwt.encode(
        {
            "sub": "u1",
            "email": "u1@example.com",
            "email_verified": True,
            "exp": int(time.time()) + 300,
        },
        priv,
        algorithm="RS256",
    )
    with pytest.raises(JWTAuthError, match="issuer"):
        verify_neon_auth_jwt(missing_iss_tok, settings=cfg, signing_key=pub)


def test_hybrid_cache_retries_redis_after_initial_connect_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = {"n": 0}
    fake_client = MagicMock()
    fake_client.ping.return_value = True

    def _from_url(*_args, **_kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            raise ConnectionError("transient redis outage")
        return fake_client

    fake_redis_mod = SimpleNamespace(Redis=SimpleNamespace(from_url=_from_url))
    monkeypatch.setitem(sys.modules, "redis", fake_redis_mod)
    monkeypatch.setenv("HT_ENV", "local")

    cache = HybridCache(redis_url="redis://127.0.0.1:6379/0")
    assert cache.backend_name == "memory"
    # Simulate cooldown expiry so retry must occur.
    cache._redis_failed_until = 0.0
    assert cache.backend_name == "redis"
    assert calls["n"] == 2


def test_hybrid_cache_refuses_non_tls_redis_outside_local(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = {"n": 0}
    fake_redis_mod = SimpleNamespace(
        Redis=SimpleNamespace(from_url=lambda *_a, **_kw: calls.__setitem__("n", calls["n"] + 1))
    )
    monkeypatch.setitem(sys.modules, "redis", fake_redis_mod)
    monkeypatch.setenv("HT_ENV", "production")
    cache = HybridCache(redis_url="redis://prod-redis.example.com:6379/0")
    assert cache.backend_name == "memory"
    assert calls["n"] == 0
