"""FastAPI authentication, authorization, CSRF, and rate-limiting dependencies."""

from __future__ import annotations

import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Any, Callable
from urllib.parse import urlparse

import psycopg
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import InvalidTokenError

from backend.auth_tokens import ACCESS_TOKEN_TYP, REMOTE_TOKEN_TYP, decode_access_token
from backend.config import get_settings
from backend.db import get_conn

_bearer = HTTPBearer(auto_error=False)
CSRF_HEADER_NAME = "X-Requested-With"
CSRF_HEADER_VALUE = "HomeTheatreAI"


@dataclass(frozen=True)
class Principal:
    profile_id: str
    token_version: int
    scopes: tuple[str, ...]
    token_type: str
    jti: str

    def has_scope(self, scope: str) -> bool:
        return scope in self.scopes


class LoginRateLimiter:
    """Thread-safe sliding-window login rate limiter keyed by (client_ip, profile_id)."""

    def __init__(self, max_attempts: int = 5, window_seconds: int = 900) -> None:
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self._lock = threading.Lock()
        self._attempts: dict[tuple[str, str], deque[float]] = {}

    def _prune(self, bucket: deque[float], now: float) -> None:
        cutoff = now - self.window_seconds
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()

    def check(self, client_ip: str, profile_id: str, now: float | None = None) -> None:
        ts = time.monotonic() if now is None else now
        key = (client_ip or "unknown", profile_id)
        with self._lock:
            bucket = self._attempts.get(key)
            if not bucket:
                return
            self._prune(bucket, ts)
            if len(bucket) >= self.max_attempts:
                retry_after = max(1, int(self.window_seconds - (ts - bucket[0])))
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many failed login attempts. Please wait and try again.",
                    headers={"Retry-After": str(retry_after)},
                )

    def record_failure(self, client_ip: str, profile_id: str, now: float | None = None) -> None:
        ts = time.monotonic() if now is None else now
        key = (client_ip or "unknown", profile_id)
        with self._lock:
            bucket = self._attempts.setdefault(key, deque())
            self._prune(bucket, ts)
            bucket.append(ts)

    def reset(self, client_ip: str, profile_id: str) -> None:
        key = (client_ip or "unknown", profile_id)
        with self._lock:
            self._attempts.pop(key, None)

    def clear_all(self) -> None:
        with self._lock:
            self._attempts.clear()


login_rate_limiter = LoginRateLimiter()


def _extract_origin(request: Request) -> str | None:
    origin = request.headers.get("origin")
    if origin:
        return origin.strip().rstrip("/")
    referer = request.headers.get("referer")
    if referer:
        parsed = urlparse(referer.strip())
        if parsed.scheme and parsed.netloc:
            return f"{parsed.scheme}://{parsed.netloc}".rstrip("/")
    return None


def require_csrf(request: Request) -> None:
    """Enforce `X-Requested-With: HomeTheatreAI` + allowlisted Origin on cookie endpoints."""
    cfg = get_settings()
    xrw = (request.headers.get(CSRF_HEADER_NAME) or "").strip()
    if xrw != CSRF_HEADER_VALUE:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing or invalid CSRF header.",
        )

    origin = _extract_origin(request)
    allowed = {o.rstrip("/") for o in cfg.cors_origins}
    if origin is not None and origin not in allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Origin is not permitted for credentialed requests.",
        )


def _resolve_principal(
    credentials: HTTPAuthorizationCredentials | None,
    conn: psycopg.Connection[dict[str, Any]],
    allowed_types: tuple[str, ...],
) -> Principal:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing bearer access token.",
        )
    try:
        claims = decode_access_token(credentials.credentials, allowed_types=allowed_types)
    except InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired access token.",
        ) from exc

    profile_id = str(claims.get("sub") or "")
    token_version = int(claims.get("tv") or 0)
    jti = str(claims.get("jti") or "")
    token_type = str(claims.get("_typ") or ACCESS_TOKEN_TYP)
    raw_scope = str(claims.get("scope") or "")
    scopes = tuple(s for s in raw_scope.split() if s)

    with conn.cursor() as cur:
        cur.execute(
            "SELECT token_version FROM public.profiles WHERE id = %s",
            (profile_id,),
        )
        row = cur.fetchone()
    if not row:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Profile no longer exists.",
        )
    current_tv = int(row.get("token_version") or 1)
    if current_tv != token_version:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session has been revoked.",
        )

    return Principal(
        profile_id=profile_id,
        token_version=token_version,
        scopes=scopes,
        token_type=token_type,
        jti=jti,
    )


def require_principal(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> Principal:
    """Require a valid `at+jwt` access token whose `tv` matches `profiles.token_version`."""
    return _resolve_principal(credentials, conn, (ACCESS_TOKEN_TYP,))


def require_any_principal(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> Principal:
    """Accept either `at+jwt` or `rmt+jwt` (for remote voice/control routes)."""
    return _resolve_principal(credentials, conn, (ACCESS_TOKEN_TYP, REMOTE_TOKEN_TYP))


def require_same_profile(profile_id: str, principal: Principal) -> None:
    """Enforce strict tenant/profile isolation (`principal.profile_id == profile_id`)."""
    if principal.profile_id != profile_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied for another profile.",
        )


def require_scope(scope: str) -> Callable[[Principal], Principal]:
    def _dep(principal: Principal = Depends(require_principal)) -> Principal:
        if not principal.has_scope(scope):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Missing required scope: {scope}.",
            )
        return principal

    return _dep
