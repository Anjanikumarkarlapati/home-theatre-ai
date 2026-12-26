"""Comprehensive JWT, CORS, security headers, config canonicalization, and local latency tests."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import jwt as pyjwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import APIRouter
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.auth_tokens import (
    ACCESS_TOKEN_TYP,
    JWTAuthError,
    REMOTE_TOKEN_TYP,
    decode_access_token,
    hash_token,
    mint_access_token,
    verify_access_token,
    verify_neon_auth_jwt,
)
from backend.config import Settings, _canonicalize_cors_origin
from backend.db import get_conn
from backend.main import create_app
from backend.routers import auth as auth_router

_TEST_SECRET = "S" * 48


def _test_settings(**overrides) -> Settings:
    defaults = dict(
        database_url="",
        cors_origins=["https://home-theatre-ai.vercel.app"],
        env="test",
        jwt_secret=_TEST_SECRET,
        cookie_secure=False,
        jwt_issuer="home-theatre-ai",
        jwt_audience="home-theatre-ai-clients",
        neon_auth_url="https://ep-test.neonauth.aws.neon.tech/neondb/auth",
        neon_auth_jwks_url="https://ep-test.neonauth.aws.neon.tech/neondb/auth/.well-known/jwks.json",
    )
    defaults.update(overrides)
    return Settings(**defaults)


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _unsigned_jwt(header: dict, payload: dict) -> str:
    h = _b64url(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    p = _b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    return f"{h}.{p}."


def _base_claims(cfg: Settings, **overrides) -> dict:
    now = int(time.time())
    claims = {
        "iss": cfg.jwt_issuer,
        "aud": cfg.jwt_audience,
        "sub": "primary",
        "jti": "0123456789abcdef0123456789abcdef",
        "tv": 1,
        "ver": 1,
        "auth_level": "password",
        "scope": "profile:read",
        "iat": now,
        "nbf": now,
        "exp": now + 900,
    }
    claims.update(overrides)
    return claims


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


# --- JWT header & claim attacks ---


def test_jwt_rejects_alg_none() -> None:
    cfg = _test_settings()
    tok = _unsigned_jwt({"alg": "none", "typ": ACCESS_TOKEN_TYP}, _base_claims(cfg))
    with pytest.raises(JWTAuthError, match="algorithm"):
        verify_access_token(tok, settings=cfg)


def test_jwt_rejects_rs256_to_hs256_confusion() -> None:
    cfg = _test_settings()
    priv = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pub_pem = priv.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    # Signed manually with RSA public key bytes as HS256 secret (simulating attacker forging HS256 with public key)
    h_b64 = _b64url(json.dumps({"alg": "HS256", "typ": ACCESS_TOKEN_TYP}, separators=(",", ":")).encode("utf-8"))
    p_b64 = _b64url(json.dumps(_base_claims(cfg), separators=(",", ":")).encode("utf-8"))
    signing_input = f"{h_b64}.{p_b64}".encode("ascii")
    sig_b64 = _b64url(hmac.new(pub_pem, signing_input, hashlib.sha256).digest())
    confused_tok = f"{h_b64}.{p_b64}.{sig_b64}"
    with pytest.raises(JWTAuthError):
        verify_access_token(confused_tok, settings=cfg)

    # Actual RS256 token rejected by HS256-only verifier
    rs_tok = pyjwt.encode(
        _base_claims(cfg),
        priv,
        algorithm="RS256",
        headers={"typ": ACCESS_TOKEN_TYP},
    )
    with pytest.raises(JWTAuthError, match="algorithm"):
        verify_access_token(rs_tok, settings=cfg)


def test_jwt_rejects_wrong_typ_aud_iss() -> None:
    cfg = _test_settings()
    rmt_tok, _ = mint_access_token(
        profile_id="primary",
        token_version=1,
        scopes=("remote:control",),
        token_type=REMOTE_TOKEN_TYP,
        settings=cfg,
    )
    with pytest.raises(JWTAuthError, match="typ"):
        verify_access_token(rmt_tok, settings=cfg)

    wrong_aud = pyjwt.encode(
        _base_claims(cfg, aud="other-service"),
        cfg.jwt_secret,
        algorithm="HS256",
        headers={"typ": ACCESS_TOKEN_TYP},
    )
    with pytest.raises(JWTAuthError):
        verify_access_token(wrong_aud, settings=cfg)

    wrong_iss = pyjwt.encode(
        _base_claims(cfg, iss="https://evil.example"),
        cfg.jwt_secret,
        algorithm="HS256",
        headers={"typ": ACCESS_TOKEN_TYP},
    )
    with pytest.raises(JWTAuthError):
        verify_access_token(wrong_iss, settings=cfg)


@pytest.mark.parametrize("missing_claim", ["jti", "tv", "nbf"])
def test_jwt_rejects_missing_required_claims(missing_claim: str) -> None:
    cfg = _test_settings()
    claims = _base_claims(cfg)
    claims.pop(missing_claim)
    tok = pyjwt.encode(claims, cfg.jwt_secret, algorithm="HS256", headers={"typ": ACCESS_TOKEN_TYP})
    with pytest.raises(JWTAuthError):
        verify_access_token(tok, settings=cfg)


def test_jwt_rejects_expired_future_nbf_and_tampered_sig() -> None:
    cfg = _test_settings()
    now = int(time.time())

    expired = pyjwt.encode(
        _base_claims(cfg, iat=now - 1200, nbf=now - 1200, exp=now - 60),
        cfg.jwt_secret,
        algorithm="HS256",
        headers={"typ": ACCESS_TOKEN_TYP},
    )
    with pytest.raises(JWTAuthError):
        verify_access_token(expired, settings=cfg)

    future_nbf = pyjwt.encode(
        _base_claims(cfg, nbf=now + 600, exp=now + 1200),
        cfg.jwt_secret,
        algorithm="HS256",
        headers={"typ": ACCESS_TOKEN_TYP},
    )
    with pytest.raises(JWTAuthError):
        verify_access_token(future_nbf, settings=cfg)

    valid_tok, _ = mint_access_token(
        profile_id="primary", token_version=1, scopes=("profile:read",), settings=cfg
    )
    parts = valid_tok.split(".")
    flipped = ("A" if parts[2][0] != "A" else "B") + parts[2][1:]
    with pytest.raises(JWTAuthError):
        verify_access_token(f"{parts[0]}.{parts[1]}.{flipped}", settings=cfg)


def test_jwt_rejects_oversized_token_and_weak_mint_secret() -> None:
    cfg = _test_settings()
    huge_tok = "a" * 8193
    with pytest.raises(JWTAuthError, match="length"):
        decode_access_token(huge_tok, settings=cfg)
    with pytest.raises(JWTAuthError, match="length"):
        verify_neon_auth_jwt(huge_tok, settings=cfg, signing_key="unused")

    weak_cfg = _test_settings(jwt_secret="short-secret")
    with pytest.raises(ValueError, match="32 bytes"):
        mint_access_token(
            profile_id="primary", token_version=1, scopes=("profile:read",), settings=weak_cfg
        )


def test_jwt_ignores_jku_and_x5u_headers() -> None:
    cfg = _test_settings()
    tok_with_jku = pyjwt.encode(
        _base_claims(cfg),
        cfg.jwt_secret,
        algorithm="HS256",
        headers={
            "typ": ACCESS_TOKEN_TYP,
            "jku": "https://attacker.example/jwks.json",
            "x5u": "https://attacker.example/cert.pem",
        },
    )
    # HS256 secret still verifies cleanly without ever fetching jku/x5u
    payload = verify_access_token(tok_with_jku, settings=cfg)
    assert payload["sub"] == "primary"

    # Untrusted key + jku/x5u must fail
    bad_tok = pyjwt.encode(
        _base_claims(cfg),
        "X" * 48,
        algorithm="HS256",
        headers={"typ": ACCESS_TOKEN_TYP, "jku": "https://attacker.example/jwks.json"},
    )
    with pytest.raises(JWTAuthError):
        verify_access_token(bad_tok, settings=cfg)


def test_neon_jwt_rejects_unverified_email_and_overlong_email() -> None:
    cfg = _test_settings()
    priv = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pub = priv.public_key()
    now = int(time.time())

    unverified = pyjwt.encode(
        {
            "sub": "g-1",
            "email": "user@example.com",
            "email_verified": False,
            "iss": cfg.neon_auth_url,
            "exp": now + 300,
        },
        priv,
        algorithm="RS256",
    )
    with pytest.raises(JWTAuthError, match="verified"):
        verify_neon_auth_jwt(unverified, settings=cfg, signing_key=pub)

    overlong_email = ("a" * 245) + "@example.com"  # 257 chars > 254
    assert len(overlong_email) > 254
    too_long = pyjwt.encode(
        {
            "sub": "g-2",
            "email": overlong_email,
            "email_verified": True,
            "iss": cfg.neon_auth_url,
            "exp": now + 300,
        },
        priv,
        algorithm="RS256",
    )
    with pytest.raises(JWTAuthError, match="maximum length"):
        verify_neon_auth_jwt(too_long, settings=cfg, signing_key=pub)


# --- Config canonicalization & production fail-closed ---


def test_cors_origin_canonicalization() -> None:
    assert _canonicalize_cors_origin("https://Home-Theatre-AI.vercel.app/") == "https://home-theatre-ai.vercel.app"
    assert _canonicalize_cors_origin("http://localhost:3000") == "http://localhost:3000"
    for bad in (
        "",
        "*",
        "null",
        "NULL",
        "javascript:alert(1)",
        "ftp://example.com",
        "https://user:pass@example.com",
        "https://example.com/path",
        "https://example.com?q=1",
        "https://example.com#frag",
    ):
        assert _canonicalize_cors_origin(bad) is None, f"Expected reject for {bad!r}"


def test_settings_refuses_cookie_secure_false_in_production(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("HT_ENV", "production")
    monkeypatch.setenv("HT_JWT_SECRET", _TEST_SECRET)
    monkeypatch.setenv("HT_COOKIE_SECURE", "false")
    with pytest.raises(RuntimeError, match="HT_COOKIE_SECURE"):
        Settings.from_env()


# --- FastAPI CORS, security headers, 400/413/422/500 & scrub ---


def _make_client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", _TEST_SECRET)
    monkeypatch.setenv("HT_CORS_ORIGINS", "https://home-theatre-ai.vercel.app,http://localhost:3000")
    app = create_app()
    fake_conn, _ = _make_fake_conn()
    app.dependency_overrides[get_conn] = lambda: fake_conn
    return TestClient(app, raise_server_exceptions=False)


def test_cors_allowlist_and_preflight_headers(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _make_client(monkeypatch)
    allowed_origin = "https://home-theatre-ai.vercel.app"

    ok = client.options(
        "/api/v1/auth/login",
        headers={
            "Origin": allowed_origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, X-TV-Poll-Secret",
        },
    )
    assert ok.status_code == 200
    assert ok.headers.get("access-control-allow-origin") == allowed_origin
    assert "x-tv-poll-secret" in (ok.headers.get("access-control-allow-headers") or "").lower()

    for rejected_origin in ("null", "https://home-theatre-ai.vercel.app.evil.com", "https://preview-abc.vercel.app"):
        bad = client.get("/health", headers={"Origin": rejected_origin})
        assert bad.headers.get("access-control-allow-origin") is None
        assert "Origin" in (bad.headers.get("vary") or "")


def test_security_headers_and_error_responses_carry_cors(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", _TEST_SECRET)
    monkeypatch.setenv("HT_CORS_ORIGINS", "https://home-theatre-ai.vercel.app")
    app = create_app()
    boom_router = APIRouter()

    @boom_router.get("/__test-boom")
    def _boom():
        raise RuntimeError("boom-secret-detail")

    app.include_router(boom_router)
    fake_conn, _ = _make_fake_conn([{"ok": 1}])
    app.dependency_overrides[get_conn] = lambda: fake_conn
    client = TestClient(app, raise_server_exceptions=False)
    origin = "https://home-theatre-ai.vercel.app"

    # /health baseline security headers
    h = client.get("/health", headers={"Origin": origin})
    assert h.status_code in (200, 503)  # may be 503 if schema check expects extra cols; headers must still hold
    assert "Origin" in (h.headers.get("vary") or "")
    assert h.headers.get("x-content-type-options") == "nosniff"
    assert h.headers.get("x-frame-options") == "DENY"
    assert h.headers.get("referrer-policy") == "no-referrer"

    # 400 invalid Content-Length
    r400 = client.get("/health", headers={"Origin": origin, "Content-Length": "notanint"})
    assert r400.status_code == 400
    assert r400.headers.get("access-control-allow-origin") == origin
    assert r400.headers.get("x-content-type-options") == "nosniff"
    assert r400.headers.get("cache-control") == "no-store"
    assert r400.headers.get("content-security-policy")

    # 413 oversized Content-Length
    r413 = client.post(
        "/api/v1/auth/login",
        content=b"x",
        headers={"Origin": origin, "Content-Length": str(10 * 1024 * 1024)},
    )
    assert r413.status_code == 413
    assert r413.headers.get("access-control-allow-origin") == origin
    assert r413.headers.get("cache-control") == "no-store"

    # 422 validation scrub
    r422 = client.post(
        "/api/v1/auth/login",
        json={"profile_id": "bad id!", "password": "UltraSecretPassword!99"},
        headers={"Origin": origin, "X-Requested-With": "HomeTheatreAI"},
    )
    assert r422.status_code == 422
    assert r422.headers.get("access-control-allow-origin") == origin
    assert r422.headers.get("cache-control") == "no-store"
    assert "UltraSecretPassword!99" not in r422.text

    # 500 unhandled exception carries CORS + security headers and hides detail
    r500 = client.get("/__test-boom", headers={"Origin": origin})
    assert r500.status_code == 500
    assert r500.headers.get("access-control-allow-origin") == origin
    assert r500.headers.get("x-content-type-options") == "nosniff"
    assert r500.headers.get("cache-control") == "no-store"
    assert "boom-secret-detail" not in r500.text

    # Auth/profile/recommendations no-store check (even on 401)
    for path in ("/api/v1/profiles", "/api/v1/recommendations"):
        r = client.get(path, headers={"Origin": origin})
        assert r.headers.get("cache-control") == "no-store"
        assert "Origin" in (r.headers.get("vary") or "")


def test_refresh_replay_outside_grace_bumps_token_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", _TEST_SECRET)
    monkeypatch.setattr(auth_router.refresh_rate_limiter, "hit_db", lambda *_a, **_kw: None)

    replayed_raw = "replayed-refresh-token-value"
    replayed_hash = hash_token(replayed_raw)
    stale_rotated_at = datetime.now(timezone.utc) - timedelta(seconds=60)
    future_exp = datetime.now(timezone.utc) + timedelta(days=7)

    conn, executed = _make_fake_conn(
        [
            {
                "id": "sess-1",
                "family_id": "fam-1",
                "profile_id": "primary",
                "refresh_token_hash": "current-active-hash",
                "previous_token_hash": replayed_hash,
                "rotated_at": stale_rotated_at,
                "revoked_at": None,
                "expires_at": future_exp,
                "created_at": stale_rotated_at,
                "token_version": 2,
                "account_type": "household",
                "has_password": True,
                "password_updated_at": None,
            }
        ]
    )
    app = create_app()
    app.dependency_overrides[get_conn] = lambda: conn
    client = TestClient(app)

    client.cookies.set("ht_refresh", replayed_raw)
    res = client.post("/api/v1/auth/refresh", headers={"X-Requested-With": "HomeTheatreAI"})
    assert res.status_code == 401
    joined_sql = "\n".join(sql for sql, _ in executed)
    assert "UPDATE public.profile_sessions SET revoked_at = now()" in joined_sql
    assert "UPDATE public.profiles SET token_version = COALESCE(token_version, 1) + 1" in joined_sql


def test_google_profile_id_uses_sha256_suffix_when_email_missing() -> None:
    sub_a = "provider|very-long-unique-subject-identifier-part-one-AAAA"
    sub_b = "provider|very-long-unique-subject-identifier-part-one-BBBB"
    id_a = auth_router._build_google_profile_id(sub_a, email=None)
    id_b = auth_router._build_google_profile_id(sub_b, email=None)
    assert id_a != id_b
    assert id_a.startswith("google-")
    assert id_b.startswith("google-")


# --- Local latency sanity test ---


def test_local_fastapi_latency_sanity(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _make_client(monkeypatch)
    origin = "https://home-theatre-ai.vercel.app"

    def _measure_ms(fn) -> float:
        t0 = time.perf_counter()
        fn()
        return (time.perf_counter() - t0) * 1000.0

    # Warmup
    client.get("/health")

    health_ms = _measure_ms(lambda: client.get("/health"))
    unauth_ms = _measure_ms(lambda: client.get("/api/v1/profiles", headers={"Origin": origin}))
    preflight_ms = _measure_ms(
        lambda: client.options(
            "/api/v1/auth/login",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Authorization, X-TV-Poll-Secret",
            },
        )
    )
    scrub_ms = _measure_ms(
        lambda: client.post(
            "/api/v1/auth/login",
            json={"profile_id": "bad id!", "password": "secret"},
            headers={"Origin": origin, "X-Requested-With": "HomeTheatreAI"},
        )
    )

    print(
        f"\nLATENCY_MS health={health_ms:.2f} auth_401={unauth_ms:.2f} "
        f"options_preflight={preflight_ms:.2f} validation_422={scrub_ms:.2f}"
    )
    assert health_ms < 500
    assert unauth_ms < 500
    assert preflight_ms < 500
    assert scrub_ms < 500
