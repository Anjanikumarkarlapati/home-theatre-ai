"""In-memory catalog/embedding cache, precomputed recommendation cache, debounced
offline trainer, and model champion/rollback registry helpers.

Separates expensive offline profile training from low-latency (<300ms) online serving:
  1. ``CatalogMemoryCache`` loads catalog + halfvec(768) embeddings once per worker
     and refreshes automatically after the daily 00:00 IST sync rollover.
  2. ``PrecomputedRecsCache`` serves fresh precomputed top-K lists per profile/surface
     and invalidates immediately when new events or ratings arrive.
  3. ``RetrainTriggerManager`` debounces background profile retrains (triggered after
     N new events or any rating change) with an in-flight lock per profile.
  4. ``train_profile_offline`` fits profile models asynchronously on a fresh pooled DB
     connection, writes versioned JSONB state to ``public.profile_model_state`` (zero
     pickle), and precomputes ``public.profile_recommendations``.
  5. ``sync_champion_from_impressions`` evaluates closed-loop CTR & NDCG@10 per model
     version and promotes or rolls back the active champion in ``public.model_registry``.
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

import psycopg
from psycopg.types.json import Jsonb

from backend.cache import app_cache
from backend.db import open_fresh_connection

logger = logging.getLogger("home_theatre_api.recsys_runtime")

IST_TZ = timezone(timedelta(hours=5, minutes=30))
DEFAULT_RETRAIN_EVENT_THRESHOLD = 5
DEFAULT_RETRAIN_DEBOUNCE_SEC = 15.0
DEFAULT_CATALOG_TTL_SEC = 6 * 60 * 60  # 6h safety TTL + 00:00 IST rollover
DEFAULT_PRECOMPUTED_TTL_SEC = 24 * 60 * 60  # 24h
DEFAULT_CHAMPION_VERSION = "recsys-v2-multi"
BASELINE_FALLBACK_VERSION = "stage0-v1"


def current_ist_day(now: datetime | None = None) -> str:
    dt = (now or datetime.now(timezone.utc)).astimezone(IST_TZ)
    return dt.strftime("%Y-%m-%d")


@dataclass
class _CatalogCacheEntry:
    catalog: list[dict[str, Any]]
    embeddings: dict[int, list[float]] | None
    ist_day: str
    loaded_at: float
    include_embeddings: bool
    precomputed_vecs: tuple[list[int], dict[int, int], Any] | None = None


class CatalogMemoryCache:
    """Per-worker thread-safe catalog & embedding cache with 00:00 IST auto-refresh."""

    def __init__(self, ttl_sec: float = DEFAULT_CATALOG_TTL_SEC) -> None:
        self._lock = threading.RLock()
        self._ttl_sec = float(ttl_sec)
        self._entries: dict[str, _CatalogCacheEntry] = {}

    def _namespace(self, conn_or_cur: Any) -> str:
        mod = type(conn_or_cur).__module__ or ""
        if mod.startswith("psycopg"):
            return "default"
        # Isolate distinct mock connections in unit tests while still exercising cache hits per conn
        return f"test:{id(getattr(conn_or_cur, 'conn', conn_or_cur))}"

    def get_or_load(
        self,
        cur: Any,
        *,
        load_catalog_fn: Callable[[Any], list[dict[str, Any]]],
        load_embeddings_fn: Callable[[Any, list[int]], dict[int, list[float]] | None],
        use_embeddings: bool = True,
        force_refresh: bool = False,
    ) -> tuple[list[dict[str, Any]], dict[int, list[float]] | None, bool]:
        """Return ``(catalog, embeddings, cache_hit)``."""
        ns = self._namespace(cur)
        today_ist = current_ist_day()
        now = time.monotonic()

        with self._lock:
            entry = self._entries.get(ns)
            if (
                not force_refresh
                and entry is not None
                and entry.ist_day == today_ist
                and (now - entry.loaded_at) < self._ttl_sec
                and (not use_embeddings or entry.include_embeddings)
            ):
                return entry.catalog, (entry.embeddings if use_embeddings else None), True

        catalog = load_catalog_fn(cur)
        embeddings = (
            load_embeddings_fn(cur, [int(item["tmdb_id"]) for item in catalog])
            if use_embeddings and catalog
            else None
        )

        # Never pin an empty catalog into the worker cache
        if catalog:
            with self._lock:
                self._entries[ns] = _CatalogCacheEntry(
                    catalog=catalog,
                    embeddings=embeddings,
                    ist_day=today_ist,
                    loaded_at=time.monotonic(),
                    include_embeddings=use_embeddings,
                )
        return catalog, embeddings, False

    def get_or_build_vectors(
        self,
        catalog: list[dict[str, Any]],
        embeddings: dict[int, list[float]] | None,
        *,
        emb_dim: int = 64,
    ) -> tuple[list[int], dict[int, int], Any] | None:
        """Return cached (ids, id_to_idx, matrix) for an already-cached catalog list."""
        if not catalog:
            return None
        with self._lock:
            for entry in self._entries.values():
                if entry.catalog is catalog and entry.precomputed_vecs is not None:
                    return entry.precomputed_vecs
        try:
            from recsys_models._features import build_catalog_embeddings, filter_recommendable_catalog

            safe_catalog = filter_recommendable_catalog(catalog)
            if not safe_catalog:
                return None
            vecs = build_catalog_embeddings(safe_catalog, embeddings, dim=emb_dim)
            with self._lock:
                for entry in self._entries.values():
                    if entry.catalog is catalog:
                        entry.precomputed_vecs = vecs
                        break
            return vecs
        except Exception as exc:
            logger.debug("Skipping precomputed vector cache build: %s", type(exc).__name__)
            return None

    def invalidate(self) -> None:
        with self._lock:
            self._entries.clear()


@dataclass
class _PrecomputedEntry:
    items: list[dict[str, Any]]
    model_version: str
    generated_at: float


class PrecomputedRecsCache:
    """In-memory fast path backed by indexed ``public.profile_recommendations`` rows."""

    def __init__(self, ttl_sec: float = DEFAULT_PRECOMPUTED_TTL_SEC, max_entries: int = 1024) -> None:
        self._lock = threading.RLock()
        self._ttl_sec = float(ttl_sec)
        self._max_entries = max(1, int(max_entries))
        self._entries: dict[tuple[str, str], _PrecomputedEntry] = {}

    def get_mem(self, profile_id: str, surface: str = "home") -> _PrecomputedEntry | None:
        key = (profile_id, surface)
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            if (time.monotonic() - entry.generated_at) >= self._ttl_sec:
                self._entries.pop(key, None)
                return None
            return entry

    def put_mem(
        self,
        profile_id: str,
        surface: str,
        items: list[dict[str, Any]],
        model_version: str,
    ) -> None:
        if not items:
            return
        now = time.monotonic()
        with self._lock:
            key = (profile_id, surface)
            if key not in self._entries and len(self._entries) >= self._max_entries:
                expired = [k for k, v in self._entries.items() if (now - v.generated_at) >= self._ttl_sec]
                for k in expired:
                    self._entries.pop(k, None)
                while len(self._entries) >= self._max_entries:
                    oldest_key = next(iter(self._entries))
                    self._entries.pop(oldest_key, None)
            self._entries[key] = _PrecomputedEntry(
                items=list(items),
                model_version=model_version,
                generated_at=now,
            )

    def invalidate_mem(self, profile_id: str) -> None:
        with self._lock:
            stale_keys = [k for k in self._entries if k[0] == profile_id]
            for k in stale_keys:
                self._entries.pop(k, None)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


@dataclass
class _TriggerState:
    pending_events: int = 0
    has_rating_change: bool = False
    last_triggered_at: float = 0.0
    in_flight: bool = False
    lock: threading.Lock = field(default_factory=threading.Lock)


class RetrainTriggerManager:
    """Tracks per-profile event counts and debounces background model retraining."""

    def __init__(
        self,
        *,
        event_threshold: int = DEFAULT_RETRAIN_EVENT_THRESHOLD,
        debounce_sec: float = DEFAULT_RETRAIN_DEBOUNCE_SEC,
        max_profiles: int = 2048,
    ) -> None:
        self._event_threshold = max(1, int(event_threshold))
        self._debounce_sec = max(0.0, float(debounce_sec))
        self._max_profiles = max(1, int(max_profiles))
        self._guard = threading.RLock()
        self._states: dict[str, _TriggerState] = {}

    def _state(self, profile_id: str) -> _TriggerState:
        with self._guard:
            st = self._states.get(profile_id)
            if st is None:
                if len(self._states) >= self._max_profiles:
                    evictable = [k for k, v in self._states.items() if not v.in_flight]
                    if evictable:
                        self._states.pop(evictable[0], None)
                st = _TriggerState()
                self._states[profile_id] = st
            return st

    def should_trigger(
        self,
        profile_id: str,
        *,
        new_events: int = 1,
        has_rating_change: bool = False,
        force: bool = False,
        now_monotonic: float | None = None,
    ) -> bool:
        """Record new events and return True iff a debounced background retrain should run."""
        now = time.monotonic() if now_monotonic is None else float(now_monotonic)
        st = self._state(profile_id)
        with st.lock:
            st.pending_events += max(0, int(new_events))
            if has_rating_change:
                st.has_rating_change = True

            if st.in_flight:
                return False

            meets_threshold = force or st.has_rating_change or st.pending_events >= self._event_threshold
            if not meets_threshold:
                return False

            debounced = (not force) and st.last_triggered_at > 0.0 and (now - st.last_triggered_at) < self._debounce_sec
            if debounced:
                return False

            st.in_flight = True
            st.last_triggered_at = now
            st.pending_events = 0
            st.has_rating_change = False
            return True

    def mark_finished(self, profile_id: str) -> None:
        st = self._state(profile_id)
        with st.lock:
            st.in_flight = False

    def reset(self) -> None:
        with self._guard:
            self._states.clear()


# Worker-level singletons
catalog_cache = CatalogMemoryCache()
precomputed_cache = PrecomputedRecsCache()
retrain_triggers = RetrainTriggerManager()


def reset_runtime_caches() -> None:
    """Clear worker caches & trigger trackers (used after catalog sync or in unit tests)."""
    catalog_cache.invalidate()
    precomputed_cache.clear()
    retrain_triggers.reset()


def invalidate_profile_recommendations(
    cur: psycopg.Cursor[dict[str, Any]] | None,
    profile_id: str,
) -> None:
    """Immediately invalidate in-memory, Redis, and DB precomputed recs for a profile."""
    precomputed_cache.invalidate_mem(profile_id)
    app_cache.delete_prefix(f"precomp:{profile_id}:")
    if cur is None:
        return
    try:
        cur.execute("SAVEPOINT sp_invalidate_recs")
        cur.execute(
            """
            UPDATE public.profile_recommendations
            SET is_stale = TRUE
            WHERE profile_id = %s AND is_stale = FALSE
            """,
            (profile_id,),
        )
        cur.execute("RELEASE SAVEPOINT sp_invalidate_recs")
    except psycopg.Error as exc:
        logger.debug("Skipping DB rec invalidation (%s): %s", exc.sqlstate, type(exc).__name__)
        try:
            cur.execute("ROLLBACK TO SAVEPOINT sp_invalidate_recs")
            cur.execute("RELEASE SAVEPOINT sp_invalidate_recs")
        except psycopg.Error:
            pass


def load_precomputed_recommendations(
    cur: psycopg.Cursor[dict[str, Any]],
    profile_id: str,
    *,
    surface: str = "home",
    top_k: int = 20,
    max_age_hours: int = 24,
) -> tuple[list[dict[str, Any]], str] | None:
    """Fetch fresh precomputed top-K recommendations via memory -> Redis -> indexed DB read."""
    mem = precomputed_cache.get_mem(profile_id, surface)
    if mem is not None and len(mem.items) > 0:
        return mem.items[:top_k], mem.model_version

    cache_key = f"precomp:{profile_id}:{surface}"
    cached_payload = app_cache.get_json(cache_key)
    if (
        isinstance(cached_payload, dict)
        and isinstance(cached_payload.get("items"), list)
        and cached_payload["items"]
    ):
        c_items = cached_payload["items"]
        c_ver = str(cached_payload.get("model_version") or DEFAULT_CHAMPION_VERSION)
        precomputed_cache.put_mem(profile_id, surface, c_items, c_ver)
        return c_items[:top_k], c_ver

    try:
        cur.execute("SAVEPOINT sp_load_precomputed_recs")
        cur.execute(
            """
            SELECT tmdb_id, title, score, match_pct, reason, anchor_tmdb_id,
                   model_version, model_scores, generated_at
            FROM public.profile_recommendations
            WHERE profile_id = %s
              AND surface = %s
              AND is_stale = FALSE
              AND generated_at >= now() - (%s * INTERVAL '1 hour')
            ORDER BY rank ASC, score DESC
            LIMIT %s
            """,
            (profile_id, surface, int(max_age_hours), int(top_k)),
        )
        rows = cur.fetchall()
        cur.execute("RELEASE SAVEPOINT sp_load_precomputed_recs")
    except psycopg.Error as exc:
        logger.debug("Skipping precomputed recs lookup (%s): %s", exc.sqlstate, type(exc).__name__)
        try:
            cur.execute("ROLLBACK TO SAVEPOINT sp_load_precomputed_recs")
            cur.execute("RELEASE SAVEPOINT sp_load_precomputed_recs")
        except psycopg.Error:
            pass
        return None

    if not rows:
        return None

    items: list[dict[str, Any]] = []
    model_version = DEFAULT_CHAMPION_VERSION
    for row in rows:
        tid = int(row.get("tmdb_id") or 0)
        if tid <= 0:
            continue
        model_version = str(row.get("model_version") or model_version)
        items.append(
            {
                "tmdb_id": tid,
                "title": str(row.get("title") or ""),
                "score": float(row.get("score") or 0.0),
                "match_pct": int(row.get("match_pct") or 0),
                "why": str(row.get("reason") or ""),
                "anchor_tmdb_id": (
                    int(row["anchor_tmdb_id"]) if row.get("anchor_tmdb_id") is not None else None
                ),
                "model_scores": row.get("model_scores") if isinstance(row.get("model_scores"), dict) else {},
            }
        )
    if not items:
        return None

    precomputed_cache.put_mem(profile_id, surface, items, model_version)
    app_cache.set_json(
        cache_key,
        {"items": items, "model_version": model_version},
        ttl_seconds=120,
    )
    return items, model_version


def get_active_champion_version(cur: psycopg.Cursor[dict[str, Any]]) -> str:
    """Return the active champion model_version from public.model_registry (with safe fallback)."""
    try:
        cur.execute("SAVEPOINT sp_model_registry")
        cur.execute(
            """
            SELECT model_version
            FROM public.model_registry
            WHERE status = 'champion'
            LIMIT 1
            """
        )
        row = cur.fetchone()
        cur.execute("RELEASE SAVEPOINT sp_model_registry")
    except psycopg.Error:
        try:
            cur.execute("ROLLBACK TO SAVEPOINT sp_model_registry")
            cur.execute("RELEASE SAVEPOINT sp_model_registry")
        except psycopg.Error:
            pass
        return DEFAULT_CHAMPION_VERSION

    if row and row.get("model_version"):
        return str(row["model_version"])
    return DEFAULT_CHAMPION_VERSION


def save_profile_model_state(
    cur: psycopg.Cursor[dict[str, Any]],
    profile_id: str,
    state_payload: dict[str, Any],
) -> None:
    """Persist JSONB model state (zero pickle) to public.profile_model_state."""
    model_version = str(state_payload.get("model_version") or DEFAULT_CHAMPION_VERSION)[:40]
    ridge_w = state_payload.get("ridge_w") if isinstance(state_payload.get("ridge_w"), list) else []
    linucb_a = state_payload.get("linucb_a") if isinstance(state_payload.get("linucb_a"), list) else []
    linucb_b = state_payload.get("linucb_b") if isinstance(state_payload.get("linucb_b"), list) else []
    event_count = int(state_payload.get("event_count") or 0)
    state_meta = state_payload.get("state_meta") if isinstance(state_payload.get("state_meta"), dict) else {}

    try:
        cur.execute("SAVEPOINT sp_save_model_state")
        cur.execute(
            """
            INSERT INTO public.profile_model_state (
              profile_id, model_version, ridge_w, linucb_a, linucb_b,
              event_count, state_meta, trained_at, updated_at
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, now(), now())
            ON CONFLICT (profile_id) DO UPDATE
            SET model_version = EXCLUDED.model_version,
                ridge_w = EXCLUDED.ridge_w,
                linucb_a = EXCLUDED.linucb_a,
                linucb_b = EXCLUDED.linucb_b,
                event_count = EXCLUDED.event_count,
                state_meta = EXCLUDED.state_meta,
                trained_at = now(),
                updated_at = now()
            """,
            (
                profile_id,
                model_version,
                Jsonb(ridge_w),
                Jsonb(linucb_a),
                Jsonb(linucb_b),
                event_count,
                Jsonb(state_meta),
            ),
        )
        cur.execute("RELEASE SAVEPOINT sp_save_model_state")
    except psycopg.Error:
        # Backward-compatible fallback if older schema lacks event_count/state_meta/trained_at
        try:
            cur.execute("ROLLBACK TO SAVEPOINT sp_save_model_state")
            cur.execute("RELEASE SAVEPOINT sp_save_model_state")
            cur.execute(
                """
                INSERT INTO public.profile_model_state (
                  profile_id, model_version, ridge_w, linucb_a, linucb_b, updated_at
                )
                VALUES (%s, %s, %s, %s, %s, now())
                ON CONFLICT (profile_id) DO UPDATE
                SET model_version = EXCLUDED.model_version,
                    ridge_w = EXCLUDED.ridge_w,
                    linucb_a = EXCLUDED.linucb_a,
                    linucb_b = EXCLUDED.linucb_b,
                    updated_at = now()
                """,
                (profile_id, model_version, Jsonb(ridge_w), Jsonb(linucb_a), Jsonb(linucb_b)),
            )
        except psycopg.Error as exc:
            logger.warning("Failed saving profile_model_state (%s): %s", exc.sqlstate, type(exc).__name__)


def persist_precomputed_surface(
    cur: psycopg.Cursor[dict[str, Any]],
    profile_id: str,
    items: list[dict[str, Any]],
    model_version: str,
    *,
    surface: str = "home",
    replace_existing: bool = True,
) -> None:
    """Upsert top-K precomputed recommendations for a profile/surface and warm memory cache."""
    if replace_existing:
        cur.execute(
            "DELETE FROM public.profile_recommendations WHERE profile_id = %s AND surface = %s",
            (profile_id, surface),
        )
    for rank_idx, item in enumerate(items):
        tmdb_id = int(item.get("tmdb_id") or 0)
        if tmdb_id <= 0:
            continue
        try:
            cur.execute("SAVEPOINT sp_upsert_rec")
            cur.execute(
                """
                INSERT INTO public.profile_recommendations (
                  profile_id, tmdb_id, surface, media_type, title, score, match_pct,
                  reason, anchor_tmdb_id, model_version, model_scores, rank, is_stale
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, FALSE)
                ON CONFLICT (profile_id, surface, tmdb_id) DO UPDATE
                SET media_type = EXCLUDED.media_type,
                    title = EXCLUDED.title,
                    score = EXCLUDED.score,
                    match_pct = EXCLUDED.match_pct,
                    reason = EXCLUDED.reason,
                    anchor_tmdb_id = EXCLUDED.anchor_tmdb_id,
                    model_version = EXCLUDED.model_version,
                    model_scores = EXCLUDED.model_scores,
                    rank = EXCLUDED.rank,
                    is_stale = FALSE,
                    generated_at = now()
                """,
                (
                    profile_id,
                    tmdb_id,
                    surface,
                    "movie",
                    str(item.get("title") or "")[:200],
                    float(item.get("score") or 0.0),
                    int(item.get("match_pct") or 0),
                    str(item.get("why") or item.get("reason") or "")[:500],
                    item.get("anchor_tmdb_id"),
                    model_version,
                    Jsonb(item.get("model_scores") if isinstance(item.get("model_scores"), dict) else {}),
                    rank_idx,
                ),
            )
            cur.execute("RELEASE SAVEPOINT sp_upsert_rec")
        except psycopg.Error:
            cur.execute("ROLLBACK TO SAVEPOINT sp_upsert_rec")
            cur.execute("RELEASE SAVEPOINT sp_upsert_rec")
            cur.execute(
                """
                INSERT INTO public.profile_recommendations (
                  profile_id, tmdb_id, media_type, title, score, match_pct,
                  reason, anchor_tmdb_id, model_version
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (profile_id, tmdb_id) DO UPDATE
                SET media_type = EXCLUDED.media_type,
                    title = EXCLUDED.title,
                    score = EXCLUDED.score,
                    match_pct = EXCLUDED.match_pct,
                    reason = EXCLUDED.reason,
                    anchor_tmdb_id = EXCLUDED.anchor_tmdb_id,
                    model_version = EXCLUDED.model_version,
                    generated_at = now()
                """,
                (
                    profile_id,
                    tmdb_id,
                    "movie",
                    str(item.get("title") or "")[:200],
                    float(item.get("score") or 0.0),
                    int(item.get("match_pct") or 0),
                    str(item.get("why") or item.get("reason") or "")[:500],
                    item.get("anchor_tmdb_id"),
                    model_version,
                ),
            )

    precomputed_cache.put_mem(profile_id, surface, items, model_version)


def train_profile_offline(
    profile_id: str,
    *,
    load_events_fn: Callable[[Any, str], list[dict[str, Any]]],
    load_catalog_fn: Callable[[Any], list[dict[str, Any]]],
    load_embeddings_fn: Callable[[Any, list[int]], dict[int, list[float]] | None],
    get_pipeline_fn: Callable[[], Any],
    top_k: int = 30,
) -> dict[str, Any] | None:
    """Offline/background trainer: fits models, writes profile_model_state & precomputed recs."""
    try:
        with open_fresh_connection() as bg_conn:
            with bg_conn.cursor() as cur:
                events = load_events_fn(cur, profile_id)
                catalog, embeddings, _ = catalog_cache.get_or_load(
                    cur,
                    load_catalog_fn=load_catalog_fn,
                    load_embeddings_fn=load_embeddings_fn,
                    use_embeddings=True,
                )
                if not catalog:
                    return None
                champion_version = get_active_champion_version(cur)

            pipeline = get_pipeline_fn()
            fit_summary = pipeline.fit_profile(events, catalog, embeddings=embeddings)
            state_payload = pipeline.serialize_model_state(event_count=len(events))
            state_payload["model_version"] = champion_version

            # Precompute home top-K using freshly trained weights (without re-training again)
            precomputed = pipeline.recommend(
                profile_id=profile_id,
                events=events,
                catalog=catalog,
                embeddings=embeddings,
                filters=None,
                top_k=top_k,
                query=None,
                use_llm=False,
                train_models=False,
                model_version_override=champion_version,
            )
            items = precomputed.get("items") or []

            with bg_conn.cursor() as cur:
                save_profile_model_state(cur, profile_id, state_payload)
                if items:
                    persist_precomputed_surface(
                        cur,
                        profile_id,
                        items,
                        champion_version,
                        surface="home",
                        replace_existing=True,
                    )
            bg_conn.commit()
            return {
                "profile_id": profile_id,
                "model_version": champion_version,
                "fit_summary": fit_summary,
                "precomputed_count": len(items),
            }
    except Exception as exc:
        logger.warning("Offline profile training failed for %s: %s", profile_id, type(exc).__name__)
        return None
    finally:
        retrain_triggers.mark_finished(profile_id)


def evaluate_impressions_and_sync_champion(
    cur: psycopg.Cursor[dict[str, Any]],
    *,
    profile_id: str | None = None,
    apply_registry_update: bool = False,
    min_impressions: int = 20,
) -> dict[str, Any]:
    """Compute closed-loop CTR & NDCG@10 from public.impressions and optionally sync champion."""
    from recsys_models.offline_eval import (
        BASELINE_MODEL_VERSION,
        compute_impression_metrics,
        evaluate_and_select_champion,
    )

    if profile_id:
        cur.execute(
            """
            SELECT profile_id, surface, position, tmdb_id, score, model_version,
                   is_explore, clicked, dwell_ms, shown_at
            FROM public.impressions
            WHERE profile_id = %s
            ORDER BY shown_at DESC
            LIMIT 5000
            """,
            (profile_id,),
        )
    else:
        cur.execute(
            """
            SELECT profile_id, surface, position, tmdb_id, score, model_version,
                   is_explore, clicked, dwell_ms, shown_at
            FROM public.impressions
            ORDER BY shown_at DESC
            LIMIT 20000
            """
        )
    rows = list(cur.fetchall())
    metrics = compute_impression_metrics(rows, k=10)
    current_champ = get_active_champion_version(cur)
    decision = evaluate_and_select_champion(
        metrics,
        current_champion=current_champ,
        baseline_version=BASELINE_MODEL_VERSION,
        min_impressions=min_impressions,
    )

    if apply_registry_update:
        try:
            cur.execute("SAVEPOINT sp_sync_registry")
            for version, m in metrics.items():
                cur.execute(
                    """
                    INSERT INTO public.model_registry (
                      model_version, status, ctr, ndcg_at_10, impressions_count, updated_at
                    )
                    VALUES (%s, 'challenger', %s, %s, %s, now())
                    ON CONFLICT (model_version) DO UPDATE
                    SET ctr = EXCLUDED.ctr,
                        ndcg_at_10 = EXCLUDED.ndcg_at_10,
                        impressions_count = EXCLUDED.impressions_count,
                        updated_at = now()
                    """,
                    (version, m["ctr"], m["ndcg_at_10"], m["impressions"]),
                )
            if decision["action"] in ("promote", "rollback"):
                new_status_old = "rolled_back" if decision["action"] == "rollback" else "archived"
                cur.execute(
                    """
                    UPDATE public.model_registry
                    SET status = %s,
                        rolled_back_at = CASE WHEN %s = 'rolled_back' THEN now() ELSE rolled_back_at END,
                        updated_at = now()
                    WHERE status = 'champion'
                    """,
                    (new_status_old, new_status_old),
                )
                cur.execute(
                    """
                    INSERT INTO public.model_registry (
                      model_version, status, promoted_at, notes, updated_at
                    )
                    VALUES (%s, 'champion', now(), %s, now())
                    ON CONFLICT (model_version) DO UPDATE
                    SET status = 'champion',
                        promoted_at = now(),
                        notes = EXCLUDED.notes,
                        updated_at = now()
                    """,
                    (decision["selected_champion"], decision["reason"][:300]),
                )
            cur.execute("RELEASE SAVEPOINT sp_sync_registry")
        except psycopg.Error as exc:
            logger.warning("Skipping model_registry sync (%s): %s", exc.sqlstate, type(exc).__name__)
            try:
                cur.execute("ROLLBACK TO SAVEPOINT sp_sync_registry")
                cur.execute("RELEASE SAVEPOINT sp_sync_registry")
            except psycopg.Error:
                pass

    return {
        "champion_version": decision["selected_champion"],
        "decision": decision,
        "metrics_by_version": metrics,
        "total_impressions": len(rows),
    }


def safe_schedule_profile_retrain(
    background_tasks: Any,
    profile_id: str,
    *,
    new_events: int = 1,
    has_rating_change: bool = False,
    force: bool = False,
) -> bool:
    """Delegate to recommendations router when ML deps are installed; no-op on zero-ML services."""
    try:
        from backend.routers.recommendations import schedule_profile_retrain
    except ModuleNotFoundError:
        return False
    return schedule_profile_retrain(
        background_tasks,
        profile_id,
        new_events=new_events,
        has_rating_change=has_rating_change,
        force=force,
    )
