"""RFC 8725 JWT minting/verification and CSPRNG refresh/pairing token helpers."""

from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

import jwt
from jwt import InvalidTokenError

from backend.config import Settings, get_settings

ACCESS_TOKEN_TYP = "at+jwt"
REMOTE_TOKEN_TYP = "rmt+jwt"
ALLOWED_ALGORITHMS = ("HS256",)
JWT_LEEWAY_SECONDS = 10

_PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_PAIRING_LENGTH = 6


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
    ttl_seconds: int | None = None,
    settings: Settings | None = None,
) -> tuple[str, dict[str, Any]]:
    """Mint an RFC 8725 compliant HS256 JWT (`at+jwt` or `rmt+jwt`)."""
    cfg = settings or get_settings()
    if token_type not in (ACCESS_TOKEN_TYP, REMOTE_TOKEN_TYP):
        raise ValueError(f"Unsupported token type: {token_type}")

    now = datetime.now(timezone.utc)
    if ttl_seconds is None:
        ttl_seconds = (
            cfg.remote_token_ttl_seconds
            if token_type == REMOTE_TOKEN_TYP
            else cfg.access_token_ttl_seconds
        )
    exp = now + timedelta(seconds=int(ttl_seconds))
    jti = secrets.token_hex(16)
    scope_list = [str(s).strip() for s in scopes if str(s).strip()]

    claims: dict[str, Any] = {
        "iss": cfg.jwt_issuer,
        "aud": cfg.jwt_audience,
        "sub": profile_id,
        "jti": jti,
        "tv": int(token_version),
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


def decode_access_token(
    token: str,
    *,
    allowed_types: tuple[str, ...] = (ACCESS_TOKEN_TYP,),
    settings: Settings | None = None,
) -> dict[str, Any]:
    """Decode and strictly validate an RFC 8725 JWT (`alg=HS256`, `typ`, `iss`, `aud`, `exp`, `nbf`)."""
    cfg = settings or get_settings()
    if not isinstance(token, str) or not token.strip():
        raise InvalidTokenError("Empty JWT token.")

    unverified_header = jwt.get_unverified_header(token)
    alg = str(unverified_header.get("alg") or "")
    typ = str(unverified_header.get("typ") or "")

    if alg not in ALLOWED_ALGORITHMS:
        raise InvalidTokenError(f"Disallowed JWT algorithm: {alg}")
    if typ not in allowed_types:
        raise InvalidTokenError(f"Unexpected JWT typ: {typ}")

    payload = jwt.decode(
        token,
        cfg.jwt_secret,
        algorithms=list(ALLOWED_ALGORITHMS),
        issuer=cfg.jwt_issuer,
        audience=cfg.jwt_audience,
        leeway=JWT_LEEWAY_SECONDS,
        options={
            "require": ["iss", "aud", "sub", "jti", "tv", "exp", "iat", "nbf"],
            "verify_signature": True,
            "verify_exp": True,
            "verify_nbf": True,
            "verify_iss": True,
            "verify_aud": True,
        },
    )
    payload["_typ"] = typ
    return payload
