"""JSON-only hybrid cache: optional Redis with bounded thread-safe in-memory TTL fallback."""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from collections import OrderedDict
from typing import Any

logger = logging.getLogger("home_theatre_api.cache")

_KEY_PREFIX = "ht:v1:"
_DEFAULT_MAX_ENTRIES = 2048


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
        return f"{self._prefix}{key}"

    def _get_redis(self) -> Any | None:
        if self._redis_failed_until > time.monotonic():
            return None
        if self._initialized:
            return self._redis
        with self._lock:
            if self._initialized:
                return self._redis
            self._initialized = True
            if not self._redis_url:
                return None
            try:
                import redis  # type: ignore[import-not-found]

                client = redis.Redis.from_url(
                    self._redis_url,
                    decode_responses=True,
                    socket_connect_timeout=1.5,
                    socket_timeout=1.5,
                )
                client.ping()
                self._redis = client
                logger.info("Connected to Redis cache backend.")
            except Exception as exc:
                logger.warning("Redis unavailable (%s); using bounded in-memory cache fallback.", type(exc).__name__)
                self._redis = None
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
        ttl = max(1, int(ttl_seconds))
        try:
            raw = json.dumps(value, separators=(",", ":"), default=str)
        except (TypeError, ValueError):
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
        full_prefix = self._full_key(prefix)
        removed = 0
        client = self._get_redis()
        if client is not None:
            try:
                keys = list(client.scan_iter(match=f"{full_prefix}*", count=200))
                if keys:
                    removed += int(client.delete(*keys) or 0)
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
        ttl = max(1, int(window_seconds))
        try:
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
