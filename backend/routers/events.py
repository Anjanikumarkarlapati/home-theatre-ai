"""Event batch sync (idempotent) and impression logging endpoints."""

from __future__ import annotations

from typing import Any

import psycopg
from fastapi import APIRouter, Depends, Query
from psycopg.types.json import Jsonb

from backend.db import get_conn
from backend.schemas import (
    EventBatchRequest,
    EventBatchResponse,
    EventIn,
    ImpressionBatchRequest,
    ImpressionBatchResponse,
)

router = APIRouter(tags=["events"])


def _mirror_event_to_state(cur: psycopg.Cursor[dict[str, Any]], ev: EventIn) -> None:
    """Keep structured tables synchronized with newly ingested events."""
    meta = ev.meta or {}
    title = str(meta.get("title") or "")[:200]
    if ev.event_type == "rate" and ev.tmdb_id > 0 and ev.value is not None:
        stars = max(1, min(5, round(float(ev.value))))
        cur.execute(
            """
            INSERT INTO public.profile_ratings (profile_id, tmdb_id, media_type, title, stars, review, source)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (profile_id, tmdb_id) DO UPDATE
            SET stars = EXCLUDED.stars,
                title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE public.profile_ratings.title END,
                updated_at = now()
            """,
            (ev.profile_id, ev.tmdb_id, ev.media_type, title, stars, str(meta.get("review") or ""), str(meta.get("source") or "sync")),
        )
    elif ev.event_type in ("like", "dislike", "ignore", "watchlist_add", "watch") and ev.tmdb_id > 0:
        list_map = {
            "like": "like",
            "dislike": "dislike",
            "ignore": "dislike",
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
            (ev.profile_id, ev.tmdb_id, ev.media_type, list_map[ev.event_type], title, str(meta.get("reason") or "")),
        )
    elif ev.event_type in ("unlike", "undislike", "unignore", "watchlist_remove", "unwatch") and ev.tmdb_id > 0:
        rm_map = {
            "unlike": "like",
            "undislike": "dislike",
            "unignore": "dislike",
            "watchlist_remove": "watchlist",
            "unwatch": "watched",
        }
        cur.execute(
            "DELETE FROM public.profile_movie_lists WHERE profile_id = %s AND tmdb_id = %s AND list_type = %s",
            (ev.profile_id, ev.tmdb_id, rm_map[ev.event_type]),
        )


@router.post("/events/batch", response_model=EventBatchResponse)
def ingest_events_batch(
    body: EventBatchRequest,
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Idempotently ingest client events (conflict on client_event_id ignored)."""
    inserted = 0
    duplicates = 0
    with conn.cursor() as cur:
        for ev in body.events:
            cur.execute(
                """
                INSERT INTO public.user_events (
                  profile_id, event_type, tmdb_id, media_type, value, meta, device_class, client_event_id, created_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, COALESCE(%s, now()))
                ON CONFLICT (client_event_id) DO NOTHING
                RETURNING id
                """,
                (
                    ev.profile_id,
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
                _mirror_event_to_state(cur, ev)
        conn.commit()
    return {
        "status": "synced",
        "received": len(body.events),
        "inserted": inserted,
        "duplicates": duplicates,
    }


@router.get("/events")
def list_events(
    profile_id: str | None = Query(default=None),
    event_type: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    if profile_id:
        clauses.append("profile_id = %s")
        params.append(profile_id)
    if event_type:
        clauses.append("event_type = %s")
        params.append(event_type)
    where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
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
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    with conn.cursor() as cur:
        for imp in body.impressions:
            cur.execute(
                """
                INSERT INTO public.impressions (profile_id, surface, position, tmdb_id, score, model_version, is_explore, clicked)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    imp.profile_id,
                    imp.surface,
                    imp.position,
                    imp.tmdb_id,
                    imp.score,
                    imp.model_version,
                    imp.is_explore,
                    imp.clicked,
                ),
            )
        conn.commit()
    return {"status": "ok", "inserted": len(body.impressions)}
