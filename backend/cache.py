"""JSON-only hybrid cache: optional Redis with bounded thread-safe in-memory TTL fallback."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import threading
import time
from collections import OrderedDict
from typing import Any
from urllib.parse import urlparse

logger = logging.getLogger("home_theatre_api.cache")

_KEY_PREFIX = "ht:v1:"
_DEFAULT_MAX_ENTRIES = 2048
_MAX_VALUE_BYTES = 512 * 1024  # 512 KiB cap per cached entry
_MAX_KEY_LEN = 180
_ALLOWED_REDIS_SCHEMES = frozenset({"redis", "rediss", "unix"})
_REDIS_GLOB_RE = re.compile(r"([\\*?\[\]])")


def _escape_redis_glob(raw: str) -> str:
    return _REDIS_GLOB_RE.sub(r"\\\1", raw)


_INCR_WINDOW_LUA = """
local c = redis.call('INCR', KEYS[1])
if c == 1 or redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return c
"""


def _is_loopback_host(host: str | None) -> bool:
    return (host or "").strip().lower() in ("127.0.0.1", "localhost", "::1")


def _is_safe_redis_url(raw_url: str) -> bool:
    if not raw_url or any(ord(ch) < 32 or ord(ch) == 127 for ch in raw_url):
        return False
    parsed = urlparse(raw_url)
    return parsed.scheme.lower() in _ALLOWED_REDIS_SCHEMES


class HybridCache:
    """Thread-safe JSON-only cache backed by Redis when REDIS_URL is configured and reachable.

    Never uses pickle. Gracefully degrades to a bounded in-memory LRU/TTL cache on any Redis
    connection or timeout error so local/single-node deployments stay responsive.
    """

    def __init__(
        self,
        redis_url: str | None = None,
        *,
        prefix: str = _KEY_PREFIX,
        max_entries: int = _DEFAULT_MAX_ENTRIES,
        redis_client: Any = None,
    ) -> None:
        self._prefix = prefix
        self._max_entries = max(64, int(max_entries))
        self._lock = threading.RLock()
        self._mem: OrderedDict[str, tuple[float, str]] = OrderedDict()
        self._mem_counters: OrderedDict[str, tuple[float, int]] = OrderedDict()
        self._redis_url = (redis_url if redis_url is not None else os.getenv("REDIS_URL", "")).strip()
        self._redis: Any = redis_client
        self._redis_failed_until: float = 0.0
        self._initialized = redis_client is not None

    def _full_key(self, key: str) -> str:
        clean = re.sub(r"[\x00-\x20\x7f]+", "_", str(key))
        if len(clean) > _MAX_KEY_LEN:
            digest = hashlib.sha256(clean.encode("utf-8")).hexdigest()[:32]
            clean = f"h:{digest}"
        return f"{self._prefix}{clean}"

    def _get_redis(self) -> Any | None:
        if self._redis_failed_until > time.monotonic():
            return None
        if self._initialized:
            return self._redis
        with self._lock:
            if self._initialized:
                return self._redis
            if not self._redis_url:
                self._initialized = True
                return None
            if not _is_safe_redis_url(self._redis_url):
                logger.warning("REDIS_URL uses unsupported scheme or invalid characters; using in-memory cache fallback.")
                self._initialized = True
                return None
            parsed = urlparse(self._redis_url)
            env = os.getenv("HT_ENV", "production").strip().lower() or "production"
            if (
                env not in ("local", "test")
                and parsed.scheme.lower() == "redis"
                and not _is_loopback_host(parsed.hostname)
            ):
                logger.warning("Refusing non-TLS redis:// URL outside local/test (HT_ENV=%s); require rediss://.", env)
                self._initialized = True
                return None
            try:
                import redis  # type: ignore[import-not-found]

                client = redis.Redis.from_url(
                    self._redis_url,
                    decode_responses=True,
                    socket_connect_timeout=1.5,
                    socket_timeout=1.5,
                    retry_on_timeout=False,
                    health_check_interval=30,
                )
                client.ping()
                self._redis = client
                self._initialized = True
                logger.info("Connected to Redis cache backend.")
            except Exception as exc:
                logger.warning("Redis unavailable (%s); using bounded in-memory cache fallback.", type(exc).__name__)
                self._redis = None
                self._initialized = False
                self._redis_failed_until = time.monotonic() + 30.0
            return self._redis

    def _trip_redis_circuit(self, exc: Exception) -> None:
        logger.debug("Redis op failed (%s); falling back to memory for 30s.", type(exc).__name__)
        self._redis_failed_until = time.monotonic() + 30.0

    @property
    def backend_name(self) -> str:
        return "redis" if self._get_redis() is not None else "memory"

    def _mem_prune_and_evict(self, now: float) -> None:
        expired = [k for k, (exp, _) in self._mem.items() if exp <= now]
        for k in expired:
            self._mem.pop(k, None)
        while len(self._mem) >= self._max_entries:
            self._mem.popitem(last=False)

    def get_json(self, key: str) -> Any | None:
        fk = self._full_key(key)
        client = self._get_redis()
        if client is not None:
            try:
                raw = client.get(fk)
                if raw is not None:
                    return json.loads(raw)
                return None
            except Exception as exc:
                self._trip_redis_circuit(exc)

        now = time.monotonic()
        with self._lock:
            entry = self._mem.get(fk)
            if entry is None:
                return None
            exp, raw = entry
            if exp <= now:
                self._mem.pop(fk, None)
                return None
            self._mem.move_to_end(fk)
            try:
                return json.loads(raw)
            except (TypeError, ValueError):
                self._mem.pop(fk, None)
                return None

    def set_json(self, key: str, value: Any, ttl_seconds: int = 300) -> bool:
        ttl = max(1, min(int(ttl_seconds), 7 * 86400))
        try:
            raw = json.dumps(value, separators=(",", ":"), default=str, allow_nan=False)
        except (TypeError, ValueError):
            return False
        if len(raw.encode("utf-8")) > _MAX_VALUE_BYTES:
            return False
        fk = self._full_key(key)
        client = self._get_redis()
        if client is not None:
            try:
                client.setex(fk, ttl, raw)
                return True
            except Exception as exc:
                self._trip_redis_circuit(exc)

        now = time.monotonic()
        with self._lock:
            self._mem_prune_and_evict(now)
            self._mem[fk] = (now + ttl, raw)
            self._mem.move_to_end(fk)
        return True

    def delete(self, key: str) -> None:
        fk = self._full_key(key)
        client = self._get_redis()
        if client is not None:
            try:
                client.delete(fk)
            except Exception as exc:
                self._trip_redis_circuit(exc)
        with self._lock:
            self._mem.pop(fk, None)

    def delete_prefix(self, prefix: str) -> int:
        clean_prefix = re.sub(r"[\x00-\x20\x7f]+", "_", str(prefix))
        full_prefix = f"{self._prefix}{clean_prefix}"
        match_pattern = f"{_escape_redis_glob(full_prefix)}*"
        removed = 0
        client = self._get_redis()
        if client is not None:
            try:
                batch: list[str] = []
                for k in client.scan_iter(match=match_pattern, count=200):
                    batch.append(k)
                    if len(batch) >= 200:
                        removed += int(client.delete(*batch) or 0)
                        batch.clear()
                if batch:
                    removed += int(client.delete(*batch) or 0)
            except Exception as exc:
                self._trip_redis_circuit(exc)
        with self._lock:
            stale = [k for k in self._mem if k.startswith(full_prefix)]
            for k in stale:
                self._mem.pop(k, None)
                removed += 1
        return removed

    def incr_window(self, key: str, window_seconds: int) -> int | None:
        """Atomically increment a rate-limit counter in Redis, returning None if Redis is inactive."""
        client = self._get_redis()
        if client is None:
            return None
        fk = self._full_key(f"rl:{key}")
        ttl = max(1, min(int(window_seconds), 7 * 86400))
        try:
            if hasattr(client, "eval"):
                count = client.eval(_INCR_WINDOW_LUA, 1, fk, ttl)
                return int(count)
            pipe = client.pipeline()
            pipe.incr(fk)
            pipe.ttl(fk)
            count, current_ttl = pipe.execute()
            if current_ttl is None or int(current_ttl) < 0:
                client.expire(fk, ttl)
            return int(count)
        except Exception as exc:
            self._trip_redis_circuit(exc)
            return None

    def clear_memory(self) -> None:
        with self._lock:
            self._mem.clear()
            self._mem_counters.clear()


app_cache = HybridCache()
