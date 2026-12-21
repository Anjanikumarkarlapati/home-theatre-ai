"""FastAPI authentication, authorization, CSRF, and bounded/DB-backed rate-limiting dependencies."""

from __future__ import annotations

import os
import threading
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable
from urllib.parse import urlparse

import psycopg
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import InvalidTokenError

from backend.auth_tokens import ACCESS_TOKEN_TYP, REMOTE_TOKEN_TYP, decode_access_token
from backend.cache import app_cache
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
    auth_level: str = "password"

    def has_scope(self, scope: str) -> bool:
        return scope in self.scopes


def extract_client_ip(request: Request) -> str:
    """Extract client IP safely; honors X-Forwarded-For only when HT_TRUST_PROXY=true."""
    trust_proxy = os.getenv("HT_TRUST_PROXY", "").strip().lower() in ("1", "true", "yes", "on")
    if trust_proxy:
        xff = (request.headers.get("x-forwarded-for") or "").strip()
        if xff:
            first = xff.split(",")[0].strip()
            if first:
                return first[:64]
    return request.client.host if request.client else "unknown"


class SlidingWindowRateLimiter:
    """Thread-safe bounded sliding-window rate limiter with optional Postgres persistence."""

    def __init__(
        self,
        max_attempts: int = 5,
        window_seconds: int = 900,
        *,
        namespace: str = "auth",
        max_keys: int = 10_000,
    ) -> None:
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self.namespace = namespace
        self.max_keys = max_keys
        self._lock = threading.Lock()
        self._attempts: dict[tuple[str, str], deque[float]] = {}

    def _prune(self, bucket: deque[float], now: float) -> None:
        cutoff = now - self.window_seconds
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()

    def _evict_if_full(self, now: float) -> None:
        if len(self._attempts) < self.max_keys:
            return
        stale_keys: list[tuple[str, str]] = []
        for k, bucket in self._attempts.items():
            self._prune(bucket, now)
            if not bucket:
                stale_keys.append(k)
        for k in stale_keys:
            self._attempts.pop(k, None)
        while len(self._attempts) >= self.max_keys:
            oldest_key = next(iter(self._attempts))
            self._attempts.pop(oldest_key, None)

    def _db_bucket_key(self, client_ip: str, scope_key: str) -> str:
        return f"{self.namespace}:{client_ip or 'unknown'}:{scope_key}"[:200]

    def _raise_429(self, retry_after: int) -> None:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many attempts. Please wait and try again.",
            headers={"Retry-After": str(max(1, retry_after))},
        )

    def check(self, client_ip: str, scope_key: str, now: float | None = None) -> None:
        ts = time.monotonic() if now is None else now
        key = (client_ip or "unknown", scope_key)
        with self._lock:
            bucket = self._attempts.get(key)
            if not bucket:
                return
            self._prune(bucket, ts)
            if len(bucket) >= self.max_attempts:
                retry_after = max(1, int(self.window_seconds - (ts - bucket[0])))
                self._raise_429(retry_after)

    def record_failure(self, client_ip: str, scope_key: str, now: float | None = None) -> None:
        ts = time.monotonic() if now is None else now
        key = (client_ip or "unknown", scope_key)
        with self._lock:
            self._evict_if_full(ts)
            bucket = self._attempts.setdefault(key, deque())
            self._prune(bucket, ts)
            bucket.append(ts)

    def hit(self, client_ip: str, scope_key: str, now: float | None = None) -> None:
        """Check and immediately count a request (Redis atomic window first, then memory fallback)."""
        redis_key = self._db_bucket_key(client_ip, scope_key)
        count = app_cache.incr_window(redis_key, self.window_seconds)
        if count is not None:
            if count > self.max_attempts:
                self._raise_429(self.window_seconds)
            return
        self.check(client_ip, scope_key, now=now)
        self.record_failure(client_ip, scope_key, now=now)

    def check_db(
        self,
        conn: psycopg.Connection[dict[str, Any]] | None,
        client_ip: str,
        scope_key: str,
    ) -> None:
        """Check DB-backed bucket when available, falling back to in-memory limiter."""
        self.check(client_ip, scope_key)
        if conn is None:
            return
        db_key = self._db_bucket_key(client_ip, scope_key)
        try:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT attempt_count, window_start
                    FROM public.auth_rate_limits
                    WHERE bucket_key = %s
                    """,
                    (db_key,),
                )
                row = cur.fetchone()
        except Exception:
            return
        if not row or not row.get("window_start"):
            return
        now_dt = datetime.now(timezone.utc)
        elapsed = (now_dt - row["window_start"]).total_seconds()
        if elapsed < self.window_seconds and int(row.get("attempt_count") or 0) >= self.max_attempts:
            self._raise_429(int(self.window_seconds - elapsed))

    def record_failure_db(
        self,
        conn: psycopg.Connection[dict[str, Any]] | None,
        client_ip: str,
        scope_key: str,
    ) -> None:
        self.record_failure(client_ip, scope_key)
        if conn is None:
            return
        db_key = self._db_bucket_key(client_ip, scope_key)
        try:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO public.auth_rate_limits (bucket_key, attempt_count, window_start, updated_at)
                    VALUES (%s, 1, now(), now())
                    ON CONFLICT (bucket_key) DO UPDATE
                    SET attempt_count = CASE
                          WHEN EXTRACT(EPOCH FROM (now() - public.auth_rate_limits.window_start)) >= %s
                            THEN 1
                          ELSE public.auth_rate_limits.attempt_count + 1
                        END,
                        window_start = CASE
                          WHEN EXTRACT(EPOCH FROM (now() - public.auth_rate_limits.window_start)) >= %s
                            THEN now()
                          ELSE public.auth_rate_limits.window_start
                        END,
                        updated_at = now()
                    """,
                    (db_key, self.window_seconds, self.window_seconds),
                )
                conn.commit()
        except Exception:
            return

    def reset(self, client_ip: str, scope_key: str) -> None:
        key = (client_ip or "unknown", scope_key)
        with self._lock:
            self._attempts.pop(key, None)

    def reset_db(
        self,
        conn: psycopg.Connection[dict[str, Any]] | None,
        client_ip: str,
        scope_key: str,
    ) -> None:
        self.reset(client_ip, scope_key)
        if conn is None:
            return
        db_key = self._db_bucket_key(client_ip, scope_key)
        try:
            with conn.cursor() as cur:
                cur.execute("DELETE FROM public.auth_rate_limits WHERE bucket_key = %s", (db_key,))
                conn.commit()
        except Exception:
            return

    def clear_all(self) -> None:
        with self._lock:
            self._attempts.clear()


LoginRateLimiter = SlidingWindowRateLimiter

login_rate_limiter = SlidingWindowRateLimiter(max_attempts=5, window_seconds=900, namespace="login")
open_session_rate_limiter = SlidingWindowRateLimiter(max_attempts=15, window_seconds=300, namespace="open_session")
pair_rate_limiter = SlidingWindowRateLimiter(max_attempts=10, window_seconds=900, namespace="pair")
refresh_rate_limiter = SlidingWindowRateLimiter(max_attempts=30, window_seconds=300, namespace="refresh")
smart_search_rate_limiter = SlidingWindowRateLimiter(max_attempts=30, window_seconds=60, namespace="smart_search")
assistant_rate_limiter = SlidingWindowRateLimiter(max_attempts=20, window_seconds=60, namespace="assistant")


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
    """Enforce `X-Requested-With: HomeTheatreAI` + allowlisted Origin (fail-closed in prod)."""
    cfg = get_settings()
    xrw = (request.headers.get(CSRF_HEADER_NAME) or "").strip()
    if xrw != CSRF_HEADER_VALUE:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing or invalid CSRF header.",
        )

    origin = _extract_origin(request)
    allowed = {o.rstrip("/") for o in cfg.cors_origins}
    if cfg.env not in ("local", "test") and origin is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Origin header is required for credentialed requests.",
        )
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
    auth_level = str(claims.get("auth_level") or "password")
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
        auth_level=auth_level,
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
