"""FastAPI authentication, authorization, CSRF, and bounded/DB-backed rate-limiting dependencies."""

from __future__ import annotations

import hashlib
import ipaddress
import logging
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

logger = logging.getLogger("home_theatre_api.auth")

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


def _normalize_ip(raw: str | None) -> str | None:
    if not raw:
        return None
    candidate = raw.strip()
    if not candidate:
        return None
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return None


def extract_client_ip(request: Request) -> str:
    """Extract client IP safely; honors rightmost trusted X-Forwarded-For hop only when HT_TRUST_PROXY=true."""
    trust_proxy = os.getenv("HT_TRUST_PROXY", "").strip().lower() in ("1", "true", "yes", "on")
    if trust_proxy:
        xff = (request.headers.get("x-forwarded-for") or "").strip()
        if xff:
            parts = [p.strip() for p in xff.split(",") if p.strip()]
            if parts:
                try:
                    hops = max(1, int(os.getenv("HT_TRUSTED_PROXY_HOPS", "1").strip() or "1"))
                except ValueError:
                    hops = 1
                idx = max(0, len(parts) - hops)
                parsed = _normalize_ip(parts[idx])
                if parsed is not None:
                    return parsed
    host = request.client.host if request.client else None
    parsed_host = _normalize_ip(host)
    if parsed_host is not None:
        return parsed_host
    return (host or "unknown")[:64]


def _safe_rollback(conn: Any, savepoint: str | None = None) -> None:
    if savepoint is not None:
        try:
            with conn.cursor() as cur:
                cur.execute(f"ROLLBACK TO SAVEPOINT {savepoint}")
                cur.execute(f"RELEASE SAVEPOINT {savepoint}")
            return
        except Exception:
            pass
    rollback = getattr(conn, "rollback", None)
    if callable(rollback):
        try:
            rollback()
        except Exception:
            pass


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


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
        raw = f"{self.namespace}:{client_ip or 'unknown'}:{scope_key}"
        if len(raw) <= 200:
            return raw
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]
        return f"{self.namespace}:h:{digest}"

    def _raise_429(self, retry_after: int) -> None:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many attempts. Please wait and try again.",
            headers={
                "Retry-After": str(max(1, retry_after)),
                "X-RateLimit-Limit": str(self.max_attempts),
                "X-RateLimit-Remaining": "0",
            },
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

    def record_failure(self, client_ip: str, scope_key: str, now: float | None = None) -> int:
        ts = time.monotonic() if now is None else now
        key = (client_ip or "unknown", scope_key)
        with self._lock:
            self._evict_if_full(ts)
            bucket = self._attempts.setdefault(key, deque())
            self._prune(bucket, ts)
            bucket.append(ts)
            return len(bucket)

    def hit(
        self,
        client_ip: str,
        scope_key: str,
        now: float | None = None,
        *,
        request: Request | None = None,
    ) -> bool:
        """Check and count a request (Redis atomic window first, then memory fallback).

        Returns True when Redis enforced the distributed counter, False on local fallback.
        """
        redis_key = self._db_bucket_key(client_ip, scope_key)
        count = app_cache.incr_window(redis_key, self.window_seconds)
        if count is not None:
            remaining = max(0, self.max_attempts - count)
            if request is not None:
                request.state.rate_limit = (self.max_attempts, remaining)
            if count > self.max_attempts:
                self._raise_429(self.window_seconds)
            return True
        self.check(client_ip, scope_key, now=now)
        mem_count = self.record_failure(client_ip, scope_key, now=now)
        if request is not None:
            request.state.rate_limit = (self.max_attempts, max(0, self.max_attempts - mem_count))
        return False

    def check_db(
        self,
        conn: psycopg.Connection[dict[str, Any]] | None,
        client_ip: str,
        scope_key: str,
    ) -> None:
        """Check DB-backed bucket when available, falling back cleanly without poisoning conn."""
        self.check(client_ip, scope_key)
        if conn is None:
            return
        db_key = self._db_bucket_key(client_ip, scope_key)
        sp = "sp_auth_rl_check"
        try:
            with conn.cursor() as cur:
                cur.execute(f"SAVEPOINT {sp}")
                cur.execute(
                    """
                    SELECT attempt_count, window_start
                    FROM public.auth_rate_limits
                    WHERE bucket_key = %s
                    """,
                    (db_key,),
                )
                row = cur.fetchone()
                cur.execute(f"RELEASE SAVEPOINT {sp}")
        except Exception as exc:
            logger.debug("Rate-limit DB check fallback (%s): %s", self.namespace, type(exc).__name__)
            _safe_rollback(conn, savepoint=sp)
            return
        if not row or not row.get("window_start"):
            return
        now_dt = datetime.now(timezone.utc)
        elapsed = (now_dt - _ensure_utc(row["window_start"])).total_seconds()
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
        sp = "sp_auth_rl_record"
        try:
            with conn.cursor() as cur:
                cur.execute(f"SAVEPOINT {sp}")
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
                cur.execute(f"RELEASE SAVEPOINT {sp}")
                conn.commit()
        except Exception as exc:
            logger.debug("Rate-limit DB record fallback (%s): %s", self.namespace, type(exc).__name__)
            _safe_rollback(conn, savepoint=sp)
            return

    def hit_db(
        self,
        conn: psycopg.Connection[dict[str, Any]] | None,
        client_ip: str,
        scope_key: str,
        *,
        request: Request | None = None,
    ) -> None:
        """Atomically check and increment Redis (skipping DB write when active) or Postgres bucket."""
        used_redis = self.hit(client_ip, scope_key, request=request)
        if used_redis or conn is None:
            return
        db_key = self._db_bucket_key(client_ip, scope_key)
        sp = "sp_auth_rl_hit"
        row: dict[str, Any] | None = None
        try:
            with conn.cursor() as cur:
                cur.execute(f"SAVEPOINT {sp}")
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
                    RETURNING attempt_count, window_start
                    """,
                    (db_key, self.window_seconds, self.window_seconds),
                )
                row = cur.fetchone()
                cur.execute(f"RELEASE SAVEPOINT {sp}")
                conn.commit()
        except Exception as exc:
            logger.debug("Rate-limit DB hit fallback (%s): %s", self.namespace, type(exc).__name__)
            _safe_rollback(conn, savepoint=sp)
            return
        if row:
            attempt_count = int(row.get("attempt_count") or 0)
            if request is not None:
                request.state.rate_limit = (self.max_attempts, max(0, self.max_attempts - attempt_count))
            if row.get("window_start") and attempt_count > self.max_attempts:
                elapsed = (datetime.now(timezone.utc) - _ensure_utc(row["window_start"])).total_seconds()
                self._raise_429(int(self.window_seconds - elapsed))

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
        sp = "sp_auth_rl_reset"
        try:
            with conn.cursor() as cur:
                cur.execute(f"SAVEPOINT {sp}")
                cur.execute("DELETE FROM public.auth_rate_limits WHERE bucket_key = %s", (db_key,))
                cur.execute(f"RELEASE SAVEPOINT {sp}")
                conn.commit()
        except Exception as exc:
            logger.debug("Rate-limit DB reset fallback (%s): %s", self.namespace, type(exc).__name__)
            _safe_rollback(conn, savepoint=sp)
            return

    def clear_all(self) -> None:
        with self._lock:
            self._attempts.clear()


LoginRateLimiter = SlidingWindowRateLimiter

login_rate_limiter = SlidingWindowRateLimiter(max_attempts=5, window_seconds=900, namespace="login")
login_ip_rate_limiter = SlidingWindowRateLimiter(max_attempts=20, window_seconds=900, namespace="login_ip")
google_auth_rate_limiter = SlidingWindowRateLimiter(max_attempts=20, window_seconds=300, namespace="google_auth")
pair_rate_limiter = SlidingWindowRateLimiter(max_attempts=10, window_seconds=900, namespace="pair")
pair_global_rate_limiter = SlidingWindowRateLimiter(max_attempts=60, window_seconds=300, namespace="pair_global")
pairing_code_rate_limiter = SlidingWindowRateLimiter(max_attempts=10, window_seconds=300, namespace="pairing_code")
refresh_rate_limiter = SlidingWindowRateLimiter(max_attempts=30, window_seconds=300, namespace="refresh")
logout_rate_limiter = SlidingWindowRateLimiter(max_attempts=30, window_seconds=300, namespace="logout")
recs_rate_limiter = SlidingWindowRateLimiter(max_attempts=60, window_seconds=60, namespace="recs")
retrain_rate_limiter = SlidingWindowRateLimiter(max_attempts=6, window_seconds=300, namespace="retrain")
concierge_rate_limiter = SlidingWindowRateLimiter(max_attempts=20, window_seconds=60, namespace="concierge")
smart_search_rate_limiter = SlidingWindowRateLimiter(max_attempts=30, window_seconds=60, namespace="smart_search")
assistant_rate_limiter = SlidingWindowRateLimiter(max_attempts=20, window_seconds=60, namespace="assistant")
social_rate_limiter = SlidingWindowRateLimiter(max_attempts=60, window_seconds=60, namespace="social")
events_rate_limiter = SlidingWindowRateLimiter(max_attempts=120, window_seconds=60, namespace="events")
profile_read_rate_limiter = SlidingWindowRateLimiter(max_attempts=180, window_seconds=60, namespace="profile_read")
profile_write_rate_limiter = SlidingWindowRateLimiter(max_attempts=120, window_seconds=60, namespace="profile_write")
catalog_read_rate_limiter = SlidingWindowRateLimiter(max_attempts=120, window_seconds=60, namespace="catalog_read")


def check_expected_identity_headers(request: Request, profile_id: str) -> None:
    """Validate optional X-Expected-* headers; on mismatch wipe refresh cookie and return 409."""
    target = (profile_id or "").strip().lower()
    exp_id = (request.headers.get("x-expected-profile-id") or "").strip().lower()
    exp_email = (request.headers.get("x-expected-profile-email") or "").strip().lower()
    exp_local = (request.headers.get("x-expected-local-user") or "").strip().lower().lstrip("@")
    mismatch = False
    if exp_id and exp_id != target:
        mismatch = True
    if exp_email and exp_email != target:
        mismatch = True
    if exp_local:
        expected_local_id = f"local_{exp_local}"
        if expected_local_id != target and exp_local != target:
            mismatch = True
    if mismatch:
        cfg = get_settings()
        samesite = "None" if cfg.cookie_secure else "Lax"
        secure_attr = "; Secure" if cfg.cookie_secure else ""
        cookie_hdr = f"ht_refresh=; Path=/api/v1/auth; Max-Age=0; HttpOnly; SameSite={samesite}{secure_attr}"
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Account session mismatch. Please re-authenticate.",
            headers={"Set-Cookie": cookie_hdr, "Cache-Control": "no-store"},
        )


def _normalize_origin(raw: str) -> str | None:
    stripped = raw.strip().rstrip("/")
    if not stripped:
        return None
    if stripped.lower() == "null":
        return "null"
    parsed = urlparse(stripped)
    scheme = parsed.scheme.lower()
    netloc = parsed.netloc.lower()
    if scheme not in ("http", "https") or not netloc:
        return None
    return f"{scheme}://{netloc}"


def _extract_origin(request: Request) -> str | None:
    origin = request.headers.get("origin")
    if origin is not None and origin.strip():
        return _normalize_origin(origin)
    referer = request.headers.get("referer")
    if referer is not None and referer.strip():
        return _normalize_origin(referer)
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
    allowed = {norm for o in cfg.cors_origins if (norm := _normalize_origin(o)) and norm != "null"}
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
    conn: psycopg.Connection[dict[str, Any]] | None,
    allowed_types: tuple[str, ...],
    *,
    conn_factory: Callable[[], Any] | None = None,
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
    raw_tv = claims.get("tv")
    if not profile_id or isinstance(raw_tv, bool) or not isinstance(raw_tv, int) or raw_tv < 1:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired access token.",
        )
    token_version = raw_tv
    jti = str(claims.get("jti") or "")
    token_type = str(claims.get("_typ") or ACCESS_TOKEN_TYP)
    auth_level = str(claims.get("auth_level") or "password")
    raw_scope = str(claims.get("scope") or "")
    scopes = tuple(s for s in raw_scope.split() if s)

    def _check_row(active_conn: psycopg.Connection[dict[str, Any]]) -> dict[str, Any] | None:
        with active_conn.cursor() as cur:
            cur.execute(
                "SELECT token_version FROM public.profiles WHERE id = %s",
                (profile_id,),
            )
            return cur.fetchone()

    if conn is not None:
        row = _check_row(conn)
    else:
        factory = conn_factory or get_conn
        resource = factory()
        if hasattr(resource, "__next__"):
            try:
                active_conn = next(resource)
                row = _check_row(active_conn)
            finally:
                resource.close()
        else:
            row = _check_row(resource)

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
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> Principal:
    """Require a valid `at+jwt` access token whose `tv` matches `profiles.token_version`."""
    conn_factory = request.app.dependency_overrides.get(get_conn, get_conn)
    return _resolve_principal(credentials, None, (ACCESS_TOKEN_TYP,), conn_factory=conn_factory)


def require_any_principal(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> Principal:
    """Accept either `at+jwt` or `rmt+jwt` (for remote voice/control routes)."""
    conn_factory = request.app.dependency_overrides.get(get_conn, get_conn)
    return _resolve_principal(
        credentials,
        None,
        (ACCESS_TOKEN_TYP, REMOTE_TOKEN_TYP),
        conn_factory=conn_factory,
    )


def is_guest_profile_id(profile_id: str | None) -> bool:
    """Return True for device-local guest identifiers that must never persist in Neon."""
    if not profile_id:
        return True
    normalized = profile_id.strip().lower()
    return normalized == "guest" or normalized.startswith("guest-") or normalized.startswith("guest_")


def require_central_profile(profile_id: str, principal: Principal | None = None) -> None:
    """Reject Guest accounts from reading or writing central Neon storage."""
    if is_guest_profile_id(profile_id) or (principal is not None and (is_guest_profile_id(principal.profile_id) or principal.auth_level == "guest")):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Guest accounts are device-local only and cannot access central Neon storage.",
        )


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
