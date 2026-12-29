"""Event batch sync (idempotent) and dwell-gated impression logging endpoints."""

from __future__ import annotations

from typing import Any

import psycopg
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from psycopg.types.json import Jsonb

from backend.auth_deps import Principal, require_central_profile, require_scope
from backend.db import get_conn
from backend.recsys_runtime import (
    invalidate_profile_recommendations,
    safe_schedule_profile_retrain as schedule_profile_retrain,
)
from backend.schemas import (
    EventBatchRequest,
    EventBatchResponse,
    EventIn,
    EventType,
    ImpressionBatchRequest,
    ImpressionBatchResponse,
)

router = APIRouter(tags=["events"])


def _mirror_event_to_state(
    cur: psycopg.Cursor[dict[str, Any]],
    ev: EventIn,
    owner_profile_id: str,
) -> None:
    """Keep structured tables synchronized with newly ingested events."""
    meta = ev.meta or {}
    title = str(meta.get("title") or "")[:200]
    if ev.event_type == "rate" and ev.tmdb_id > 0 and ev.value is not None:
        raw_val = float(ev.value)
        if raw_val <= 0:
            cur.execute(
                "DELETE FROM public.profile_ratings WHERE profile_id = %s AND tmdb_id = %s",
                (owner_profile_id, ev.tmdb_id),
            )
            return
        stars = max(1, min(5, round(raw_val)))
        cur.execute(
            """
            INSERT INTO public.profile_ratings (profile_id, tmdb_id, media_type, title, stars, review, source)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (profile_id, tmdb_id) DO UPDATE
            SET stars = EXCLUDED.stars,
                title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE public.profile_ratings.title END,
                updated_at = now()
            """,
            (
                owner_profile_id,
                ev.tmdb_id,
                ev.media_type,
                title,
                stars,
                str(meta.get("review") or "")[:2000],
                str(meta.get("source") or "sync")[:40],
            ),
        )
    elif ev.event_type in ("like", "dislike", "ignore", "dismiss", "watchlist_add", "watch") and ev.tmdb_id > 0:
        list_map = {
            "like": "like",
            "dislike": "dislike",
            "ignore": "ignored",
            "dismiss": "ignored",
            "watchlist_add": "watchlist",
            "watch": "watched",
        }
        cur.execute(
            """
            INSERT INTO public.profile_movie_lists (profile_id, tmdb_id, media_type, list_type, title, reason)
            VALUES (%s, %s, %s, %s, %s, %s)
            ON CONFLICT (profile_id, tmdb_id, list_type) DO UPDATE
            SET title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE public.profile_movie_lists.title END,
                updated_at = now()
            """,
            (
                owner_profile_id,
                ev.tmdb_id,
                ev.media_type,
                list_map[ev.event_type],
                title,
                str(meta.get("reason") or "")[:500],
            ),
        )
    elif ev.event_type in ("unlike", "undislike", "unignore", "watchlist_remove", "unwatch") and ev.tmdb_id > 0:
        rm_map = {
            "unlike": "like",
            "undislike": "dislike",
            "unignore": "ignored",
            "watchlist_remove": "watchlist",
            "unwatch": "watched",
        }
        cur.execute(
            "DELETE FROM public.profile_movie_lists WHERE profile_id = %s AND tmdb_id = %s AND list_type = %s",
            (owner_profile_id, ev.tmdb_id, rm_map[ev.event_type]),
        )
    elif ev.event_type == "ott_launch" and ev.tmdb_id > 0:
        platform = str(meta.get("platform") or "OTT").strip()[:64] or "OTT"
        cur.execute(
            """
            INSERT INTO public.profile_in_progress (profile_id, tmdb_id, platform, launched_at)
            VALUES (%s, %s, %s, COALESCE(%s, now()))
            ON CONFLICT (profile_id, tmdb_id) DO UPDATE
            SET platform = EXCLUDED.platform,
                launched_at = EXCLUDED.launched_at,
                updated_at = now()
            """,
            (owner_profile_id, ev.tmdb_id, platform, ev.created_at),
        )


@router.post("/events/batch", response_model=EventBatchResponse)
def ingest_events_batch(
    body: EventBatchRequest,
    background_tasks: BackgroundTasks,
    principal: Principal = Depends(require_scope("events:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Idempotently ingest client events strictly scoped to the authenticated principal."""
    owner_id = principal.profile_id
    require_central_profile(owner_id, principal)
    for ev in body.events:
        if ev.profile_id is not None and ev.profile_id != owner_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Cannot submit events for another profile.",
            )

    inserted = 0
    duplicates = 0
    has_rating_change = False
    acked_ids: list[str] = []

    with conn.cursor() as cur:
        for ev in body.events:
            cur.execute(
                """
                INSERT INTO public.user_events (
                  profile_id, event_type, tmdb_id, media_type, value, meta, device_class, client_event_id, created_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, COALESCE(%s, now()))
                ON CONFLICT (profile_id, client_event_id) DO NOTHING
                RETURNING id
                """,
                (
                    owner_id,
                    ev.event_type,
                    ev.tmdb_id,
                    ev.media_type,
                    ev.value,
                    Jsonb(ev.meta),
                    ev.device_class,
                    ev.client_event_id,
                    ev.created_at,
                ),
            )
            if cur.fetchone() is None:
                duplicates += 1
            else:
                inserted += 1
                if ev.event_type == "rate":
                    has_rating_change = True
                _mirror_event_to_state(cur, ev, owner_id)
            acked_ids.append(ev.client_event_id)
        if inserted > 0:
            invalidate_profile_recommendations(cur, owner_id)
        conn.commit()
    if inserted > 0:
        schedule_profile_retrain(
            background_tasks,
            owner_id,
            new_events=inserted,
            has_rating_change=has_rating_change,
        )
    return {
        "status": "synced",
        "received": len(body.events),
        "inserted": inserted,
        "duplicates": duplicates,
        "accepted": len(acked_ids),
        "acked_ids": acked_ids,
    }


@router.get("/events")
def list_events(
    event_type: EventType | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0, le=100_000),
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    clauses: list[str] = ["profile_id = %s"]
    params: list[Any] = [principal.profile_id]
    if event_type:
        clauses.append("event_type = %s")
        params.append(event_type)
    where = "WHERE " + " AND ".join(clauses)
    params.extend([limit, offset])
    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT id, profile_id, event_type, tmdb_id, media_type, value, meta, device_class, client_event_id, created_at
            FROM public.user_events
            {where}
            ORDER BY created_at DESC
            LIMIT %s OFFSET %s
            """,
            params,
        )
        return list(cur.fetchall())


@router.post("/impressions/batch", response_model=ImpressionBatchResponse)
def ingest_impressions_batch(
    body: ImpressionBatchRequest,
    principal: Principal = Depends(require_scope("events:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Idempotently ingest dwell-gated impressions strictly scoped to the authenticated principal."""
    owner_id = principal.profile_id
    require_central_profile(owner_id, principal)
    for imp in body.impressions:
        if imp.profile_id is not None and imp.profile_id != owner_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Cannot submit impressions for another profile.",
            )

    acked_ids: list[str] = []
    inserted = 0

    with conn.cursor() as cur:
        for imp in body.impressions:
            if imp.client_impression_id:
                cur.execute(
                    """
                    INSERT INTO public.impressions (
                      profile_id, surface, position, tmdb_id, score, propensity, model_version,
                      is_explore, clicked, dwell_ms, client_impression_id
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (profile_id, client_impression_id)
                    WHERE client_impression_id IS NOT NULL
                    DO UPDATE SET
                      clicked = (public.impressions.clicked OR EXCLUDED.clicked),
                      dwell_ms = GREATEST(public.impressions.dwell_ms, EXCLUDED.dwell_ms),
                      propensity = COALESCE(public.impressions.propensity, EXCLUDED.propensity)
                    """,
                    (
                        owner_id,
                        imp.surface,
                        imp.position,
                        imp.tmdb_id,
                        imp.score,
                        imp.propensity,
                        imp.model_version,
                        imp.is_explore,
                        imp.clicked,
                        imp.dwell_ms,
                        imp.client_impression_id,
                    ),
                )
                acked_ids.append(imp.client_impression_id)
            else:
                cur.execute(
                    """
                    INSERT INTO public.impressions (
                      profile_id, surface, position, tmdb_id, score, propensity, model_version,
                      is_explore, clicked, dwell_ms
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        owner_id,
                        imp.surface,
                        imp.position,
                        imp.tmdb_id,
                        imp.score,
                        imp.propensity,
                        imp.model_version,
                        imp.is_explore,
                        imp.clicked,
                        imp.dwell_ms,
                    ),
                )
            inserted += 1
        conn.commit()
    return {
        "status": "ok",
        "inserted": inserted,
        "accepted": inserted,
        "acked_ids": acked_ids,
    }
