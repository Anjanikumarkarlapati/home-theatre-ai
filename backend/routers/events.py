"""Event batch sync (idempotent) and dwell-gated impression logging endpoints."""

from __future__ import annotations

from typing import Any

import psycopg
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, Response, status
from psycopg.types.json import Jsonb

from backend.auth_deps import (
    Principal,
    events_rate_limiter,
    extract_client_ip,
    profile_read_rate_limiter,
    require_central_profile,
    require_scope,
)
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


def _mirror_events_batch(
    cur: psycopg.Cursor[dict[str, Any]],
    events: list[EventIn],
    owner_profile_id: str,
) -> None:
    """Batch-mirror newly inserted events into structured profile tables without N+1 queries."""
    list_add_map = {
        "like": "like",
        "dislike": "dislike",
        "ignore": "ignored",
        "dismiss": "ignored",
        "watchlist_add": "watchlist",
        "watch": "watched",
    }
    list_rm_map = {
        "unlike": "like",
        "undislike": "dislike",
        "unignore": "ignored",
        "watchlist_remove": "watchlist",
        "unwatch": "watched",
    }

    # Resolve final per-key transitions in chronological event order so mixed add/remove batches stay exact.
    rating_state: dict[int, tuple[str, Any]] = {}
    list_state: dict[tuple[int, str], tuple[str, Any]] = {}
    in_progress_state: dict[int, tuple[str, Any]] = {}

    for ev in events:
        if ev.tmdb_id <= 0:
            continue
        meta = ev.meta or {}
        title = str(meta.get("title") or "")[:200]
        if ev.event_type == "rate" and ev.value is not None:
            raw_val = float(ev.value)
            if raw_val <= 0:
                rating_state[ev.tmdb_id] = ("delete", None)
            else:
                stars = max(1, min(5, round(raw_val)))
                rating_state[ev.tmdb_id] = (
                    "upsert",
                    (
                        ev.tmdb_id,
                        ev.media_type,
                        title,
                        stars,
                        str(meta.get("review") or "")[:2000],
                        str(meta.get("source") or "sync")[:40],
                    ),
                )
        elif ev.event_type in list_add_map:
            lt = list_add_map[ev.event_type]
            list_state[(ev.tmdb_id, lt)] = (
                "upsert",
                (ev.tmdb_id, ev.media_type, lt, title, str(meta.get("reason") or "")[:500]),
            )
        elif ev.event_type in list_rm_map:
            lt = list_rm_map[ev.event_type]
            list_state[(ev.tmdb_id, lt)] = ("delete", None)
        elif ev.event_type == "ott_launch":
            platform = str(meta.get("platform") or "OTT").strip()[:64] or "OTT"
            in_progress_state[ev.tmdb_id] = (platform, ev.created_at)

    del_ratings = [tid for tid, (op, _) in rating_state.items() if op == "delete"]
    if del_ratings:
        cur.execute(
            "DELETE FROM public.profile_ratings WHERE profile_id = %s AND tmdb_id = ANY(%s::int[])",
            (owner_profile_id, del_ratings),
        )
    up_ratings = [payload for op, payload in rating_state.values() if op == "upsert"]
    if up_ratings:
        cur.execute(
            """
            INSERT INTO public.profile_ratings (profile_id, tmdb_id, media_type, title, stars, review, source)
            SELECT %s, t.tmdb_id, t.media_type, t.title, t.stars, t.review, t.source
            FROM unnest(%s::int[], %s::text[], %s::text[], %s::int[], %s::text[], %s::text[])
              AS t(tmdb_id, media_type, title, stars, review, source)
            ON CONFLICT (profile_id, tmdb_id) DO UPDATE
            SET stars = EXCLUDED.stars,
                title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE public.profile_ratings.title END,
                updated_at = now()
            """,
            (
                owner_profile_id,
                [r[0] for r in up_ratings],
                [r[1] for r in up_ratings],
                [r[2] for r in up_ratings],
                [r[3] for r in up_ratings],
                [r[4] for r in up_ratings],
                [r[5] for r in up_ratings],
            ),
        )

    del_lists = [key for key, (op, _) in list_state.items() if op == "delete"]
    if del_lists:
        cur.execute(
            """
            DELETE FROM public.profile_movie_lists AS p
            USING unnest(%s::int[], %s::text[]) AS t(tmdb_id, list_type)
            WHERE p.profile_id = %s AND p.tmdb_id = t.tmdb_id AND p.list_type = t.list_type
            """,
            ([k[0] for k in del_lists], [k[1] for k in del_lists], owner_profile_id),
        )
    up_lists = [payload for op, payload in list_state.values() if op == "upsert"]
    if up_lists:
        cur.execute(
            """
            INSERT INTO public.profile_movie_lists (profile_id, tmdb_id, media_type, list_type, title, reason)
            SELECT %s, t.tmdb_id, t.media_type, t.list_type, t.title, t.reason
            FROM unnest(%s::int[], %s::text[], %s::text[], %s::text[], %s::text[])
              AS t(tmdb_id, media_type, list_type, title, reason)
            ON CONFLICT (profile_id, tmdb_id, list_type) DO UPDATE
            SET title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE public.profile_movie_lists.title END,
                updated_at = now()
            """,
            (
                owner_profile_id,
                [x[0] for x in up_lists],
                [x[1] for x in up_lists],
                [x[2] for x in up_lists],
                [x[3] for x in up_lists],
                [x[4] for x in up_lists],
            ),
        )

    if in_progress_state:
        ip_ids = list(in_progress_state.keys())
        cur.execute(
            """
            INSERT INTO public.profile_in_progress (profile_id, tmdb_id, platform, launched_at)
            SELECT %s, t.tmdb_id, t.platform, COALESCE(t.launched_at, now())
            FROM unnest(%s::int[], %s::text[], %s::timestamptz[]) AS t(tmdb_id, platform, launched_at)
            ON CONFLICT (profile_id, tmdb_id) DO UPDATE
            SET platform = EXCLUDED.platform,
                launched_at = EXCLUDED.launched_at,
                updated_at = now()
            """,
            (
                owner_profile_id,
                ip_ids,
                [in_progress_state[i][0] for i in ip_ids],
                [in_progress_state[i][1] for i in ip_ids],
            ),
        )


@router.post("/events/batch", response_model=EventBatchResponse)
def ingest_events_batch(
    body: EventBatchRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    principal: Principal = Depends(require_scope("events:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Idempotently ingest client events strictly scoped to the authenticated principal."""
    owner_id = principal.profile_id
    require_central_profile(owner_id, principal)
    events_rate_limiter.hit(extract_client_ip(request), owner_id, request=request)
    for ev in body.events:
        if ev.profile_id is not None and ev.profile_id != owner_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Cannot submit events for another profile.",
            )

    acked_ids = [ev.client_event_id for ev in body.events]
    unique_events: list[EventIn] = []
    seen_event_ids: set[str] = set()
    in_batch_dupes = 0
    for ev in body.events:
        if ev.client_event_id in seen_event_ids:
            in_batch_dupes += 1
            continue
        seen_event_ids.add(ev.client_event_id)
        unique_events.append(ev)

    inserted = 0
    duplicates = in_batch_dupes
    has_rating_change = False

    with conn.cursor() as cur:
        if unique_events:
            cur.execute(
                """
                INSERT INTO public.user_events (
                  profile_id, event_type, tmdb_id, media_type, value, meta, device_class, client_event_id, created_at
                )
                SELECT %s, t.event_type, t.tmdb_id, t.media_type, t.value, t.meta, t.device_class, t.client_event_id, COALESCE(t.created_at, now())
                FROM unnest(
                  %s::text[], %s::int[], %s::text[], %s::double precision[],
                  %s::jsonb[], %s::text[], %s::text[], %s::timestamptz[]
                ) AS t(event_type, tmdb_id, media_type, value, meta, device_class, client_event_id, created_at)
                ON CONFLICT (profile_id, client_event_id) DO NOTHING
                RETURNING client_event_id
                """,
                (
                    owner_id,
                    [ev.event_type for ev in unique_events],
                    [ev.tmdb_id for ev in unique_events],
                    [ev.media_type for ev in unique_events],
                    [ev.value for ev in unique_events],
                    [Jsonb(ev.meta) for ev in unique_events],
                    [ev.device_class for ev in unique_events],
                    [ev.client_event_id for ev in unique_events],
                    [ev.created_at for ev in unique_events],
                ),
            )
            inserted_id_set = {
                str(r["client_event_id"])
                for r in cur.fetchall()
                if r and r.get("client_event_id") is not None
            }
            newly_inserted = [ev for ev in unique_events if ev.client_event_id in inserted_id_set]
            inserted = len(newly_inserted)
            duplicates += len(unique_events) - inserted
            if newly_inserted:
                has_rating_change = any(ev.event_type == "rate" for ev in newly_inserted)
                _mirror_events_batch(cur, newly_inserted, owner_id)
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
    request: Request,
    response: Response,
    event_type: EventType | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0, le=100_000),
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    profile_read_rate_limiter.hit(extract_client_ip(request), principal.profile_id, request=request)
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
        rows = list(cur.fetchall())
    response.headers["X-Limit"] = str(limit)
    response.headers["X-Offset"] = str(offset)
    if len(rows) >= limit:
        response.headers["X-Next-Offset"] = str(offset + len(rows))
    return rows


@router.post("/impressions/batch", response_model=ImpressionBatchResponse)
def ingest_impressions_batch(
    body: ImpressionBatchRequest,
    request: Request,
    principal: Principal = Depends(require_scope("events:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Idempotently ingest dwell-gated impressions strictly scoped to the authenticated principal."""
    owner_id = principal.profile_id
    require_central_profile(owner_id, principal)
    events_rate_limiter.hit(extract_client_ip(request), owner_id, request=request)
    for imp in body.impressions:
        if imp.profile_id is not None and imp.profile_id != owner_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Cannot submit impressions for another profile.",
            )

    acked_ids: list[str] = []
    with_id_map: dict[str, dict[str, Any]] = {}
    without_id: list[Any] = []
    for imp in body.impressions:
        if imp.client_impression_id:
            acked_ids.append(imp.client_impression_id)
            prev = with_id_map.get(imp.client_impression_id)
            if prev is None:
                with_id_map[imp.client_impression_id] = {
                    "surface": imp.surface,
                    "position": imp.position,
                    "tmdb_id": imp.tmdb_id,
                    "score": imp.score,
                    "propensity": imp.propensity,
                    "model_version": imp.model_version,
                    "is_explore": imp.is_explore,
                    "clicked": bool(imp.clicked),
                    "dwell_ms": int(imp.dwell_ms),
                    "client_impression_id": imp.client_impression_id,
                }
            else:
                prev["clicked"] = bool(prev["clicked"] or imp.clicked)
                prev["dwell_ms"] = max(int(prev["dwell_ms"]), int(imp.dwell_ms))
                if prev["propensity"] is None and imp.propensity is not None:
                    prev["propensity"] = imp.propensity
        else:
            without_id.append(imp)

    inserted = len(body.impressions)
    with conn.cursor() as cur:
        if with_id_map:
            id_rows = list(with_id_map.values())
            cur.execute(
                """
                INSERT INTO public.impressions (
                  profile_id, surface, position, tmdb_id, score, propensity, model_version,
                  is_explore, clicked, dwell_ms, client_impression_id
                )
                SELECT %s, t.surface, t.position, t.tmdb_id, t.score, t.propensity, t.model_version,
                       t.is_explore, t.clicked, t.dwell_ms, t.client_impression_id
                FROM unnest(
                  %s::text[], %s::int[], %s::int[], %s::double precision[], %s::double precision[],
                  %s::text[], %s::boolean[], %s::boolean[], %s::int[], %s::text[]
                ) AS t(surface, position, tmdb_id, score, propensity, model_version, is_explore, clicked, dwell_ms, client_impression_id)
                ON CONFLICT (profile_id, client_impression_id)
                WHERE client_impression_id IS NOT NULL
                DO UPDATE SET
                  clicked = (public.impressions.clicked OR EXCLUDED.clicked),
                  dwell_ms = GREATEST(public.impressions.dwell_ms, EXCLUDED.dwell_ms),
                  propensity = COALESCE(public.impressions.propensity, EXCLUDED.propensity)
                """,
                (
                    owner_id,
                    [r["surface"] for r in id_rows],
                    [r["position"] for r in id_rows],
                    [r["tmdb_id"] for r in id_rows],
                    [r["score"] for r in id_rows],
                    [r["propensity"] for r in id_rows],
                    [r["model_version"] for r in id_rows],
                    [r["is_explore"] for r in id_rows],
                    [r["clicked"] for r in id_rows],
                    [r["dwell_ms"] for r in id_rows],
                    [r["client_impression_id"] for r in id_rows],
                ),
            )
        if without_id:
            cur.execute(
                """
                INSERT INTO public.impressions (
                  profile_id, surface, position, tmdb_id, score, propensity, model_version,
                  is_explore, clicked, dwell_ms
                )
                SELECT %s, t.surface, t.position, t.tmdb_id, t.score, t.propensity, t.model_version,
                       t.is_explore, t.clicked, t.dwell_ms
                FROM unnest(
                  %s::text[], %s::int[], %s::int[], %s::double precision[], %s::double precision[],
                  %s::text[], %s::boolean[], %s::boolean[], %s::int[]
                ) AS t(surface, position, tmdb_id, score, propensity, model_version, is_explore, clicked, dwell_ms)
                """,
                (
                    owner_id,
                    [imp.surface for imp in without_id],
                    [imp.position for imp in without_id],
                    [imp.tmdb_id for imp in without_id],
                    [imp.score for imp in without_id],
                    [imp.propensity for imp in without_id],
                    [imp.model_version for imp in without_id],
                    [imp.is_explore for imp in without_id],
                    [imp.clicked for imp in without_id],
                    [imp.dwell_ms for imp in without_id],
                ),
            )
        conn.commit()
    return {
        "status": "ok",
        "inserted": inserted,
        "accepted": inserted,
        "acked_ids": acked_ids,
    }
