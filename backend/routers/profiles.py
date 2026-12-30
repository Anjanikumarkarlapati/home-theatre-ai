"""Netflix-style multi-profile API routes scoped strictly by RFC 8725 JWT Principal."""

from __future__ import annotations

import re
import secrets
from datetime import datetime, timezone
from typing import Any

import psycopg
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Path, Query, Request, Response, status
from psycopg.types.json import Jsonb

from backend.auth_deps import (
    Principal,
    check_expected_identity_headers,
    extract_client_ip,
    is_guest_profile_id,
    login_ip_rate_limiter,
    login_rate_limiter,
    profile_read_rate_limiter,
    profile_write_rate_limiter,
    require_central_profile,
    require_same_profile,
    require_scope,
)
from backend.auth_passwords import hash_password, verify_and_upgrade_password
from backend.db import get_conn
from backend.recsys_runtime import (
    invalidate_profile_recommendations,
    precomputed_cache,
    safe_schedule_profile_retrain as schedule_profile_retrain,
)
from backend.schemas import (
    ADDON_KEY_PATTERN,
    PROFILE_COLORS,
    PROFILE_ID_PATTERN,
    AddonResponse,
    AddonUpsert,
    CustomItemResponse,
    CustomItemUpsert,
    ListType,
    MovieListItemResponse,
    MovieListItemUpsert,
    PasswordSetRequest,
    PasswordSetResponse,
    PasswordVerifyRequest,
    PasswordVerifyResponse,
    ProfileCreate,
    ProfileOverviewResponse,
    ProfileStatePayload,
    ProfileStateResponse,
    ProfileSummaryResponse,
    ProfileUpdate,
    RatingResponse,
    RatingUpsert,
    RecommendationBatchUpsert,
    RecommendationResponse,
)

router = APIRouter(prefix="/profiles", tags=["profiles"])

_MAX_PROFILES = 50
_MASS_WIPE_THRESHOLD = 3


def _set_pagination_headers(response: Response, *, limit: int, offset: int, count: int) -> None:
    response.headers["X-Limit"] = str(limit)
    response.headers["X-Offset"] = str(offset)
    if count >= limit:
        response.headers["X-Next-Offset"] = str(offset + count)


def detect_suspicious_mass_wipe(
    existing: dict[str, int],
    incoming: dict[str, int],
    confirm_mass_clear: bool,
) -> str | None:
    """Block accidental >= 3 -> 0 clears unless explicitly confirmed."""
    if confirm_mass_clear:
        return None
    for key in ("ratings", "watchlist", "watched", "likes", "dislikes", "ignored", "in_progress", "custom_items", "pending_shares", "addons"):
        cur = int(existing.get(key, 0) or 0)
        nxt = int(incoming.get(key, 0) or 0)
        if cur >= _MASS_WIPE_THRESHOLD and nxt == 0:
            return f"Refusing to clear all {key} ({cur} -> 0) without explicit confirmation."
    return None
_ALLOWED_PROFILE_UPDATE_COLS = frozenset(
    {
        "display_name",
        "avatar_initials",
        "avatar_color",
        "bio",
        "favorite_genres",
        "preferred_languages",
        "preferred_platforms",
        "notes",
        "custom_data",
    }
)


def _slugify(value: str, fallback: str = "item") -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", value.lower()).strip("_")
    return slug[:48] or fallback


def _initials(name: str) -> str:
    parts = [p for p in name.strip().split() if p]
    if not parts:
        return "U"
    if len(parts) == 1:
        return parts[0][0].upper()
    return (parts[0][0] + parts[1][0]).upper()


def _ensure_profile(cur: psycopg.Cursor[dict[str, Any]], profile_id: str) -> dict[str, Any]:
    cur.execute("SELECT * FROM public.v_profile_summary WHERE id = %s", (profile_id,))
    row = cur.fetchone()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Profile '{profile_id}' not found.")
    return row


def _ensure_profile_exists(cur: psycopg.Cursor[dict[str, Any]], profile_id: str) -> None:
    cur.execute("SELECT 1 FROM public.profiles WHERE id = %s", (profile_id,))
    if not cur.fetchone():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Profile '{profile_id}' not found.")


@router.get("", response_model=list[ProfileSummaryResponse])
def list_profiles(
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    """Return the authenticated caller's profile summary (strict tenant scoping)."""
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM public.v_profile_summary WHERE id = %s", (principal.profile_id,))
        return list(cur.fetchall())


@router.post("", response_model=ProfileSummaryResponse, status_code=status.HTTP_201_CREATED)
def create_profile(
    body: ProfileCreate,
    principal: Principal = Depends(require_scope("profile:security")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Create a new household user profile (requires password-authenticated profile:security)."""
    if principal.auth_level == "open":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Password-authenticated session required to create profiles.",
        )
    with conn.cursor() as cur:
        cur.execute("SELECT COALESCE(MAX(sort_order), 0) AS max_order, count(*)::int AS cnt FROM public.profiles")
        meta = cur.fetchone() or {"max_order": 0, "cnt": 1}
        if int(meta["cnt"]) >= _MAX_PROFILES:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Maximum household profile limit reached.",
            )
        profile_id = body.id or f"prof_{_slugify(body.display_name, 'user')[:20]}_{secrets.token_hex(2)}"
        if "@" in profile_id:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Household profile IDs cannot be email addresses.",
            )
        if is_guest_profile_id(profile_id):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Guest accounts are device-local only and cannot be created in Neon.",
            )
        color = body.avatar_color or PROFILE_COLORS[int(meta["cnt"]) % len(PROFILE_COLORS)]
        sort_order = max(1, int(meta["max_order"]) + 1)
        pw_hash: str | None = None
        pw_updated_at: datetime | None = None
        if body.password is not None:
            try:
                pw_hash = hash_password(body.password)
                pw_updated_at = datetime.now(timezone.utc)
            except ValueError as exc:
                raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
        try:
            cur.execute(
                """
                INSERT INTO public.profiles (
                  id, display_name, avatar_initials, avatar_color,
                  bio, favorite_genres, preferred_languages, preferred_platforms,
                  notes, custom_data, password_hash, password_updated_at, is_primary, sort_order
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, FALSE, %s)
                """,
                (
                    profile_id,
                    body.display_name,
                    _initials(body.display_name),
                    color,
                    body.bio,
                    body.favorite_genres,
                    body.preferred_languages,
                    body.preferred_platforms,
                    body.notes,
                    Jsonb(body.custom_data),
                    pw_hash,
                    pw_updated_at,
                    sort_order,
                ),
            )
            conn.commit()
        except psycopg.errors.UniqueViolation as exc:
            conn.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Profile '{profile_id}' already exists.",
            ) from exc
        return _ensure_profile(cur, profile_id)


@router.get("/{profile_id}", response_model=ProfileSummaryResponse)
def get_profile(
    profile_id: str,
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        return _ensure_profile(cur, profile_id)


@router.patch("/{profile_id}", response_model=ProfileSummaryResponse)
def update_profile(
    profile_id: str,
    body: ProfileUpdate,
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Update profile info (name, bio, favorite genres, languages, OTTs, notes, custom JSON)."""
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        updates: dict[str, Any] = {}
        data = body.model_dump(exclude_unset=True, by_alias=False)
        for field in (
            "display_name",
            "avatar_color",
            "bio",
            "favorite_genres",
            "preferred_languages",
            "preferred_platforms",
            "notes",
        ):
            if field in data and data[field] is not None:
                updates[field] = data[field]
        if "display_name" in updates:
            updates["avatar_initials"] = _initials(updates["display_name"])
        if "custom_data" in data and data["custom_data"] is not None:
            updates["custom_data"] = Jsonb(data["custom_data"])
        if updates:
            invalid_cols = set(updates.keys()) - _ALLOWED_PROFILE_UPDATE_COLS
            if invalid_cols:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Unsupported profile update field.",
                )
            assignments = ", ".join(f"{col} = %s" for col in updates)
            cur.execute(
                f"UPDATE public.profiles SET {assignments} WHERE id = %s",
                (*updates.values(), profile_id),
            )
            cur.execute(
                """
                INSERT INTO public.user_events (profile_id, event_type, tmdb_id, meta, device_class, client_event_id)
                VALUES (%s, 'profile_info_update', 0, %s, 'api', %s)
                """,
                (
                    profile_id,
                    Jsonb({"updated_fields": list(updates.keys())}),
                    f"api:prof:{profile_id}:{secrets.token_hex(6)}",
                ),
            )
            conn.commit()
        return _ensure_profile(cur, profile_id)


@router.delete("/{profile_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_profile(
    profile_id: str,
    principal: Principal = Depends(require_scope("profile:security")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> None:
    """Delete a non-primary profile (primary is protected; requires profile:security)."""
    require_same_profile(profile_id, principal)
    if principal.auth_level == "open":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Password-authenticated session required to delete a profile.",
        )
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, is_primary FROM public.profiles WHERE id = %s FOR UPDATE",
            (profile_id,),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Profile '{profile_id}' not found.")
        if row["is_primary"]:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cannot delete primary profile (Anjani).",
            )
        cur.execute("DELETE FROM public.profiles WHERE id = %s", (profile_id,))
        conn.commit()


@router.get("/{profile_id}/overview", response_model=ProfileOverviewResponse)
def get_profile_overview(
    profile_id: str,
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Return full Netflix-style profile view scoped to the authenticated principal."""
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        profile = _ensure_profile(cur, profile_id)
        cur.execute(
            "SELECT * FROM public.profile_movie_lists WHERE profile_id = %s ORDER BY list_type, updated_at DESC",
            (profile_id,),
        )
        all_lists = list(cur.fetchall())
        likes = [r for r in all_lists if r["list_type"] == "like"]
        explicit_dislikes = [r for r in all_lists if r["list_type"] == "dislike"]
        watchlist = [r for r in all_lists if r["list_type"] == "watchlist"]
        watched = [r for r in all_lists if r["list_type"] == "watched"]

        cur.execute(
            "SELECT * FROM public.profile_ratings WHERE profile_id = %s ORDER BY stars DESC, updated_at DESC",
            (profile_id,),
        )
        ratings = list(cur.fetchall())

        cur.execute(
            "SELECT * FROM public.profile_recommendations WHERE profile_id = %s ORDER BY score DESC, generated_at DESC",
            (profile_id,),
        )
        recommendations = list(cur.fetchall())

        cur.execute(
            "SELECT * FROM public.profile_addons WHERE profile_id = %s ORDER BY addon_label ASC, addon_key ASC",
            (profile_id,),
        )
        addons = list(cur.fetchall())

        cur.execute(
            "SELECT * FROM public.custom_items WHERE profile_id = %s ORDER BY added_at DESC",
            (profile_id,),
        )
        custom_items = list(cur.fetchall())

        dislikes_by_id: dict[int, dict[str, Any]] = {}
        for item in explicit_dislikes:
            dislikes_by_id[int(item["tmdb_id"])] = {
                "tmdb_id": item["tmdb_id"],
                "title": item["title"],
                "source": "dislike_list",
                "rating": item["rating"],
                "reason": item["reason"] or "Marked not for me",
            }
        for r in ratings:
            if int(r["stars"]) <= 2 and int(r["tmdb_id"]) not in dislikes_by_id:
                dislikes_by_id[int(r["tmdb_id"])] = {
                    "tmdb_id": r["tmdb_id"],
                    "title": r["title"],
                    "source": "low_rating",
                    "rating": r["stars"],
                    "reason": r["review"] or f"Rated {r['stars']}★",
                }

        return {
            "profile": profile,
            "likes": likes,
            "ratings": ratings,
            "recommendations": recommendations,
            "dislikes": list(dislikes_by_id.values()),
            "watchlist": watchlist,
            "watched": watched,
            "addons": addons,
            "custom_items": custom_items,
        }


# --- Add-on custom user information ---


@router.get("/{profile_id}/addons", response_model=list[AddonResponse])
def list_addons(
    profile_id: str,
    request: Request,
    response: Response,
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0, le=100_000),
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    require_same_profile(profile_id, principal)
    profile_read_rate_limiter.hit(extract_client_ip(request), profile_id, request=request)
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        cur.execute(
            "SELECT * FROM public.profile_addons WHERE profile_id = %s ORDER BY addon_label ASC, addon_key ASC LIMIT %s OFFSET %s",
            (profile_id, limit, offset),
        )
        rows = list(cur.fetchall())
    _set_pagination_headers(response, limit=limit, offset=offset, count=len(rows))
    return rows


@router.post("/{profile_id}/addons", response_model=AddonResponse, status_code=status.HTTP_201_CREATED)
def upsert_addon(
    profile_id: str,
    body: AddonUpsert,
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    require_same_profile(profile_id, principal)
    key = _slugify(body.addon_key or body.addon_label, "info")
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        cur.execute(
            """
            INSERT INTO public.profile_addons (profile_id, addon_key, addon_label, addon_value, addon_meta)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (profile_id, addon_key) DO UPDATE
            SET addon_label = EXCLUDED.addon_label,
                addon_value = EXCLUDED.addon_value,
                addon_meta = EXCLUDED.addon_meta,
                updated_at = now()
            RETURNING *
            """,
            (profile_id, key, body.addon_label, body.addon_value, Jsonb(body.addon_meta)),
        )
        row = cur.fetchone()
        conn.commit()
        return row


@router.delete("/{profile_id}/addons/{addon_key}", status_code=status.HTTP_204_NO_CONTENT)
def delete_addon(
    profile_id: str,
    addon_key: str = Path(..., min_length=1, max_length=64, pattern=ADDON_KEY_PATTERN),
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> None:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        cur.execute(
            "DELETE FROM public.profile_addons WHERE profile_id = %s AND addon_key = %s",
            (profile_id, addon_key),
        )
        conn.commit()


# --- Ratings ---


@router.get("/{profile_id}/ratings", response_model=list[RatingResponse])
def list_ratings(
    profile_id: str,
    request: Request,
    response: Response,
    stars: int | None = Query(default=None, ge=1, le=5),
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0, le=100_000),
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    require_same_profile(profile_id, principal)
    profile_read_rate_limiter.hit(extract_client_ip(request), profile_id, request=request)
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        if stars is not None:
            cur.execute(
                "SELECT * FROM public.profile_ratings WHERE profile_id = %s AND stars = %s ORDER BY updated_at DESC LIMIT %s OFFSET %s",
                (profile_id, stars, limit, offset),
            )
        else:
            cur.execute(
                "SELECT * FROM public.profile_ratings WHERE profile_id = %s ORDER BY stars DESC, updated_at DESC LIMIT %s OFFSET %s",
                (profile_id, limit, offset),
            )
        rows = list(cur.fetchall())
    _set_pagination_headers(response, limit=limit, offset=offset, count=len(rows))
    return rows


@router.put("/{profile_id}/ratings/{tmdb_id}", response_model=RatingResponse)
def upsert_rating(
    profile_id: str,
    body: RatingUpsert,
    background_tasks: BackgroundTasks,
    tmdb_id: int = Path(..., gt=0, le=2_147_483_647),
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        cur.execute(
            """
            INSERT INTO public.profile_ratings (profile_id, tmdb_id, media_type, title, stars, review, source)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (profile_id, tmdb_id) DO UPDATE
            SET media_type = EXCLUDED.media_type,
                title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE public.profile_ratings.title END,
                stars = EXCLUDED.stars,
                review = EXCLUDED.review,
                source = EXCLUDED.source,
                updated_at = now()
            RETURNING *
            """,
            (profile_id, tmdb_id, body.media_type, body.title, body.stars, body.review, body.source),
        )
        row = cur.fetchone()
        cur.execute(
            """
            INSERT INTO public.user_events (profile_id, event_type, tmdb_id, media_type, value, meta, device_class, client_event_id)
            VALUES (%s, 'rate', %s, %s, %s, %s, 'api', %s)
            """,
            (
                profile_id,
                tmdb_id,
                body.media_type,
                body.stars,
                Jsonb({"title": body.title, "review": body.review, "source": body.source}),
                f"api:rate:{profile_id}:{tmdb_id}:{secrets.token_hex(6)}",
            ),
        )
        invalidate_profile_recommendations(cur, profile_id)
        conn.commit()
    schedule_profile_retrain(
        background_tasks,
        profile_id,
        new_events=1,
        has_rating_change=True,
    )
    return row


@router.delete("/{profile_id}/ratings/{tmdb_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_rating(
    profile_id: str,
    background_tasks: BackgroundTasks,
    tmdb_id: int = Path(..., gt=0, le=2_147_483_647),
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> None:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        cur.execute(
            "DELETE FROM public.profile_ratings WHERE profile_id = %s AND tmdb_id = %s",
            (profile_id, tmdb_id),
        )
        cur.execute(
            """
            INSERT INTO public.user_events (profile_id, event_type, tmdb_id, media_type, value, meta, device_class, client_event_id)
            VALUES (%s, 'rate', %s, 'movie', 0, %s, 'api', %s)
            """,
            (profile_id, tmdb_id, Jsonb({"undo": True}), f"api:unrate:{profile_id}:{tmdb_id}:{secrets.token_hex(6)}"),
        )
        invalidate_profile_recommendations(cur, profile_id)
        conn.commit()
    schedule_profile_retrain(
        background_tasks,
        profile_id,
        new_events=1,
        has_rating_change=True,
    )


# --- Movie Lists ---


@router.get("/{profile_id}/lists/{list_type}", response_model=list[MovieListItemResponse])
def get_list_items(
    profile_id: str,
    list_type: ListType,
    request: Request,
    response: Response,
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0, le=100_000),
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    require_same_profile(profile_id, principal)
    profile_read_rate_limiter.hit(extract_client_ip(request), profile_id, request=request)
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        cur.execute(
            "SELECT * FROM public.profile_movie_lists WHERE profile_id = %s AND list_type = %s ORDER BY updated_at DESC LIMIT %s OFFSET %s",
            (profile_id, list_type, limit, offset),
        )
        rows = list(cur.fetchall())
    _set_pagination_headers(response, limit=limit, offset=offset, count=len(rows))
    return rows


@router.put("/{profile_id}/lists/{list_type}/{tmdb_id}", response_model=MovieListItemResponse)
def upsert_list_item(
    profile_id: str,
    list_type: ListType,
    body: MovieListItemUpsert,
    background_tasks: BackgroundTasks,
    tmdb_id: int = Path(..., gt=0, le=2_147_483_647),
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    require_same_profile(profile_id, principal)
    event_map = {
        "like": "like",
        "dislike": "dislike",
        "ignored": "ignore",
        "watchlist": "watchlist_add",
        "watched": "watch",
    }
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        if list_type in ("like", "dislike"):
            opposite = "dislike" if list_type == "like" else "like"
            cur.execute(
                "DELETE FROM public.profile_movie_lists WHERE profile_id = %s AND list_type = %s AND tmdb_id = %s",
                (profile_id, opposite, tmdb_id),
            )
        cur.execute(
            """
            INSERT INTO public.profile_movie_lists (profile_id, tmdb_id, media_type, list_type, title, rating, reason, notes, metadata)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (profile_id, tmdb_id, list_type) DO UPDATE
            SET title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE public.profile_movie_lists.title END,
                rating = COALESCE(EXCLUDED.rating, public.profile_movie_lists.rating),
                reason = EXCLUDED.reason,
                notes = EXCLUDED.notes,
                metadata = EXCLUDED.metadata,
                updated_at = now()
            RETURNING *
            """,
            (
                profile_id,
                tmdb_id,
                body.media_type,
                list_type,
                body.title,
                body.rating,
                body.reason,
                body.notes,
                Jsonb(body.metadata),
            ),
        )
        row = cur.fetchone()
        ev_type = event_map.get(list_type)
        if ev_type:
            cur.execute(
                """
                INSERT INTO public.user_events (profile_id, event_type, tmdb_id, media_type, value, meta, device_class, client_event_id)
                VALUES (%s, %s, %s, %s, %s, %s, 'api', %s)
                """,
                (
                    profile_id,
                    ev_type,
                    tmdb_id,
                    body.media_type,
                    body.rating if body.rating is not None else 1,
                    Jsonb({"title": body.title, "reason": body.reason}),
                    f"api:{ev_type}:{profile_id}:{tmdb_id}:{secrets.token_hex(6)}",
                ),
            )
            invalidate_profile_recommendations(cur, profile_id)
        conn.commit()
    if ev_type:
        schedule_profile_retrain(
            background_tasks,
            profile_id,
            new_events=1,
            has_rating_change=(body.rating is not None),
        )
    return row


@router.delete("/{profile_id}/lists/{list_type}/{tmdb_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_list_item(
    profile_id: str,
    list_type: ListType,
    background_tasks: BackgroundTasks,
    tmdb_id: int = Path(..., gt=0, le=2_147_483_647),
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> None:
    require_same_profile(profile_id, principal)
    undo_event_map = {
        "like": "unlike",
        "dislike": "undislike",
        "ignored": "unignore",
        "watchlist": "watchlist_remove",
        "watched": "unwatch",
    }
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        cur.execute(
            "DELETE FROM public.profile_movie_lists WHERE profile_id = %s AND list_type = %s AND tmdb_id = %s",
            (profile_id, list_type, tmdb_id),
        )
        undo_ev = undo_event_map.get(list_type)
        if undo_ev:
            cur.execute(
                """
                INSERT INTO public.user_events (profile_id, event_type, tmdb_id, media_type, value, meta, device_class, client_event_id)
                VALUES (%s, %s, %s, 'movie', 1, %s, 'api', %s)
                """,
                (profile_id, undo_ev, tmdb_id, Jsonb({"undo": True}), f"api:{undo_ev}:{profile_id}:{tmdb_id}:{secrets.token_hex(6)}"),
            )
        invalidate_profile_recommendations(cur, profile_id)
        conn.commit()
    schedule_profile_retrain(background_tasks, profile_id, new_events=1, has_rating_change=False)


# --- Recommendations ---


@router.get("/{profile_id}/recommendations", response_model=list[RecommendationResponse])
def get_recommendations(
    profile_id: str,
    limit: int = Query(default=20, ge=1, le=200),
    surface: str = Query(default="home", max_length=40),
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    require_same_profile(profile_id, principal)
    safe_surface = _slugify(surface, "home")
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        cur.execute("SAVEPOINT rec_get_surface")
        try:
            cur.execute(
                "SELECT * FROM public.profile_recommendations WHERE profile_id = %s AND surface = %s ORDER BY score DESC, generated_at DESC LIMIT %s",
                (profile_id, safe_surface, limit),
            )
            rows = list(cur.fetchall())
            cur.execute("RELEASE SAVEPOINT rec_get_surface")
            return rows
        except psycopg.Error:
            cur.execute("ROLLBACK TO SAVEPOINT rec_get_surface")
            cur.execute(
                "SELECT * FROM public.profile_recommendations WHERE profile_id = %s ORDER BY score DESC, generated_at DESC LIMIT %s",
                (profile_id, limit),
            )
            return list(cur.fetchall())


@router.put("/{profile_id}/recommendations", response_model=list[RecommendationResponse])
def save_recommendations(
    profile_id: str,
    body: RecommendationBatchUpsert,
    request: Request,
    surface: str = Query(default="home", max_length=40),
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    require_same_profile(profile_id, principal)
    profile_write_rate_limiter.hit(extract_client_ip(request), profile_id, request=request)
    safe_surface = _slugify(surface, "home")
    deduped_items: list[tuple[int, Any]] = []
    seen_tmdb: set[int] = set()
    for rank_idx, item in enumerate(body.items, start=1):
        if item.tmdb_id in seen_tmdb:
            continue
        seen_tmdb.add(item.tmdb_id)
        deduped_items.append((rank_idx, item))

    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        if body.replace_existing:
            cur.execute("SAVEPOINT rec_del_surface")
            try:
                cur.execute(
                    "DELETE FROM public.profile_recommendations WHERE profile_id = %s AND surface = %s",
                    (profile_id, safe_surface),
                )
                cur.execute("RELEASE SAVEPOINT rec_del_surface")
            except psycopg.Error:
                cur.execute("ROLLBACK TO SAVEPOINT rec_del_surface")
                cur.execute("DELETE FROM public.profile_recommendations WHERE profile_id = %s", (profile_id,))
        if deduped_items:
            tmdb_ids = [item.tmdb_id for _, item in deduped_items]
            media_types = [item.media_type for _, item in deduped_items]
            titles = [item.title for _, item in deduped_items]
            scores = [float(item.score) for _, item in deduped_items]
            match_pcts = [item.match_pct for _, item in deduped_items]
            reasons = [item.reason for _, item in deduped_items]
            anchor_ids = [item.anchor_tmdb_id for _, item in deduped_items]
            model_versions = [item.model_version for _, item in deduped_items]
            ranks = [rank_idx for rank_idx, _ in deduped_items]
            cur.execute("SAVEPOINT rec_upsert_surface")
            try:
                cur.execute(
                    """
                    INSERT INTO public.profile_recommendations (
                      profile_id, surface, tmdb_id, media_type, title, score, match_pct, reason, anchor_tmdb_id, model_version, rank
                    )
                    SELECT %s, %s, t.tmdb_id, t.media_type, t.title, t.score, t.match_pct, t.reason, t.anchor_tmdb_id, t.model_version, t.rank
                    FROM unnest(
                      %s::int[], %s::text[], %s::text[], %s::double precision[],
                      %s::int[], %s::text[], %s::int[], %s::text[], %s::int[]
                    ) AS t(tmdb_id, media_type, title, score, match_pct, reason, anchor_tmdb_id, model_version, rank)
                    ON CONFLICT (profile_id, surface, tmdb_id) DO UPDATE
                    SET media_type = EXCLUDED.media_type,
                        title = EXCLUDED.title,
                        score = EXCLUDED.score,
                        match_pct = EXCLUDED.match_pct,
                        reason = EXCLUDED.reason,
                        anchor_tmdb_id = EXCLUDED.anchor_tmdb_id,
                        model_version = EXCLUDED.model_version,
                        rank = EXCLUDED.rank,
                        generated_at = now()
                    """,
                    (
                        profile_id,
                        safe_surface,
                        tmdb_ids,
                        media_types,
                        titles,
                        scores,
                        match_pcts,
                        reasons,
                        anchor_ids,
                        model_versions,
                        ranks,
                    ),
                )
                cur.execute("RELEASE SAVEPOINT rec_upsert_surface")
            except psycopg.Error:
                cur.execute("ROLLBACK TO SAVEPOINT rec_upsert_surface")
                cur.execute("SAVEPOINT rec_upsert_legacy")
                cur.execute(
                    """
                    INSERT INTO public.profile_recommendations (
                      profile_id, tmdb_id, media_type, title, score, match_pct, reason, anchor_tmdb_id, model_version
                    )
                    SELECT %s, t.tmdb_id, t.media_type, t.title, t.score, t.match_pct, t.reason, t.anchor_tmdb_id, t.model_version
                    FROM unnest(
                      %s::int[], %s::text[], %s::text[], %s::double precision[],
                      %s::int[], %s::text[], %s::int[], %s::text[]
                    ) AS t(tmdb_id, media_type, title, score, match_pct, reason, anchor_tmdb_id, model_version)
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
                        tmdb_ids,
                        media_types,
                        titles,
                        scores,
                        match_pcts,
                        reasons,
                        anchor_ids,
                        model_versions,
                    ),
                )
                cur.execute("RELEASE SAVEPOINT rec_upsert_legacy")
        conn.commit()
        precomputed_cache.invalidate_mem(profile_id)
        try:
            from backend.cache import app_cache

            app_cache.delete_prefix(f"precomp:{profile_id}:")
        except Exception:
            pass
        cur.execute("SAVEPOINT rec_sel_surface")
        try:
            cur.execute(
                "SELECT * FROM public.profile_recommendations WHERE profile_id = %s AND surface = %s ORDER BY score DESC, generated_at DESC",
                (profile_id, safe_surface),
            )
            rows = list(cur.fetchall())
            cur.execute("RELEASE SAVEPOINT rec_sel_surface")
            return rows
        except psycopg.Error:
            cur.execute("ROLLBACK TO SAVEPOINT rec_sel_surface")
            cur.execute(
                "SELECT * FROM public.profile_recommendations WHERE profile_id = %s ORDER BY score DESC, generated_at DESC",
                (profile_id,),
            )
            return list(cur.fetchall())


# --- Custom Items ---


@router.get("/{profile_id}/custom-items", response_model=list[CustomItemResponse])
def list_custom_items(
    profile_id: str,
    request: Request,
    response: Response,
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0, le=100_000),
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    require_same_profile(profile_id, principal)
    profile_read_rate_limiter.hit(extract_client_ip(request), profile_id, request=request)
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        cur.execute(
            "SELECT * FROM public.custom_items WHERE profile_id = %s ORDER BY added_at DESC LIMIT %s OFFSET %s",
            (profile_id, limit, offset),
        )
        rows = list(cur.fetchall())
    _set_pagination_headers(response, limit=limit, offset=offset, count=len(rows))
    return rows


@router.put("/{profile_id}/custom-items/{tmdb_id}", response_model=CustomItemResponse)
def upsert_custom_item(
    profile_id: str,
    body: CustomItemUpsert,
    tmdb_id: int = Path(..., gt=0, le=2_147_483_647),
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        cur.execute(
            """
            INSERT INTO public.custom_items (tmdb_id, profile_id, payload)
            VALUES (%s, %s, %s)
            ON CONFLICT (profile_id, tmdb_id) DO UPDATE
            SET payload = EXCLUDED.payload,
                added_at = now()
            RETURNING *
            """,
            (tmdb_id, profile_id, Jsonb(body.payload)),
        )
        row = cur.fetchone()
        conn.commit()
        return row


@router.delete("/{profile_id}/custom-items/{tmdb_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_custom_item(
    profile_id: str,
    tmdb_id: int = Path(..., gt=0, le=2_147_483_647),
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> None:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile_exists(cur, profile_id)
        cur.execute(
            "DELETE FROM public.custom_items WHERE profile_id = %s AND tmdb_id = %s",
            (profile_id, tmdb_id),
        )
        conn.commit()


@router.put("/{profile_id}/password", response_model=PasswordSetResponse)
def set_profile_password(
    profile_id: str,
    body: PasswordSetRequest,
    request: Request,
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Set or rotate password (Argon2id), bumping token_version and revoking active sessions."""
    require_same_profile(profile_id, principal)
    ip = extract_client_ip(request)
    login_ip_rate_limiter.check_db(conn, ip, "*")
    login_rate_limiter.check_db(conn, ip, profile_id)
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, password_hash, COALESCE(account_type, 'household') AS account_type FROM public.profiles WHERE id = %s FOR UPDATE",
            (profile_id,),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Profile '{profile_id}' not found.")
        if str(row.get("account_type") or "") == "google":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Google account identity and passwordless sign-in are immutable.",
            )

        existing_hash = row.get("password_hash")
        if existing_hash:
            if principal.auth_level == "open" or not principal.has_scope("profile:security"):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Missing required scope: profile:security.",
                )
            if not body.current_password:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Current password is required to change an existing password.",
                )
            matched, _ = verify_and_upgrade_password(body.current_password, existing_hash)
            if not matched:
                login_ip_rate_limiter.record_failure_db(conn, ip, "*")
                login_rate_limiter.record_failure_db(conn, ip, profile_id)
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Current password is incorrect.",
                )

        try:
            hashed = hash_password(body.password)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc

        cur.execute(
            """
            UPDATE public.profiles
            SET password_hash = %s,
                password_updated_at = now(),
                token_version = COALESCE(token_version, 1) + 1
            WHERE id = %s
            RETURNING password_updated_at
            """,
            (hashed, profile_id),
        )
        updated_row = cur.fetchone()
        cur.execute(
            "UPDATE public.profile_sessions SET revoked_at = now() WHERE profile_id = %s AND revoked_at IS NULL",
            (profile_id,),
        )
        conn.commit()
    login_rate_limiter.reset_db(conn, ip, profile_id)
    return {
        "profile_id": profile_id,
        "has_password": True,
        "password_updated_at": updated_row.get("password_updated_at") if updated_row else None,
    }


@router.post("/{profile_id}/verify-password", response_model=PasswordVerifyResponse)
def verify_profile_password(
    profile_id: str,
    body: PasswordVerifyRequest,
    request: Request,
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Verify a password against the profile's stored hash and upgrade PBKDF2 to Argon2id."""
    require_same_profile(profile_id, principal)
    ip = extract_client_ip(request)
    login_ip_rate_limiter.check_db(conn, ip, "*")
    login_rate_limiter.check_db(conn, ip, profile_id)
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, password_hash FROM public.profiles WHERE id = %s",
            (profile_id,),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Profile '{profile_id}' not found.")

        stored_hash: str | None = row.get("password_hash")
        if not stored_hash:
            return {"profile_id": profile_id, "verified": True, "has_password": False}

        matched, upgraded = verify_and_upgrade_password(body.password, stored_hash)
        if not matched:
            login_ip_rate_limiter.record_failure_db(conn, ip, "*")
            login_rate_limiter.record_failure_db(conn, ip, profile_id)
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Incorrect password.")

        if upgraded:
            # Compare-and-swap avoids clobbering a password rotated concurrently.
            cur.execute(
                "UPDATE public.profiles SET password_hash = %s WHERE id = %s AND password_hash = %s",
                (upgraded, profile_id, stored_hash),
            )
            conn.commit()

    login_rate_limiter.reset_db(conn, ip, profile_id)
    return {"profile_id": profile_id, "verified": True, "has_password": True}


@router.get("/{profile_id}/export", response_model=ProfileOverviewResponse)
def export_profile(
    profile_id: str,
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Export complete JSON backup for the authenticated profile."""
    return get_profile_overview(profile_id, principal, conn)


def _dt_to_ms(value: datetime | None) -> int:
    if value is None:
        return 0
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return int(value.timestamp() * 1000)


def _ms_to_dt(ms: int | None) -> datetime:
    if ms is None or ms <= 0:
        return datetime.now(timezone.utc)
    return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc)


def _read_profile_state(cur: psycopg.Cursor[dict[str, Any]], profile_id: str) -> dict[str, Any]:
    cur.execute(
        """
        SELECT id, COALESCE(account_type, 'household') AS account_type, last_synced_at
        FROM public.profiles
        WHERE id = %s
        """,
        (profile_id,),
    )
    prof = cur.fetchone()
    if not prof:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Profile '{profile_id}' not found.")

    cur.execute(
        "SELECT tmdb_id, stars, updated_at FROM public.profile_ratings WHERE profile_id = %s",
        (profile_id,),
    )
    ratings: dict[str, int] = {}
    rating_ts: dict[str, int] = {}
    for row in cur.fetchall():
        key = str(int(row["tmdb_id"]))
        ratings[key] = int(row["stars"])
        ts_ms = _dt_to_ms(row.get("updated_at"))
        if ts_ms > 0:
            rating_ts[key] = ts_ms

    cur.execute(
        """
        SELECT tmdb_id, list_type
        FROM public.profile_movie_lists
        WHERE profile_id = %s
        ORDER BY updated_at DESC
        """,
        (profile_id,),
    )
    lists: dict[str, list[int]] = {
        "like": [],
        "dislike": [],
        "ignored": [],
        "watched": [],
        "watchlist": [],
    }
    for row in cur.fetchall():
        ltype = str(row.get("list_type") or "")
        if ltype in lists:
            lists[ltype].append(int(row["tmdb_id"]))

    cur.execute(
        """
        SELECT tmdb_id, platform, launched_at
        FROM public.profile_in_progress
        WHERE profile_id = %s
        ORDER BY launched_at DESC
        """,
        (profile_id,),
    )
    in_progress = [
        {
            "movie_id": int(r["tmdb_id"]),
            "platform": str(r.get("platform") or "OTT"),
            "launched_at": _dt_to_ms(r.get("launched_at")),
        }
        for r in cur.fetchall()
    ]

    cur.execute(
        """
        SELECT id, url, source_host, raw_text, title, extracted_candidate, note, created_at
        FROM public.profile_pending_shares
        WHERE profile_id = %s
        ORDER BY created_at DESC
        """,
        (profile_id,),
    )
    pending_shares = [
        {
            "id": str(r["id"]),
            "url": str(r["url"]),
            "sourceHost": str(r.get("source_host") or "social"),
            **({"rawText": str(r["raw_text"])} if r.get("raw_text") else {}),
            **({"title": str(r["title"])} if r.get("title") else {}),
            **({"extractedCandidate": str(r["extracted_candidate"])} if r.get("extracted_candidate") else {}),
            **({"note": str(r["note"])} if r.get("note") else {}),
            "createdAt": _dt_to_ms(r.get("created_at")),
        }
        for r in cur.fetchall()
    ]

    cur.execute(
        """
        SELECT tmdb_id, payload, added_at
        FROM public.custom_items
        WHERE profile_id = %s
        ORDER BY added_at DESC
        """,
        (profile_id,),
    )
    custom_items: list[dict[str, Any]] = []
    for r in cur.fetchall():
        payload = r.get("payload") if isinstance(r.get("payload"), dict) else {}
        custom_items.append(
            {
                "id": int(r["tmdb_id"]),
                "title": str(payload.get("title") or ""),
                "year": str(payload.get("year") or ""),
                "genres": list(payload.get("genres") or []),
                "lang_code": str(payload.get("lang_code") or "te"),
                **({"stars": int(payload["stars"])} if payload.get("stars") is not None else {}),
                **({"note": str(payload["note"])} if payload.get("note") else {}),
                "added_at": int(payload.get("added_at") or _dt_to_ms(r.get("added_at"))),
            }
        )

    cur.execute(
        """
        SELECT addon_label, addon_key
        FROM public.profile_addons
        WHERE profile_id = %s
        ORDER BY addon_label ASC, addon_key ASC
        """,
        (profile_id,),
    )
    addons = [str(r.get("addon_label") or r.get("addon_key") or "").strip() for r in cur.fetchall()]
    addons = [a for a in addons if a]

    return {
        "profile_id": profile_id,
        "account_type": str(prof.get("account_type") or "household"),
        "storage_scope": "neon_central",
        "last_synced_at": prof.get("last_synced_at"),
        "ratings": ratings,
        "ratingTs": rating_ts,
        "likes": lists["like"],
        "dislikes": lists["dislike"],
        "ignored": lists["ignored"],
        "watched": lists["watched"],
        "watchlist": lists["watchlist"],
        "inProgress": in_progress,
        "customItems": custom_items,
        "pendingShares": pending_shares,
        "addons": addons,
    }


@router.get("/{profile_id}/state", response_model=ProfileStateResponse)
def get_profile_state(
    profile_id: str,
    request: Request,
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Hydrate complete central Neon profile state for a signed-in Google/central account."""
    require_central_profile(profile_id, principal)
    require_same_profile(profile_id, principal)
    check_expected_identity_headers(request, profile_id)
    profile_read_rate_limiter.hit(extract_client_ip(request), profile_id, request=request)
    with conn.cursor() as cur:
        return _read_profile_state(cur, profile_id)


@router.put("/{profile_id}/state", response_model=ProfileStateResponse)
def save_profile_state(
    profile_id: str,
    body: ProfileStatePayload,
    request: Request,
    background_tasks: BackgroundTasks,
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Atomically persist full central Neon profile state for a signed-in Google/central account."""
    require_central_profile(profile_id, principal)
    require_same_profile(profile_id, principal)
    check_expected_identity_headers(request, profile_id)
    profile_write_rate_limiter.hit(extract_client_ip(request), profile_id, request=request)

    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, COALESCE(account_type, 'household') AS account_type FROM public.profiles WHERE id = %s FOR UPDATE",
            (profile_id,),
        )
        prof = cur.fetchone()
        if not prof:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Profile '{profile_id}' not found.")

        # 0. Mass-wipe circuit breaker BEFORE any destructive delete in authoritative mode
        if body.sync_mode == "authoritative":
            cur.execute(
                """
                SELECT
                  (SELECT COUNT(*)::int FROM public.profile_ratings WHERE profile_id = %s) AS ratings,
                  (SELECT COUNT(*)::int FROM public.profile_movie_lists WHERE profile_id = %s AND list_type = 'watchlist') AS watchlist,
                  (SELECT COUNT(*)::int FROM public.profile_movie_lists WHERE profile_id = %s AND list_type = 'watched') AS watched,
                  (SELECT COUNT(*)::int FROM public.profile_movie_lists WHERE profile_id = %s AND list_type = 'like') AS likes,
                  (SELECT COUNT(*)::int FROM public.profile_movie_lists WHERE profile_id = %s AND list_type = 'dislike') AS dislikes,
                  (SELECT COUNT(*)::int FROM public.profile_movie_lists WHERE profile_id = %s AND list_type = 'ignored') AS ignored,
                  (SELECT COUNT(*)::int FROM public.profile_in_progress WHERE profile_id = %s) AS in_progress,
                  (SELECT COUNT(*)::int FROM public.custom_items WHERE profile_id = %s) AS custom_items,
                  (SELECT COUNT(*)::int FROM public.profile_pending_shares WHERE profile_id = %s) AS pending_shares,
                  (SELECT COUNT(*)::int FROM public.profile_addons WHERE profile_id = %s) AS addons
                """,
                (profile_id,) * 10,
            )
            crow = cur.fetchone() or {}
            wipe_error = detect_suspicious_mass_wipe(
                {k: int(crow.get(k) or 0) for k in ("ratings", "watchlist", "watched", "likes", "dislikes", "ignored", "in_progress", "custom_items", "pending_shares", "addons")},
                {
                    "ratings": len(body.ratings),
                    "watchlist": len(body.watchlist),
                    "watched": len(body.watched),
                    "likes": len(body.likes),
                    "dislikes": len(body.dislikes),
                    "ignored": len(body.ignored),
                    "in_progress": len(body.in_progress),
                    "custom_items": len(body.custom_items),
                    "pending_shares": len(body.pending_shares),
                    "addons": len(body.addons),
                },
                bool(body.confirm_mass_clear),
            )
            if wipe_error:
                conn.rollback()
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=wipe_error)

        # 1. Batched non-destructive upsert for ratings (eliminates N+1)
        rating_by_id: dict[int, tuple[int, datetime]] = {}
        for tmdb_key, stars in body.ratings.items():
            tmdb_id = int(tmdb_key)
            rating_by_id[tmdb_id] = (int(stars), _ms_to_dt(body.rating_ts.get(tmdb_key)))
        if rating_by_id:
            r_ids = list(rating_by_id.keys())
            r_stars = [rating_by_id[i][0] for i in r_ids]
            r_dts = [rating_by_id[i][1] for i in r_ids]
            cur.execute(
                """
                INSERT INTO public.profile_ratings (profile_id, tmdb_id, media_type, stars, source, rated_at, updated_at)
                SELECT %s, t.tmdb_id, 'movie', t.stars, 'google_sync', t.rated_at, t.rated_at
                FROM unnest(%s::int[], %s::int[], %s::timestamptz[]) AS t(tmdb_id, stars, rated_at)
                ON CONFLICT (profile_id, tmdb_id) DO UPDATE
                SET stars = EXCLUDED.stars,
                    rated_at = GREATEST(public.profile_ratings.rated_at, EXCLUDED.rated_at),
                    updated_at = now()
                WHERE EXCLUDED.rated_at >= public.profile_ratings.rated_at
                """,
                (profile_id, r_ids, r_stars, r_dts),
            )

        # 2. Batched non-destructive union upsert for all 5 movie lists
        list_batches = (
            ("like", body.likes),
            ("dislike", body.dislikes),
            ("ignored", body.ignored),
            ("watched", body.watched),
            ("watchlist", body.watchlist),
        )
        list_pairs: list[tuple[int, str]] = []
        seen_list_pairs: set[tuple[int, str]] = set()
        for list_type, ids in list_batches:
            for tmdb_id in ids:
                pair = (int(tmdb_id), list_type)
                if pair not in seen_list_pairs:
                    seen_list_pairs.add(pair)
                    list_pairs.append(pair)
        if list_pairs:
            cur.execute(
                """
                INSERT INTO public.profile_movie_lists (profile_id, tmdb_id, media_type, list_type)
                SELECT %s, t.tmdb_id, 'movie', t.list_type
                FROM unnest(%s::int[], %s::text[]) AS t(tmdb_id, list_type)
                ON CONFLICT (profile_id, tmdb_id, list_type) DO UPDATE SET updated_at = now()
                """,
                (profile_id, [p[0] for p in list_pairs], [p[1] for p in list_pairs]),
            )

        # 3. Batched non-destructive upsert for Continue Watching (in_progress)
        ip_by_id: dict[int, tuple[str, datetime]] = {}
        for item in body.in_progress:
            ip_by_id[int(item.movie_id)] = (item.platform, _ms_to_dt(item.launched_at))
        if ip_by_id:
            ip_ids = list(ip_by_id.keys())
            cur.execute(
                """
                INSERT INTO public.profile_in_progress (profile_id, tmdb_id, platform, launched_at)
                SELECT %s, t.tmdb_id, t.platform, t.launched_at
                FROM unnest(%s::int[], %s::text[], %s::timestamptz[]) AS t(tmdb_id, platform, launched_at)
                ON CONFLICT (profile_id, tmdb_id) DO UPDATE
                SET platform = EXCLUDED.platform,
                    launched_at = EXCLUDED.launched_at,
                    updated_at = now()
                """,
                (
                    profile_id,
                    ip_ids,
                    [ip_by_id[i][0] for i in ip_ids],
                    [ip_by_id[i][1] for i in ip_ids],
                ),
            )

        # 4. Batched sync for Pending Share Inbox (delete-and-replace strictly in authoritative mode)
        if body.sync_mode == "authoritative":
            cur.execute("DELETE FROM public.profile_pending_shares WHERE profile_id = %s", (profile_id,))
        shares_by_url: dict[str, Any] = {}
        for share in body.pending_shares:
            shares_by_url[share.url] = share
        if shares_by_url:
            shares = list(shares_by_url.values())
            cur.execute(
                """
                INSERT INTO public.profile_pending_shares (
                  id, profile_id, url, source_host, raw_text, title, extracted_candidate, note, created_at
                )
                SELECT t.id, %s, t.url, t.source_host, t.raw_text, t.title, t.extracted_candidate, t.note, t.created_at
                FROM unnest(
                  %s::text[], %s::text[], %s::text[], %s::text[], %s::text[], %s::text[], %s::text[], %s::timestamptz[]
                ) AS t(id, url, source_host, raw_text, title, extracted_candidate, note, created_at)
                ON CONFLICT (profile_id, url) DO UPDATE
                SET id = EXCLUDED.id,
                    source_host = EXCLUDED.source_host,
                    raw_text = EXCLUDED.raw_text,
                    title = EXCLUDED.title,
                    extracted_candidate = EXCLUDED.extracted_candidate,
                    note = EXCLUDED.note,
                    updated_at = now()
                """,
                (
                    profile_id,
                    [s.id for s in shares],
                    [s.url for s in shares],
                    [s.source_host for s in shares],
                    [s.raw_text or "" for s in shares],
                    [s.title or "" for s in shares],
                    [s.extracted_candidate or "" for s in shares],
                    [s.note or "" for s in shares],
                    [_ms_to_dt(s.created_at) for s in shares],
                ),
            )

        # 5. Batched sync for custom items (delete-and-replace strictly in authoritative mode)
        if body.sync_mode == "authoritative":
            cur.execute("DELETE FROM public.custom_items WHERE profile_id = %s", (profile_id,))
        custom_by_id: dict[int, Any] = {}
        for custom in body.custom_items:
            custom_by_id[int(custom.id)] = custom
        if custom_by_id:
            customs = list(custom_by_id.values())
            cur.execute(
                """
                INSERT INTO public.custom_items (tmdb_id, profile_id, payload, added_at)
                SELECT t.tmdb_id, %s, t.payload, t.added_at
                FROM unnest(%s::int[], %s::jsonb[], %s::timestamptz[]) AS t(tmdb_id, payload, added_at)
                ON CONFLICT (profile_id, tmdb_id) DO UPDATE
                SET payload = EXCLUDED.payload,
                    added_at = EXCLUDED.added_at
                """,
                (
                    profile_id,
                    [int(c.id) for c in customs],
                    [Jsonb(c.model_dump(exclude_none=True)) for c in customs],
                    [_ms_to_dt(c.added_at) for c in customs],
                ),
            )

        # 6. Batched sync for addons (delete-and-replace strictly in authoritative mode)
        if body.sync_mode == "authoritative":
            cur.execute("DELETE FROM public.profile_addons WHERE profile_id = %s", (profile_id,))
        addon_pairs: list[tuple[str, str]] = []
        seen_keys: set[str] = set()
        for addon in body.addons:
            label = addon.strip()[:80]
            if not label:
                continue
            key = _slugify(label, "addon")
            if key in seen_keys:
                continue
            seen_keys.add(key)
            addon_pairs.append((key, label))
        if addon_pairs:
            cur.execute(
                """
                INSERT INTO public.profile_addons (profile_id, addon_key, addon_label, addon_value)
                SELECT %s, t.addon_key, t.addon_label, ''
                FROM unnest(%s::text[], %s::text[]) AS t(addon_key, addon_label)
                ON CONFLICT (profile_id, addon_key) DO UPDATE
                SET addon_label = EXCLUDED.addon_label,
                    updated_at = now()
                """,
                (profile_id, [a[0] for a in addon_pairs], [a[1] for a in addon_pairs]),
            )

        if body.sync_mode == "authoritative":
            rated_ids = [int(k) for k in body.ratings.keys() if int(k) > 0]
            if not rated_ids:
                cur.execute("DELETE FROM public.profile_ratings WHERE profile_id = %s", (profile_id,))
            else:
                cur.execute(
                    "DELETE FROM public.profile_ratings WHERE profile_id = %s AND NOT (tmdb_id = ANY(%s::int[]))",
                    (profile_id, rated_ids),
                )
            for list_type, ids in list_batches:
                clean_ids = [int(i) for i in ids if int(i) > 0]
                if not clean_ids:
                    cur.execute(
                        "DELETE FROM public.profile_movie_lists WHERE profile_id = %s AND list_type = %s",
                        (profile_id, list_type),
                    )
                else:
                    cur.execute(
                        "DELETE FROM public.profile_movie_lists WHERE profile_id = %s AND list_type = %s AND NOT (tmdb_id = ANY(%s::int[]))",
                        (profile_id, list_type, clean_ids),
                    )

        cur.execute(
            "UPDATE public.profiles SET last_synced_at = now() WHERE id = %s",
            (profile_id,),
        )
        invalidate_profile_recommendations(cur, profile_id)
        conn.commit()
        state = _read_profile_state(cur, profile_id)

    schedule_profile_retrain(
        background_tasks,
        profile_id,
        new_events=1,
        has_rating_change=bool(body.ratings),
    )
    return state
