"""Recommendation generation and Agentic RAG concierge endpoints."""

from __future__ import annotations

import logging
import math
from datetime import datetime
from typing import Any

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Path, status

from backend.db import get_conn
from backend.schemas import (
    ConciergeRequest,
    ConciergeResponse,
    RecommendationGenerateRequest,
    RecommendationGenerateResponse,
    RecommendationRankedItem,
)

logger = logging.getLogger("home_theatre_api.recommendations")
router = APIRouter(prefix="/profiles", tags=["recommendations"])

# Exact pgvector scan only while catalog K < 10,000.
_CATALOG_SCAN_LIMIT = 10000
_EMBEDDING_DIMS = 768
_PROFILE_ID_PATTERN = r"^[a-zA-Z0-9_-]+$"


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
        FROM public.user_events
        WHERE profile_id = %s
        ORDER BY created_at ASC
        """,
        (profile_id,),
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
    lang: str | None = None,
    platform: str | None = None,
    max_runtime: int | None = None,
) -> list[dict[str, Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    if lang and lang.strip() and lang.strip().upper() != "ALL":
        clauses.append("lang_code = %s")
        params.append(lang.strip().lower())
    if platform and platform.strip() and platform.strip().upper() != "ALL":
        clauses.append("%s = ANY(platforms)")
        params.append(platform.strip())
    if max_runtime is not None:
        clauses.append(
            "(metadata->>'runtime' IS NULL "
            "OR NOT ((metadata->>'runtime') ~ '^[0-9]+$') "
            "OR (metadata->>'runtime')::int <= %s)"
        )
        params.append(int(max_runtime))
    where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    params.append(_CATALOG_SCAN_LIMIT)
    cur.execute(
        f"""
        SELECT tmdb_id, title, year, original_language, lang_code, genres, moods,
               platforms, director, vote_average, vote_count, poster_path, metadata
        FROM public.catalog_movies
        {where}
        ORDER BY vote_average DESC NULLS LAST, vote_count DESC
        LIMIT %s
        """,
        params,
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


def _normalize_items(raw_items: Any) -> list[RecommendationRankedItem]:
    items: list[RecommendationRankedItem] = []
    if not isinstance(raw_items, list):
        return items
    for raw in raw_items:
        if not isinstance(raw, dict):
            continue
        tmdb_id = int(raw.get("tmdb_id") or 0)
        if tmdb_id <= 0:
            continue
        score = float(raw.get("score") or 0.0)
        if not math.isfinite(score):
            score = 0.0
        match_pct = max(0, min(100, int(raw.get("match_pct") or 0)))
        anchor_raw = raw.get("anchor_tmdb_id")
        anchor_id = int(anchor_raw) if isinstance(anchor_raw, (int, float)) and int(anchor_raw) > 0 else None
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


@router.post(
    "/{profile_id}/recommendations/generate",
    response_model=RecommendationGenerateResponse,
)
def generate_recommendations(
    body: RecommendationGenerateRequest,
    profile_id: str = Path(..., min_length=1, max_length=64, pattern=_PROFILE_ID_PATTERN),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> RecommendationGenerateResponse:
    """Compute personalized recommendations via PersonalRecSysPipeline and persist them."""
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        events = _load_events(cur, profile_id)
        catalog = _load_catalog(cur, lang=body.lang, platform=body.platform, max_runtime=body.max_runtime)
        embeddings = (
            _load_embeddings(cur, [int(item["tmdb_id"]) for item in catalog])
            if body.use_embeddings and catalog
            else None
        )
        filters = _build_filters(body.lang, body.platform, body.max_runtime)

        pipeline = _get_pipeline()
        result = pipeline.recommend(
            profile_id=profile_id,
            events=events,
            catalog=catalog,
            embeddings=embeddings,
            filters=filters or None,
            top_k=body.top_k,
            query=None,
            use_llm=False,
        )

        items = _normalize_items(result.get("items"))
        model_version = str(result.get("model_version") or "recsys-v1")[:40]

        if body.replace_existing:
            cur.execute("DELETE FROM public.profile_recommendations WHERE profile_id = %s", (profile_id,))

        persisted_count = 0
        for item in items:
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
                    item.tmdb_id,
                    "movie",
                    item.title,
                    item.score,
                    item.match_pct,
                    item.why,
                    item.anchor_tmdb_id,
                    model_version,
                ),
            )
            persisted_count += 1

        conn.commit()

    return RecommendationGenerateResponse(
        profile_id=str(result.get("profile_id") or profile_id),
        model_version=str(result.get("model_version") or model_version),
        cold_start_stage=str(result.get("cold_start_stage") or "cold"),
        active_models=[str(m) for m in (result.get("active_models") or [])],
        latency_ms=float(result.get("latency_ms") or 0.0),
        persisted_count=persisted_count,
        items=items,
    )


@router.post(
    "/{profile_id}/concierge",
    response_model=ConciergeResponse,
)
def concierge_recommendations(
    body: ConciergeRequest,
    profile_id: str = Path(..., min_length=1, max_length=64, pattern=_PROFILE_ID_PATTERN),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> ConciergeResponse:
    """Natural-language Agentic RAG concierge endpoint grounded strictly in catalog items."""
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        events = _load_events(cur, profile_id)
        catalog = _load_catalog(cur, lang=body.lang, platform=body.platform, max_runtime=body.max_runtime)
        embeddings = _load_embeddings(cur, [int(item["tmdb_id"]) for item in catalog]) if catalog else None
        filters = _build_filters(body.lang, body.platform, body.max_runtime)

    pipeline = _get_pipeline()
    result = pipeline.recommend(
        profile_id=profile_id,
        events=events,
        catalog=catalog,
        embeddings=embeddings,
        filters=filters or None,
        top_k=body.top_k,
        query=body.query,
        use_llm=body.use_llm,
    )
    items = _normalize_items(result.get("items"))

    return ConciergeResponse(
        profile_id=str(result.get("profile_id") or profile_id),
        model_version=str(result.get("model_version") or "recsys-v1"),
        cold_start_stage=str(result.get("cold_start_stage") or "cold"),
        active_models=[str(m) for m in (result.get("active_models") or [])],
        latency_ms=float(result.get("latency_ms") or 0.0),
        parsed_constraints=(
            result.get("parsed_constraints") if isinstance(result.get("parsed_constraints"), dict) else None
        ),
        critique_trace=(
            result.get("critique_trace") if isinstance(result.get("critique_trace"), dict) else None
        ),
        items=items,
    )
