"""Recommendation generation, precomputed serving, offline training, and RAG concierge endpoints."""

from __future__ import annotations

import logging
import math
import time
from datetime import datetime
from typing import Any

import psycopg
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Path, Query, Request, status

from backend.auth_deps import (
    Principal,
    concierge_rate_limiter,
    extract_client_ip,
    recs_rate_limiter,
    require_same_profile,
    require_scope,
    retrain_rate_limiter,
)
from backend.db import get_conn, open_fresh_connection
from backend.recsys_runtime import (
    BASELINE_FALLBACK_VERSION,
    catalog_cache,
    evaluate_impressions_and_sync_champion,
    get_active_champion_version,
    load_precomputed_recommendations,
    persist_precomputed_surface,
    retrain_triggers,
    train_profile_offline,
)
from backend.schemas import (
    PROFILE_ID_PATTERN,
    SURFACE_PATTERN,
    ConciergeRequest,
    ConciergeResponse,
    MuseDiscoveryItem,
    OfflineEvalMetricsResponse,
    RecommendationGenerateRequest,
    RecommendationGenerateResponse,
    RecommendationRankedItem,
    RetrainTriggerResponse,
)

logger = logging.getLogger("home_theatre_api.recommendations")
router = APIRouter(prefix="/profiles", tags=["recommendations"])

# Exact pgvector scan only while catalog K < 10,000.
_CATALOG_SCAN_LIMIT = 10000
_EVENTS_LOAD_LIMIT = 10000
_EMBEDDING_DIMS = 768
_MIN_RELEASE_YEAR = 2000


def _get_pipeline() -> Any:
    """Instantiate the recommendation pipeline lazily for clean imports and test overrides."""
    try:
        from recsys_models.ensemble import PersonalRecSysPipeline
    except ImportError as exc:
        logger.error("PersonalRecSysPipeline import failed: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Recommendation engine is unavailable.",
        ) from exc
    return PersonalRecSysPipeline()


def _ensure_profile(cur: psycopg.Cursor[dict[str, Any]], profile_id: str) -> None:
    cur.execute("SELECT id FROM public.profiles WHERE id = %s", (profile_id,))
    if not cur.fetchone():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Profile not found.",
        )


def _load_events(cur: psycopg.Cursor[dict[str, Any]], profile_id: str) -> list[dict[str, Any]]:
    cur.execute(
        """
        SELECT id, profile_id, event_type, tmdb_id, media_type, value, meta,
               device_class, client_event_id, created_at
        FROM (
            SELECT id, profile_id, event_type, tmdb_id, media_type, value, meta,
                   device_class, client_event_id, created_at
            FROM public.user_events
            WHERE profile_id = %s
            ORDER BY created_at DESC
            LIMIT %s
        ) recent
        ORDER BY created_at ASC
        """,
        (profile_id, _EVENTS_LOAD_LIMIT),
    )
    events: list[dict[str, Any]] = []
    for row in cur.fetchall():
        created = row.get("created_at")
        events.append(
            {
                "id": str(row["id"]) if row.get("id") is not None else None,
                "profile_id": row.get("profile_id"),
                "event_type": row.get("event_type"),
                "tmdb_id": int(row.get("tmdb_id") or 0),
                "media_type": row.get("media_type") or "movie",
                "value": float(row["value"]) if row.get("value") is not None else None,
                "meta": row.get("meta") if isinstance(row.get("meta"), dict) else {},
                "device_class": row.get("device_class") or "web",
                "client_event_id": row.get("client_event_id") or "",
                "created_at": created.isoformat() if isinstance(created, datetime) else str(created or ""),
            }
        )
    return events


def _load_model_state(cur: psycopg.Cursor[dict[str, Any]], profile_id: str) -> dict[str, Any] | None:
    """Load safe JSONB-serialized profile_model_state (zero pickle) with savepoint fallback."""
    try:
        cur.execute("SAVEPOINT sp_profile_model_state")
        cur.execute(
            """
            SELECT model_version, ridge_w, linucb_a, linucb_b, updated_at
            FROM public.profile_model_state
            WHERE profile_id = %s
            """,
            (profile_id,),
        )
        row = cur.fetchone()
        cur.execute("RELEASE SAVEPOINT sp_profile_model_state")
    except psycopg.Error as exc:
        logger.warning("Skipping profile_model_state load (%s): %s", exc.sqlstate, type(exc).__name__)
        try:
            cur.execute("ROLLBACK TO SAVEPOINT sp_profile_model_state")
            cur.execute("RELEASE SAVEPOINT sp_profile_model_state")
        except psycopg.Error:
            pass
        return None

    if not row:
        return None
    return {
        "model_version": str(row.get("model_version") or BASELINE_FALLBACK_VERSION),
        "ridge_w": row.get("ridge_w") if isinstance(row.get("ridge_w"), list) else [],
        "linucb_a": row.get("linucb_a") if isinstance(row.get("linucb_a"), list) else [],
        "linucb_b": row.get("linucb_b") if isinstance(row.get("linucb_b"), list) else [],
    }


def _row_to_catalog_item(row: dict[str, Any]) -> dict[str, Any]:
    meta = row.get("metadata") if isinstance(row.get("metadata"), dict) else {}
    tmdb_id = int(row.get("tmdb_id") or 0)
    year = row.get("year")
    release_date = str(meta.get("release_date") or (f"{year}-01-01" if year else ""))
    vote_avg = row.get("vote_average")
    runtime_raw = meta.get("runtime")
    runtime = int(runtime_raw) if isinstance(runtime_raw, (int, float)) and runtime_raw > 0 else None
    item: dict[str, Any] = {
        "id": tmdb_id,
        "tmdb_id": tmdb_id,
        "title": str(row.get("title") or "Untitled"),
        "year": int(year) if year is not None else None,
        "release_date": release_date,
        "original_language": str(row.get("original_language") or ""),
        "lang_code": str(row.get("lang_code") or row.get("original_language") or "").lower(),
        "genres": list(row.get("genres") or []),
        "moods": list(row.get("moods") or []),
        "platforms": list(row.get("platforms") or []),
        "director": str(row.get("director") or meta.get("director") or ""),
        "cast": list(meta.get("cast") or []) if isinstance(meta.get("cast"), list) else [],
        "keywords": list(meta.get("keywords") or []) if isinstance(meta.get("keywords"), list) else [],
        "runtime": runtime,
        "overview": str(meta.get("overview") or ""),
        "vote_average": float(vote_avg) if vote_avg is not None else 0.0,
        "vote_count": int(row.get("vote_count") or 0),
        "poster_path": str(row.get("poster_path") or ""),
        "is_dub": bool(meta.get("is_dub", False)),
        "is_family_safe": bool(meta.get("is_family_safe", True)),
        "is_released": bool(meta.get("is_released", True)),
    }
    if isinstance(meta.get("mood_scores"), dict):
        item["mood_scores"] = meta["mood_scores"]
    if meta.get("edge_score") is not None:
        item["edge_score"] = meta["edge_score"]
    return item


def _load_catalog(
    cur: psycopg.Cursor[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Load full released catalog (year >= 2000, LIMIT 10000) without lang/platform SQL filtering.

    Keeping cross-language candidates intact allows PersonalRecSysPipeline to filter main picks
    by `filters` while preserving cross-language `muse_discoveries` for MuseAgent.
    """
    cur.execute(
        """
        SELECT tmdb_id, title, year, original_language, lang_code, genres, moods,
               platforms, director, vote_average, vote_count, poster_path, metadata
        FROM public.catalog_movies
        WHERE (year IS NULL OR year >= %s)
        ORDER BY vote_average DESC NULLS LAST, vote_count DESC
        LIMIT %s
        """,
        (_MIN_RELEASE_YEAR, _CATALOG_SCAN_LIMIT),
    )
    return [_row_to_catalog_item(r) for r in cur.fetchall() if int(r.get("tmdb_id") or 0) > 0]


def _parse_pgvector(raw: Any) -> list[float] | None:
    if isinstance(raw, list):
        vec = [float(x) for x in raw]
    elif isinstance(raw, str):
        stripped = raw.strip().strip("[](){}")
        if not stripped:
            return None
        try:
            vec = [float(part) for part in stripped.split(",")]
        except ValueError:
            return None
    else:
        return None
    if len(vec) != _EMBEDDING_DIMS or not all(math.isfinite(x) for x in vec):
        return None
    return vec


def _load_embeddings(
    cur: psycopg.Cursor[dict[str, Any]],
    tmdb_ids: list[int],
) -> dict[int, list[float]] | None:
    """Exact halfvec(768) scan with savepoint fallback if pgvector or rows are unavailable."""
    if not tmdb_ids:
        return None
    try:
        cur.execute("SAVEPOINT sp_catalog_embeddings")
        cur.execute(
            """
            SELECT tmdb_id, dims, embedding::text AS embedding_text
            FROM public.catalog_embeddings
            WHERE tmdb_id = ANY(%s)
            """,
            (tmdb_ids,),
        )
        rows = cur.fetchall()
        cur.execute("RELEASE SAVEPOINT sp_catalog_embeddings")
    except psycopg.Error as exc:
        logger.warning("Skipping catalog_embeddings scan (%s): %s", exc.sqlstate, type(exc).__name__)
        try:
            cur.execute("ROLLBACK TO SAVEPOINT sp_catalog_embeddings")
            cur.execute("RELEASE SAVEPOINT sp_catalog_embeddings")
        except psycopg.Error:
            pass
        return None

    if not rows:
        return None
    emb_map: dict[int, list[float]] = {}
    for row in rows:
        if int(row.get("dims") or 0) != _EMBEDDING_DIMS:
            continue
        vec = _parse_pgvector(row.get("embedding_text"))
        if vec is not None:
            emb_map[int(row["tmdb_id"])] = vec
    return emb_map or None


def _build_filters(lang: str | None, platform: str | None, max_runtime: int | None) -> dict[str, Any]:
    filters: dict[str, Any] = {}
    if lang and lang.strip() and lang.strip().upper() != "ALL":
        filters["lang"] = lang.strip().lower()
    if platform and platform.strip() and platform.strip().upper() != "ALL":
        filters["platform"] = platform.strip()
    if max_runtime is not None:
        filters["max_runtime"] = int(max_runtime)
    return filters


def _safe_finite(value: Any) -> float:
    try:
        fv = float(value or 0.0)
    except (TypeError, ValueError):
        return 0.0
    return fv if math.isfinite(fv) else 0.0


def _normalize_items(raw_items: Any) -> list[RecommendationRankedItem]:
    items: list[RecommendationRankedItem] = []
    if not isinstance(raw_items, list):
        return items
    for raw in raw_items:
        if not isinstance(raw, dict):
            continue
        try:
            tmdb_id = int(raw.get("tmdb_id") or 0)
        except (TypeError, ValueError):
            continue
        if tmdb_id <= 0:
            continue
        score = _safe_finite(raw.get("score"))
        try:
            match_pct = max(0, min(100, int(raw.get("match_pct") or 0)))
        except (TypeError, ValueError):
            match_pct = 0
        anchor_raw = raw.get("anchor_tmdb_id")
        anchor_id = None
        if isinstance(anchor_raw, (int, float)) and not isinstance(anchor_raw, bool) and math.isfinite(float(anchor_raw)):
            if int(anchor_raw) > 0:
                anchor_id = int(anchor_raw)
        raw_scores = raw.get("model_scores")
        model_scores: dict[str, float] = {}
        if isinstance(raw_scores, dict):
            for k, v in raw_scores.items():
                try:
                    fv = float(v)
                except (TypeError, ValueError):
                    continue
                if math.isfinite(fv):
                    model_scores[str(k)[:48]] = round(fv, 6)
        items.append(
            RecommendationRankedItem(
                tmdb_id=tmdb_id,
                title=str(raw.get("title") or "")[:200],
                score=score,
                match_pct=match_pct,
                why=str(raw.get("why") or "")[:500],
                anchor_tmdb_id=anchor_id,
                model_scores=model_scores,
            )
        )
    return items


def _normalize_muse_items(raw_muse: Any) -> list[MuseDiscoveryItem]:
    out: list[MuseDiscoveryItem] = []
    if not isinstance(raw_muse, list):
        return out
    for raw in raw_muse:
        if not isinstance(raw, dict):
            continue
        try:
            tmdb_id = int(raw.get("tmdb_id") or raw.get("id") or 0)
        except (TypeError, ValueError):
            continue
        if tmdb_id <= 0:
            continue
        score = _safe_finite(raw.get("score"))
        novelty = _safe_finite(raw.get("novelty_score"))
        bridge = _safe_finite(raw.get("bridge_score"))
        anchor_raw = raw.get("anchor_id") or raw.get("anchor_tmdb_id")
        anchor_id = None
        if isinstance(anchor_raw, (int, float)) and not isinstance(anchor_raw, bool) and math.isfinite(float(anchor_raw)):
            if int(anchor_raw) > 0:
                anchor_id = int(anchor_raw)
        out.append(
            MuseDiscoveryItem(
                tmdb_id=tmdb_id,
                title=str(raw.get("title") or "")[:200],
                lang_code=str(raw.get("lang_code") or "")[:12].lower(),
                score=score,
                novelty_score=novelty,
                bridge_score=bridge,
                anchor_id=anchor_id,
                anchor_title=str(raw["anchor_title"])[:200] if raw.get("anchor_title") else None,
                muse_reason=str(raw.get("muse_reason") or raw.get("reason") or "")[:500],
            )
        )
    return out


def _persist_recommendations_bg(
    profile_id: str,
    items: list[RecommendationRankedItem],
    model_version: str,
    replace_existing: bool,
    surface: str = "home",
) -> None:
    """Persist precomputed recommendations asynchronously using an independent pooled connection."""
    try:
        payload_items = [item.model_dump() for item in items]
        with open_fresh_connection() as bg_conn:
            with bg_conn.cursor() as cur:
                persist_precomputed_surface(
                    cur,
                    profile_id,
                    payload_items,
                    model_version,
                    surface=surface,
                    replace_existing=replace_existing,
                )
            bg_conn.commit()
    except Exception as exc:
        logger.warning("Background recommendation persistence failed: %s", type(exc).__name__)


def schedule_profile_retrain(
    background_tasks: BackgroundTasks,
    profile_id: str,
    *,
    new_events: int = 1,
    has_rating_change: bool = False,
    force: bool = False,
) -> bool:
    """Schedule debounced offline training for a profile on FastAPI BackgroundTasks."""
    if not retrain_triggers.should_trigger(
        profile_id,
        new_events=new_events,
        has_rating_change=has_rating_change,
        force=force,
    ):
        return False
    background_tasks.add_task(
        train_profile_offline,
        profile_id,
        load_events_fn=_load_events,
        load_catalog_fn=_load_catalog,
        load_embeddings_fn=_load_embeddings,
        get_pipeline_fn=_get_pipeline,
    )
    return True


def _run_online_scoring(
    *,
    profile_id: str,
    events: list[dict[str, Any]],
    model_state: dict[str, Any] | None,
    catalog: list[dict[str, Any]],
    embeddings: dict[int, list[float]] | None,
    filters: dict[str, Any],
    top_k: int,
    query: str | None,
    use_llm: bool,
    latency_budget_ms: float,
    champion_version: str,
) -> dict[str, Any]:
    """Run online serving with train_models=False, 300ms budget, and Stage 0 fallback."""
    t0 = time.perf_counter()
    pipeline = _get_pipeline()
    if model_state is not None and hasattr(pipeline, "load_model_state"):
        try:
            pipeline.load_model_state(model_state)
        except Exception as exc:
            logger.warning("Failed to hydrate profile_model_state: %s", type(exc).__name__)

    try:
        result = pipeline.recommend(
            profile_id=profile_id,
            events=events,
            catalog=catalog,
            embeddings=embeddings,
            filters=filters or None,
            top_k=top_k,
            query=query,
            use_llm=use_llm,
            train_models=False,
            latency_budget_ms=latency_budget_ms,
            model_version_override=champion_version,
        )
        return result
    except Exception as exc:
        logger.warning(
            "Online recommendation scoring failed (%s); falling back to %s.",
            type(exc).__name__,
            BASELINE_FALLBACK_VERSION,
        )
        # Fast Stage 0 emergency fallback so Smart TV clients never hang
        try:
            fallback_result = pipeline.recommend(
                profile_id=profile_id,
                events=events,
                catalog=catalog,
                embeddings=None,
                filters=filters or None,
                top_k=top_k,
                query=query,
                use_llm=False,
                train_models=False,
                latency_budget_ms=latency_budget_ms,
                model_version_override=BASELINE_FALLBACK_VERSION,
            )
            fallback_result["fallback_used"] = True
            return fallback_result
        except Exception:
            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            return {
                "profile_id": profile_id,
                "model_version": BASELINE_FALLBACK_VERSION,
                "cold_start_stage": "cold",
                "active_models": ["stage0_fallback"],
                "latency_ms": elapsed_ms,
                "fallback_used": True,
                "candidate_count": 0,
                "items": [],
                "muse_discoveries": [],
            }


@router.get(
    "/{profile_id}/recommendations/precomputed",
    response_model=RecommendationGenerateResponse,
)
def get_precomputed_recommendations(
    background_tasks: BackgroundTasks,
    profile_id: str = Path(..., min_length=1, max_length=64, pattern=PROFILE_ID_PATTERN),
    surface: str = Query(default="home", min_length=1, max_length=60, pattern=SURFACE_PATTERN),
    top_k: int = Query(default=20, ge=1, le=100, alias="topK"),
    principal: Principal = Depends(require_scope("recs:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> RecommendationGenerateResponse:
    """Fast precomputed read path for Smart TV & Web home rails (falls back to online scoring on miss)."""
    require_same_profile(profile_id, principal)
    t0 = time.perf_counter()
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        cached = load_precomputed_recommendations(cur, profile_id, surface=surface, top_k=top_k)
        if cached is not None:
            cached_items, cached_version = cached
            items = _normalize_items(cached_items)
            return RecommendationGenerateResponse(
                profile_id=profile_id,
                model_version=cached_version,
                cold_start_stage="warm",
                active_models=["precomputed_cache"],
                latency_ms=round((time.perf_counter() - t0) * 1000.0, 2),
                persisted_count=len(items),
                served_from_cache=True,
                fallback_used=False,
                candidate_count=len(items),
                items=items,
                muse_discoveries=[],
            )

        events = _load_events(cur, profile_id)
        model_state = _load_model_state(cur, profile_id)
        champion_version = get_active_champion_version(cur)
        catalog, embeddings, _ = catalog_cache.get_or_load(
            cur,
            load_catalog_fn=_load_catalog,
            load_embeddings_fn=_load_embeddings,
            use_embeddings=True,
        )

    result = _run_online_scoring(
        profile_id=profile_id,
        events=events,
        model_state=model_state,
        catalog=catalog,
        embeddings=embeddings,
        filters={},
        top_k=top_k,
        query=None,
        use_llm=False,
        latency_budget_ms=300.0,
        champion_version=champion_version,
    )
    items = _normalize_items(result.get("items"))
    muse_discoveries = _normalize_muse_items(result.get("muse_discoveries"))
    model_version = str(result.get("model_version") or champion_version)[:40]

    if items:
        background_tasks.add_task(
            _persist_recommendations_bg,
            profile_id,
            items,
            model_version,
            True,
            surface,
        )
    if model_state is None and len(events) >= 3:
        schedule_profile_retrain(background_tasks, profile_id, new_events=len(events))

    raw_latency = result.get("latency_ms")
    latency_ms = _safe_finite(raw_latency) if raw_latency is not None else round((time.perf_counter() - t0) * 1000.0, 2)
    return RecommendationGenerateResponse(
        profile_id=str(result.get("profile_id") or profile_id),
        model_version=str(result.get("model_version") or model_version),
        cold_start_stage=str(result.get("cold_start_stage") or "cold"),
        active_models=[str(m) for m in (result.get("active_models") or [])],
        latency_ms=latency_ms,
        persisted_count=len(items),
        served_from_cache=False,
        fallback_used=bool(result.get("fallback_used", False)),
        candidate_count=int(result.get("candidate_count") or len(items)),
        items=items,
        muse_discoveries=muse_discoveries,
    )


@router.post(
    "/{profile_id}/recommendations/generate",
    response_model=RecommendationGenerateResponse,
)
def generate_recommendations(
    body: RecommendationGenerateRequest,
    background_tasks: BackgroundTasks,
    request: Request,
    profile_id: str = Path(..., min_length=1, max_length=64, pattern=PROFILE_ID_PATTERN),
    principal: Principal = Depends(require_scope("recs:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> RecommendationGenerateResponse:
    """Serve personalized recommendations using precomputed cache or fast online scoring (train_models=False)."""
    require_same_profile(profile_id, principal)
    recs_rate_limiter.hit_db(conn, extract_client_ip(request), profile_id)
    t0 = time.perf_counter()
    filters = _build_filters(body.lang, body.platform, body.max_runtime)

    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        if not filters and not body.force_refresh:
            cached = load_precomputed_recommendations(
                cur,
                profile_id,
                surface=body.surface,
                top_k=body.top_k,
            )
            if cached is not None:
                cached_items, cached_version = cached
                items = _normalize_items(cached_items)
                return RecommendationGenerateResponse(
                    profile_id=profile_id,
                    model_version=cached_version,
                    cold_start_stage="warm",
                    active_models=["precomputed_cache"],
                    latency_ms=round((time.perf_counter() - t0) * 1000.0, 2),
                    persisted_count=len(items),
                    served_from_cache=True,
                    fallback_used=False,
                    candidate_count=len(items),
                    items=items,
                    muse_discoveries=[],
                )

        events = _load_events(cur, profile_id)
        model_state = _load_model_state(cur, profile_id)
        champion_version = get_active_champion_version(cur)
        catalog, embeddings, _ = catalog_cache.get_or_load(
            cur,
            load_catalog_fn=_load_catalog,
            load_embeddings_fn=_load_embeddings,
            use_embeddings=body.use_embeddings,
        )

    result = _run_online_scoring(
        profile_id=profile_id,
        events=events,
        model_state=model_state,
        catalog=catalog,
        embeddings=embeddings,
        filters=filters,
        top_k=body.top_k,
        query=None,
        use_llm=False,
        latency_budget_ms=body.latency_budget_ms,
        champion_version=champion_version,
    )

    items = _normalize_items(result.get("items"))
    muse_discoveries = _normalize_muse_items(result.get("muse_discoveries"))
    model_version = str(result.get("model_version") or champion_version)[:40]

    # Persist unfiltered home/surface results without poisoning the home cache with filtered slices
    should_persist = not filters
    if should_persist:
        background_tasks.add_task(
            _persist_recommendations_bg,
            profile_id,
            items,
            model_version,
            body.replace_existing,
            body.surface,
        )

    # Bootstrap offline training asynchronously if profile has history but no cached model weights yet
    if model_state is None and len(events) >= 3:
        schedule_profile_retrain(background_tasks, profile_id, new_events=len(events))

    raw_latency = result.get("latency_ms")
    latency_ms = _safe_finite(raw_latency) if raw_latency is not None else round((time.perf_counter() - t0) * 1000.0, 2)
    return RecommendationGenerateResponse(
        profile_id=str(result.get("profile_id") or profile_id),
        model_version=str(result.get("model_version") or model_version),
        cold_start_stage=str(result.get("cold_start_stage") or "cold"),
        active_models=[str(m) for m in (result.get("active_models") or [])],
        latency_ms=latency_ms,
        persisted_count=len(items) if should_persist else 0,
        served_from_cache=False,
        fallback_used=bool(result.get("fallback_used", False)),
        candidate_count=int(result.get("candidate_count") or len(items)),
        items=items,
        muse_discoveries=muse_discoveries,
    )


@router.post(
    "/{profile_id}/recommendations/retrain",
    response_model=RetrainTriggerResponse,
)
def trigger_profile_retrain(
    background_tasks: BackgroundTasks,
    request: Request,
    profile_id: str = Path(..., min_length=1, max_length=64, pattern=PROFILE_ID_PATTERN),
    force: bool = Query(default=True),
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> RetrainTriggerResponse:
    """Explicitly schedule offline profile model training & precomputation in the background."""
    require_same_profile(profile_id, principal)
    retrain_rate_limiter.hit_db(conn, extract_client_ip(request), profile_id)
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
    scheduled = schedule_profile_retrain(
        background_tasks,
        profile_id,
        new_events=0,
        has_rating_change=False,
        force=force,
    )
    return RetrainTriggerResponse(
        profile_id=profile_id,
        scheduled=scheduled,
        reason="scheduled" if scheduled else "already_in_flight_or_debounced",
    )


@router.get(
    "/{profile_id}/recommendations/metrics",
    response_model=OfflineEvalMetricsResponse,
)
def get_recommendation_metrics(
    profile_id: str = Path(..., min_length=1, max_length=64, pattern=PROFILE_ID_PATTERN),
    min_impressions: int = Query(default=20, ge=1, le=10000, alias="minImpressions"),
    principal: Principal = Depends(require_scope("recs:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> OfflineEvalMetricsResponse:
    """Read-only closed-loop impression evaluation (CTR, dwell rate, NDCG@10) and champion status."""
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        report = evaluate_impressions_and_sync_champion(
            cur,
            profile_id=profile_id,
            apply_registry_update=False,
            min_impressions=min_impressions,
        )
    return OfflineEvalMetricsResponse(
        profile_id=profile_id,
        champion_version=str(report["champion_version"]),
        decision=dict(report["decision"]),
        metrics_by_version=dict(report["metrics_by_version"]),
        total_impressions=int(report["total_impressions"]),
    )


@router.post(
    "/{profile_id}/recommendations/evaluate",
    response_model=OfflineEvalMetricsResponse,
)
def evaluate_and_sync_champion_route(
    profile_id: str = Path(..., min_length=1, max_length=64, pattern=PROFILE_ID_PATTERN),
    min_impressions: int = Query(default=20, ge=1, le=10000, alias="minImpressions"),
    principal: Principal = Depends(require_scope("profile:security")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> OfflineEvalMetricsResponse:
    """Evaluate closed-loop impressions and promote or roll back the global model champion."""
    require_same_profile(profile_id, principal)
    if principal.auth_level == "open" or (
        principal.profile_id != "primary" and not principal.has_scope("recsys:admin")
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the password-authenticated primary profile or recsys:admin scope can update the active model champion.",
        )
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        report = evaluate_impressions_and_sync_champion(
            cur,
            profile_id=None,
            apply_registry_update=True,
            min_impressions=min_impressions,
        )
        conn.commit()
    return OfflineEvalMetricsResponse(
        profile_id=None,
        champion_version=str(report["champion_version"]),
        decision=dict(report["decision"]),
        metrics_by_version=dict(report["metrics_by_version"]),
        total_impressions=int(report["total_impressions"]),
    )


@router.post(
    "/{profile_id}/concierge",
    response_model=ConciergeResponse,
)
def concierge_recommendations(
    body: ConciergeRequest,
    request: Request,
    profile_id: str = Path(..., min_length=1, max_length=64, pattern=PROFILE_ID_PATTERN),
    principal: Principal = Depends(require_scope("recs:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> ConciergeResponse:
    """Natural-language Agentic RAG concierge endpoint grounded strictly in catalog items."""
    require_same_profile(profile_id, principal)
    if body.use_llm and (principal.auth_level == "open" or not principal.has_scope("concierge:llm")):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing required scope: concierge:llm.",
        )
    concierge_rate_limiter.hit_db(conn, extract_client_ip(request), profile_id)

    filters = _build_filters(body.lang, body.platform, body.max_runtime)
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        events = _load_events(cur, profile_id)
        model_state = _load_model_state(cur, profile_id)
        champion_version = get_active_champion_version(cur)
        catalog, embeddings, _ = catalog_cache.get_or_load(
            cur,
            load_catalog_fn=_load_catalog,
            load_embeddings_fn=_load_embeddings,
            use_embeddings=True,
        )

    result = _run_online_scoring(
        profile_id=profile_id,
        events=events,
        model_state=model_state,
        catalog=catalog,
        embeddings=embeddings,
        filters=filters,
        top_k=body.top_k,
        query=body.query,
        use_llm=body.use_llm,
        latency_budget_ms=300.0,
        champion_version=champion_version,
    )
    items = _normalize_items(result.get("items"))
    muse_discoveries = _normalize_muse_items(result.get("muse_discoveries"))

    return ConciergeResponse(
        profile_id=str(result.get("profile_id") or profile_id),
        model_version=str(result.get("model_version") or champion_version),
        cold_start_stage=str(result.get("cold_start_stage") or "cold"),
        active_models=[str(m) for m in (result.get("active_models") or [])],
        latency_ms=_safe_finite(result.get("latency_ms")),
        parsed_constraints=(
            result.get("parsed_constraints") if isinstance(result.get("parsed_constraints"), dict) else None
        ),
        critique_trace=(
            result.get("critique_trace") if isinstance(result.get("critique_trace"), dict) else None
        ),
        items=items,
        muse_discoveries=muse_discoveries,
    )
