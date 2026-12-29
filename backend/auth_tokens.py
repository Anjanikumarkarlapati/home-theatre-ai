"""RFC 8725 JWT minting/verification and CSPRNG refresh/pairing token helpers."""

from __future__ import annotations

import hashlib
import secrets
import threading
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlparse

import jwt
from jwt import InvalidTokenError, PyJWKClient

from backend.config import Settings, get_settings

ACCESS_TOKEN_TYP = "at+jwt"
REMOTE_TOKEN_TYP = "rmt+jwt"
ALLOWED_ALGORITHMS = ("HS256",)
NEON_JWKS_ALGORITHMS = ("RS256", "ES256", "EdDSA")
JWT_LEEWAY_SECONDS = 10
_MAX_JWT_LEN = 8192

_PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_PAIRING_LENGTH = 6
_jwks_lock = threading.Lock()
_jwks_clients: dict[str, PyJWKClient] = {}


class JWTAuthError(InvalidTokenError):
    """Raised when a JWT fails RFC 8725 signature, algorithm, type, audience, or claim validation."""


def remote_audience_for(settings: Settings) -> str:
    return f"{settings.jwt_audience}:remote"


def hash_token(raw_token: str) -> str:
    """Return SHA-256 hex digest of an opaque refresh token or pairing code."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def generate_refresh_token() -> tuple[str, str]:
    """Generate a 256-bit CSPRNG opaque refresh token and its SHA-256 hex hash."""
    raw = secrets.token_urlsafe(32)
    return raw, hash_token(raw)


def generate_pairing_code() -> str:
    """Generate a single-use 6-char uppercase CSPRNG pairing code (no ambiguous 0/O/1/I)."""
    return "".join(secrets.choice(_PAIRING_ALPHABET) for _ in range(_PAIRING_LENGTH))


def mint_access_token(
    *,
    profile_id: str,
    token_version: int,
    scopes: list[str] | tuple[str, ...],
    token_type: str = ACCESS_TOKEN_TYP,
    auth_level: str = "password",
    ttl_seconds: int | None = None,
    settings: Settings | None = None,
) -> tuple[str, dict[str, Any]]:
    """Mint an RFC 8725 compliant HS256 JWT (`at+jwt` or `rmt+jwt`) with separated audience."""
    cfg = settings or get_settings()
    if token_type not in (ACCESS_TOKEN_TYP, REMOTE_TOKEN_TYP):
        raise ValueError(f"Unsupported token type: {token_type}")
    if not isinstance(profile_id, str) or not profile_id.strip():
        raise ValueError("profile_id must be a non-empty string.")
    if isinstance(token_version, bool) or int(token_version) < 1:
        raise ValueError("token_version must be a positive integer.")
    if not isinstance(cfg.jwt_secret, str) or len(cfg.jwt_secret.encode("utf-8")) < 32:
        raise ValueError("jwt_secret must be at least 32 bytes.")

    now = datetime.now(timezone.utc)
    if ttl_seconds is None:
        ttl_seconds = (
            cfg.remote_token_ttl_seconds
            if token_type == REMOTE_TOKEN_TYP
            else cfg.access_token_ttl_seconds
        )
    if isinstance(ttl_seconds, bool) or int(ttl_seconds) < 1:
        raise ValueError("ttl_seconds must be a positive integer.")
    exp = now + timedelta(seconds=int(ttl_seconds))
    jti = secrets.token_hex(16)
    scope_list = [str(s).strip() for s in scopes if str(s).strip()]
    audience = remote_audience_for(cfg) if token_type == REMOTE_TOKEN_TYP else cfg.jwt_audience

    claims: dict[str, Any] = {
        "iss": cfg.jwt_issuer,
        "aud": audience,
        "sub": profile_id,
        "jti": jti,
        "tv": int(token_version),
        "ver": int(token_version),
        "auth_level": auth_level,
        "scope": " ".join(scope_list),
        "iat": int(now.timestamp()),
        "nbf": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    token = jwt.encode(
        claims,
        cfg.jwt_secret,
        algorithm="HS256",
        headers={"typ": token_type},
    )
    return token, claims


def mint_remote_token(
    *,
    profile_id: str,
    token_version: int,
    scopes: list[str] | tuple[str, ...] = ("remote:control",),
    ttl_seconds: int | None = None,
    settings: Settings | None = None,
) -> str:
    """Mint a short-lived `rmt+jwt` scoped strictly to remote control with distinct audience."""
    token, _ = mint_access_token(
        profile_id=profile_id,
        token_version=token_version,
        scopes=scopes,
        token_type=REMOTE_TOKEN_TYP,
        auth_level="remote",
        ttl_seconds=ttl_seconds,
        settings=settings,
    )
    return token


def decode_access_token(
    token: str,
    *,
    allowed_types: tuple[str, ...] = (ACCESS_TOKEN_TYP,),
    settings: Settings | None = None,
) -> dict[str, Any]:
    """Decode and strictly validate an RFC 8725 JWT (`alg=HS256`, `typ`, `iss`, `aud`, `exp`, `nbf`)."""
    cfg = settings or get_settings()
    if not isinstance(token, str) or not token.strip():
        raise JWTAuthError("Empty JWT token.")
    if len(token) > _MAX_JWT_LEN:
        raise JWTAuthError("JWT token exceeds maximum allowed length.")

    try:
        unverified_header = jwt.get_unverified_header(token)
    except InvalidTokenError as exc:
        raise JWTAuthError("Malformed JWT header.") from exc

    alg = str(unverified_header.get("alg") or "")
    typ = str(unverified_header.get("typ") or "")

    if alg not in ALLOWED_ALGORITHMS:
        raise JWTAuthError(f"Disallowed JWT algorithm: {alg}")
    if typ not in allowed_types:
        raise JWTAuthError(f"Unexpected JWT typ: {typ}")

    expected_audience = (
        remote_audience_for(cfg) if typ == REMOTE_TOKEN_TYP else cfg.jwt_audience
    )

    try:
        payload = jwt.decode(
            token,
            cfg.jwt_secret,
            algorithms=list(ALLOWED_ALGORITHMS),
            issuer=cfg.jwt_issuer,
            audience=expected_audience,
            leeway=JWT_LEEWAY_SECONDS,
            options={
                "require": ["iss", "aud", "sub", "jti", "tv", "exp", "iat", "nbf"],
                "verify_signature": True,
                "verify_exp": True,
                "verify_nbf": True,
                "verify_iss": True,
                "verify_aud": True,
                "strict_aud": True,
                "verify_sub": True,
                "verify_jti": True,
                "verify_iat": True,
                "enforce_minimum_key_length": True,
            },
        )
    except InvalidTokenError as exc:
        raise JWTAuthError(str(exc)) from exc

    sub = payload.get("sub")
    jti = payload.get("jti")
    tv = payload.get("tv")
    if not isinstance(sub, str) or not sub.strip():
        raise JWTAuthError("Invalid sub claim.")
    if not isinstance(jti, str) or not jti.strip():
        raise JWTAuthError("Invalid jti claim.")
    if isinstance(tv, bool) or not isinstance(tv, int) or tv < 1:
        raise JWTAuthError("Invalid tv claim.")

    payload["_typ"] = typ
    return payload


def verify_access_token(
    token: str,
    *,
    settings: Settings | None = None,
) -> dict[str, Any]:
    """Validate an `at+jwt` access token (rejects `rmt+jwt` and audience mismatches)."""
    return decode_access_token(token, allowed_types=(ACCESS_TOKEN_TYP,), settings=settings)


def verify_remote_token(
    token: str,
    *,
    settings: Settings | None = None,
) -> dict[str, Any]:
    """Validate an `rmt+jwt` remote control token (rejects `at+jwt` and audience mismatches)."""
    return decode_access_token(token, allowed_types=(REMOTE_TOKEN_TYP,), settings=settings)


def _get_jwks_client(jwks_url: str) -> PyJWKClient:
    with _jwks_lock:
        client = _jwks_clients.get(jwks_url)
        if client is None:
            client = PyJWKClient(jwks_url, cache_keys=True, lifespan=3600, timeout=5)
            _jwks_clients[jwks_url] = client
        return client


def _expected_neon_issuers(neon_auth_url: str, neon_auth_jwks_url: str = "") -> set[str]:
    base = neon_auth_url.strip()
    if not base and neon_auth_jwks_url.strip():
        jwks = neon_auth_jwks_url.strip().rstrip("/")
        marker = "/.well-known/jwks.json"
        if jwks.lower().endswith(marker):
            base = jwks[: -len(marker)]
        else:
            parsed_jwks = urlparse(jwks)
            if parsed_jwks.scheme and parsed_jwks.netloc:
                base = f"{parsed_jwks.scheme}://{parsed_jwks.netloc}"
    if not base:
        return set()
    parsed = urlparse(base)
    origin = f"{parsed.scheme}://{parsed.netloc}" if parsed.scheme and parsed.netloc else ""
    candidates = {base.rstrip("/"), f"{base.rstrip('/')}/"}
    if origin:
        candidates.add(origin)
        candidates.add(f"{origin}/")
    return candidates


def verify_neon_auth_jwt(
    token: str,
    *,
    settings: Settings | None = None,
    signing_key: Any | None = None,
) -> dict[str, Any]:
    """Cryptographically verify a Neon Auth (Managed Better Auth) Google JWT via JWKS."""
    cfg = settings or get_settings()
    if not isinstance(token, str) or not token.strip():
        raise JWTAuthError("Missing Neon Auth token.")
    if len(token) > _MAX_JWT_LEN:
        raise JWTAuthError("Neon Auth token exceeds maximum allowed length.")
    if signing_key is None and not cfg.neon_auth_jwks_url:
        raise JWTAuthError("Neon Auth JWKS URL is not configured on the server.")

    try:
        header = jwt.get_unverified_header(token)
    except InvalidTokenError as exc:
        raise JWTAuthError("Malformed Neon Auth JWT header.") from exc

    alg = str(header.get("alg") or "")
    if alg not in NEON_JWKS_ALGORITHMS:
        raise JWTAuthError(f"Disallowed Neon Auth JWT algorithm: {alg}")

    try:
        key_obj = signing_key
        if key_obj is None:
            jwk_client = _get_jwks_client(cfg.neon_auth_jwks_url)
            key_obj = jwk_client.get_signing_key_from_jwt(token).key
        payload = jwt.decode(
            token,
            key_obj,
            algorithms=list(NEON_JWKS_ALGORITHMS),
            leeway=JWT_LEEWAY_SECONDS,
            options={
                "require": ["sub", "exp"],
                "verify_signature": True,
                "verify_exp": True,
                "verify_aud": False,
                "verify_iss": False,
            },
        )
    except InvalidTokenError as exc:
        raise JWTAuthError(f"Invalid Neon Auth token: {exc}") from exc
    except Exception as exc:
        raise JWTAuthError("Unable to verify Neon Auth signing key.") from exc

    expected_issuers = _expected_neon_issuers(cfg.neon_auth_url, cfg.neon_auth_jwks_url)
    if expected_issuers:
        iss = str(payload.get("iss") or "").strip()
        if not iss or iss not in expected_issuers:
            raise JWTAuthError("Missing or unexpected Neon Auth token issuer.")
    if cfg.neon_auth_audience:
        raw_aud = payload.get("aud")
        aud_values = (
            [raw_aud.strip()]
            if isinstance(raw_aud, str)
            else [str(x).strip() for x in raw_aud] if isinstance(raw_aud, list) else []
        )
        if cfg.neon_auth_audience not in aud_values:
            raise JWTAuthError("Missing or unexpected Neon Auth token audience.")

    sub = str(payload.get("sub") or "").strip()
    if not sub or len(sub) > 128:
        raise JWTAuthError("Invalid subject claim in Neon Auth token.")

    email_raw = payload.get("email")
    if isinstance(email_raw, str) and email_raw.strip():
        email = email_raw.strip().lower()
        if len(email) > 254:
            raise JWTAuthError("Neon Auth email address exceeds maximum length.")
    else:
        email = ""
    if email and payload.get("email_verified") is not True:
        raise JWTAuthError("Neon Auth email address is not verified.")
    name_raw = payload.get("name")
    name = str(name_raw).strip()[:60] if isinstance(name_raw, str) and name_raw.strip() else ""
    pic_raw = payload.get("picture") or payload.get("image")
    avatar_url = (
        str(pic_raw).strip()[:500]
        if isinstance(pic_raw, str) and pic_raw.strip().startswith("https://")
        else None
    )

    return {
        "sub": sub,
        "email": email,
        "name": name,
        "avatar_url": avatar_url,
    }
