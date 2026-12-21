"""Netflix-style multi-profile API routes scoped strictly by RFC 8725 JWT Principal."""

from __future__ import annotations

import re
import secrets
from datetime import datetime, timezone
from typing import Any

import psycopg
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Path, Query, Request, status
from psycopg.types.json import Jsonb

from backend.auth_deps import (
    Principal,
    extract_client_ip,
    login_ip_rate_limiter,
    login_rate_limiter,
    require_same_profile,
    require_scope,
)
from backend.auth_passwords import hash_password, verify_and_upgrade_password
from backend.db import get_conn
from backend.recsys_runtime import invalidate_profile_recommendations, precomputed_cache
from backend.routers.recommendations import schedule_profile_retrain
from backend.schemas import (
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
    ProfileSummaryResponse,
    ProfileUpdate,
    RatingResponse,
    RatingUpsert,
    RecommendationBatchUpsert,
    RecommendationResponse,
)

router = APIRouter(prefix="/profiles", tags=["profiles"])

_MAX_PROFILES = 50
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
        _ensure_profile(cur, profile_id)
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
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        cur.execute(
            "SELECT * FROM public.profile_addons WHERE profile_id = %s ORDER BY addon_label ASC, addon_key ASC",
            (profile_id,),
        )
        return list(cur.fetchall())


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
        _ensure_profile(cur, profile_id)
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
    addon_key: str = Path(..., min_length=1, max_length=64, pattern=PROFILE_ID_PATTERN),
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> None:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        cur.execute(
            "DELETE FROM public.profile_addons WHERE profile_id = %s AND addon_key = %s",
            (profile_id, addon_key),
        )
        conn.commit()


# --- Ratings ---


@router.get("/{profile_id}/ratings", response_model=list[RatingResponse])
def list_ratings(
    profile_id: str,
    stars: int | None = Query(default=None, ge=1, le=5),
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        if stars is not None:
            cur.execute(
                "SELECT * FROM public.profile_ratings WHERE profile_id = %s AND stars = %s ORDER BY updated_at DESC",
                (profile_id, stars),
            )
        else:
            cur.execute(
                "SELECT * FROM public.profile_ratings WHERE profile_id = %s ORDER BY stars DESC, updated_at DESC",
                (profile_id,),
            )
        return list(cur.fetchall())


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
        _ensure_profile(cur, profile_id)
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
        _ensure_profile(cur, profile_id)
        cur.execute(
            "DELETE FROM public.profile_ratings WHERE profile_id = %s AND tmdb_id = %s",
            (profile_id, tmdb_id),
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
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        cur.execute(
            "SELECT * FROM public.profile_movie_lists WHERE profile_id = %s AND list_type = %s ORDER BY updated_at DESC",
            (profile_id, list_type),
        )
        return list(cur.fetchall())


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
        "watchlist": "watchlist_add",
        "watched": "watch",
    }
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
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
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        cur.execute(
            "DELETE FROM public.profile_movie_lists WHERE profile_id = %s AND list_type = %s AND tmdb_id = %s",
            (profile_id, list_type, tmdb_id),
        )
        invalidate_profile_recommendations(cur, profile_id)
        conn.commit()
    schedule_profile_retrain(background_tasks, profile_id, new_events=1, has_rating_change=False)


# --- Recommendations ---


@router.get("/{profile_id}/recommendations", response_model=list[RecommendationResponse])
def get_recommendations(
    profile_id: str,
    limit: int = Query(default=20, ge=1, le=200),
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        cur.execute(
            "SELECT * FROM public.profile_recommendations WHERE profile_id = %s ORDER BY score DESC, generated_at DESC LIMIT %s",
            (profile_id, limit),
        )
        return list(cur.fetchall())


@router.put("/{profile_id}/recommendations", response_model=list[RecommendationResponse])
def save_recommendations(
    profile_id: str,
    body: RecommendationBatchUpsert,
    principal: Principal = Depends(require_scope("profile:write")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        if body.replace_existing:
            cur.execute("DELETE FROM public.profile_recommendations WHERE profile_id = %s", (profile_id,))
        for item in body.items:
            cur.execute(
                """
                INSERT INTO public.profile_recommendations (
                  profile_id, tmdb_id, media_type, title, score, match_pct, reason, anchor_tmdb_id, model_version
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
                    item.media_type,
                    item.title,
                    item.score,
                    item.match_pct,
                    item.reason,
                    item.anchor_tmdb_id,
                    item.model_version,
                ),
            )
        conn.commit()
        precomputed_cache.invalidate_mem(profile_id)
        cur.execute(
            "SELECT * FROM public.profile_recommendations WHERE profile_id = %s ORDER BY score DESC, generated_at DESC",
            (profile_id,),
        )
        return list(cur.fetchall())


# --- Custom Items ---


@router.get("/{profile_id}/custom-items", response_model=list[CustomItemResponse])
def list_custom_items(
    profile_id: str,
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    require_same_profile(profile_id, principal)
    with conn.cursor() as cur:
        _ensure_profile(cur, profile_id)
        cur.execute(
            "SELECT * FROM public.custom_items WHERE profile_id = %s ORDER BY added_at DESC",
            (profile_id,),
        )
        return list(cur.fetchall())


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
        _ensure_profile(cur, profile_id)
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
        _ensure_profile(cur, profile_id)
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
            "SELECT id, password_hash FROM public.profiles WHERE id = %s FOR UPDATE",
            (profile_id,),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Profile '{profile_id}' not found.")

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
