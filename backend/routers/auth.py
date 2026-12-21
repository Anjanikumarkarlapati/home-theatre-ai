"""RFC 8725 JWT authentication, refresh rotation, logout, and phone-remote pairing routes."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status

from backend.auth_deps import (
    Principal,
    extract_client_ip,
    login_rate_limiter,
    open_session_rate_limiter,
    pair_rate_limiter,
    refresh_rate_limiter,
    require_csrf,
    require_principal,
)
from backend.auth_passwords import verify_and_upgrade_password
from backend.auth_tokens import (
    ACCESS_TOKEN_TYP,
    REMOTE_TOKEN_TYP,
    generate_pairing_code,
    generate_refresh_token,
    hash_token,
    mint_access_token,
)
from backend.config import Settings, get_settings
from backend.db import get_conn
from backend.schemas import (
    AuthProfileSummary,
    AuthTokenResponse,
    LoginRequest,
    OpenSessionRequest,
    PairExchangeRequest,
    PairingCodeResponse,
)

router = APIRouter(prefix="/auth", tags=["auth"])

REFRESH_COOKIE_NAME = "ht_refresh"
DEFAULT_SCOPES = (
    "profile:read",
    "profile:write",
    "events:write",
    "recs:read",
    "profile:security",
    "concierge:llm",
)
OPEN_PROFILE_SCOPES = ("profile:read", "profile:write", "events:write", "recs:read")
REMOTE_SCOPES = ("remote:control",)


def _set_refresh_cookie(response: Response, raw_token: str, cfg: Settings) -> None:
    max_age = cfg.refresh_token_ttl_days * 86400
    response.set_cookie(
        key=REFRESH_COOKIE_NAME,
        value=raw_token,
        max_age=max_age,
        httponly=True,
        secure=cfg.cookie_secure,
        samesite="none" if cfg.cookie_secure else "lax",
        path="/api/v1/auth",
    )


def _clear_refresh_cookie(response: Response, cfg: Settings) -> None:
    response.delete_cookie(
        key=REFRESH_COOKIE_NAME,
        httponly=True,
        secure=cfg.cookie_secure,
        samesite="none" if cfg.cookie_secure else "lax",
        path="/api/v1/auth",
    )


def _client_ip(request: Request) -> str:
    return extract_client_ip(request)


def _issue_session(
    cur: psycopg.Cursor[dict[str, Any]],
    response: Response,
    profile_id: str,
    token_version: int,
    device_label: str,
    cfg: Settings,
    *,
    scopes: tuple[str, ...] = DEFAULT_SCOPES,
    auth_level: str = "password",
) -> dict[str, Any]:
    raw_refresh, refresh_hash = generate_refresh_token()
    family_id = str(uuid.uuid4())
    expires_at = datetime.now(timezone.utc) + timedelta(days=cfg.refresh_token_ttl_days)

    cur.execute(
        """
        INSERT INTO public.profile_sessions (
          family_id, profile_id, refresh_token_hash, expires_at, device_label
        )
        VALUES (%s, %s, %s, %s, %s)
        """,
        (family_id, profile_id, refresh_hash, expires_at, device_label[:64]),
    )
    access_token, _ = mint_access_token(
        profile_id=profile_id,
        token_version=token_version,
        scopes=scopes,
        token_type=ACCESS_TOKEN_TYP,
        auth_level=auth_level,
        settings=cfg,
    )
    _set_refresh_cookie(response, raw_refresh, cfg)
    return {
        "access_token": access_token,
        "token_type": "Bearer",
        "expires_in": cfg.access_token_ttl_seconds,
        "profile_id": profile_id,
        "scopes": list(scopes),
    }


@router.get("/profiles", response_model=list[AuthProfileSummary])
def list_auth_profiles(
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    """Public profile picker metadata (zero secrets or personal movie data)."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id AS profile_id, display_name, is_primary,
                   (password_hash IS NOT NULL AND password_hash <> '') AS has_password
            FROM public.profiles
            ORDER BY is_primary DESC, sort_order ASC, created_at ASC
            """
        )
        return list(cur.fetchall())


@router.post("/login", response_model=AuthTokenResponse, dependencies=[Depends(require_csrf)])
def login_profile(
    body: LoginRequest,
    request: Request,
    response: Response,
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Authenticate a password-protected profile, upgrading legacy PBKDF2 hashes to Argon2id."""
    cfg = get_settings()
    ip = _client_ip(request)
    login_rate_limiter.check(ip, body.profile_id)

    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, password_hash, COALESCE(token_version, 1) AS token_version FROM public.profiles WHERE id = %s",
            (body.profile_id,),
        )
        row = cur.fetchone()
        if not row or not row.get("password_hash"):
            login_rate_limiter.record_failure(ip, body.profile_id)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid profile or password.",
            )

        matched, upgraded_hash = verify_and_upgrade_password(body.password, row["password_hash"])
        if not matched:
            login_rate_limiter.record_failure(ip, body.profile_id)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid profile or password.",
            )

        if upgraded_hash:
            cur.execute(
                "UPDATE public.profiles SET password_hash = %s WHERE id = %s",
                (upgraded_hash, body.profile_id),
            )

        login_rate_limiter.reset(ip, body.profile_id)
        payload = _issue_session(
            cur,
            response,
            body.profile_id,
            int(row.get("token_version") or 1),
            body.device_label,
            cfg,
        )
        conn.commit()
        return payload


@router.post("/open-session", response_model=AuthTokenResponse, dependencies=[Depends(require_csrf)])
def open_unpassworded_session(
    body: OpenSessionRequest,
    request: Request,
    response: Response,
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Issue a scoped `auth_level=open` session ONLY for profiles without a password."""
    cfg = get_settings()
    ip = _client_ip(request)
    open_session_rate_limiter.hit(ip, body.profile_id)
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, password_hash, COALESCE(token_version, 1) AS token_version FROM public.profiles WHERE id = %s",
            (body.profile_id,),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Profile not found.")
        if row.get("password_hash"):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Password is required for this profile.",
            )

        payload = _issue_session(
            cur,
            response,
            body.profile_id,
            int(row.get("token_version") or 1),
            body.device_label,
            cfg,
            scopes=OPEN_PROFILE_SCOPES,
            auth_level="open",
        )
        conn.commit()
        return payload


@router.post("/refresh", response_model=AuthTokenResponse, dependencies=[Depends(require_csrf)])
def refresh_session(
    request: Request,
    response: Response,
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Rotate HttpOnly refresh cookie with 5s grace window and family-wide replay revocation."""
    cfg = get_settings()
    refresh_rate_limiter.hit(_client_ip(request), "refresh")
    raw_cookie = request.cookies.get(REFRESH_COOKIE_NAME)
    if not raw_cookie:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing refresh cookie.")

    token_hash = hash_token(raw_cookie)
    now = datetime.now(timezone.utc)

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT s.id, s.family_id, s.profile_id, s.refresh_token_hash, s.previous_token_hash,
                   s.rotated_at, s.revoked_at, s.expires_at,
                   COALESCE(p.token_version, 1) AS token_version,
                   (p.password_hash IS NOT NULL AND p.password_hash <> '') AS has_password
            FROM public.profile_sessions s
            JOIN public.profiles p ON p.id = s.profile_id
            WHERE s.refresh_token_hash = %s OR s.previous_token_hash = %s
            LIMIT 1
            FOR UPDATE OF s
            """,
            (token_hash, token_hash),
        )
        sess = cur.fetchone()
        if not sess:
            _clear_refresh_cookie(response, cfg)
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid refresh token.")

        if sess.get("revoked_at") is not None or sess["expires_at"] <= now:
            _clear_refresh_cookie(response, cfg)
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token expired or revoked.")

        has_pw = bool(sess.get("has_password"))
        scopes = DEFAULT_SCOPES if has_pw else OPEN_PROFILE_SCOPES
        auth_level = "password" if has_pw else "open"

        # Replay detection vs. 5-second concurrent grace window
        if sess["refresh_token_hash"] != token_hash and sess.get("previous_token_hash") == token_hash:
            rotated_at = sess.get("rotated_at")
            within_grace = (
                rotated_at is not None
                and (now - rotated_at).total_seconds() <= cfg.refresh_grace_seconds
            )
            if not within_grace:
                # Replayed refresh token outside grace window: revoke ENTIRE token family
                cur.execute(
                    "UPDATE public.profile_sessions SET revoked_at = now() WHERE family_id = %s AND revoked_at IS NULL",
                    (sess["family_id"],),
                )
                conn.commit()
                _clear_refresh_cookie(response, cfg)
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Refresh token reuse detected; session family revoked.",
                )
            # Within grace window: mint a fresh access token without breaking the concurrent caller
            access_token, _ = mint_access_token(
                profile_id=sess["profile_id"],
                token_version=int(sess.get("token_version") or 1),
                scopes=scopes,
                token_type=ACCESS_TOKEN_TYP,
                auth_level=auth_level,
                settings=cfg,
            )
            return {
                "access_token": access_token,
                "token_type": "Bearer",
                "expires_in": cfg.access_token_ttl_seconds,
                "profile_id": sess["profile_id"],
                "scopes": list(scopes),
            }

        # Standard rotation
        new_raw, new_hash = generate_refresh_token()
        new_exp = now + timedelta(days=cfg.refresh_token_ttl_days)
        cur.execute(
            """
            UPDATE public.profile_sessions
            SET previous_token_hash = refresh_token_hash,
                refresh_token_hash = %s,
                rotated_at = %s,
                expires_at = %s
            WHERE id = %s
            """,
            (new_hash, now, new_exp, sess["id"]),
        )
        access_token, _ = mint_access_token(
            profile_id=sess["profile_id"],
            token_version=int(sess.get("token_version") or 1),
            scopes=scopes,
            token_type=ACCESS_TOKEN_TYP,
            auth_level=auth_level,
            settings=cfg,
        )
        conn.commit()
        _set_refresh_cookie(response, new_raw, cfg)
        return {
            "access_token": access_token,
            "token_type": "Bearer",
            "expires_in": cfg.access_token_ttl_seconds,
            "profile_id": sess["profile_id"],
            "scopes": list(scopes),
        }


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf)])
def logout_session(
    request: Request,
    response: Response,
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> None:
    """Revoke the current refresh session family and clear the HttpOnly cookie."""
    cfg = get_settings()
    raw_cookie = request.cookies.get(REFRESH_COOKIE_NAME)
    if raw_cookie:
        token_hash = hash_token(raw_cookie)
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.profile_sessions
                SET revoked_at = now()
                WHERE family_id IN (
                  SELECT family_id FROM public.profile_sessions
                  WHERE refresh_token_hash = %s OR previous_token_hash = %s
                )
                """,
                (token_hash, token_hash),
            )
            conn.commit()
    _clear_refresh_cookie(response, cfg)


@router.post("/pairing-code", response_model=PairingCodeResponse)
def create_pairing_code(
    principal: Principal = Depends(require_principal),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Mint a single-use 6-char CSPRNG pairing code bound to the authenticated TV profile."""
    cfg = get_settings()
    code = generate_pairing_code()
    code_hash = hash_token(code)
    expires_at = datetime.now(timezone.utc) + timedelta(seconds=cfg.pairing_code_ttl_seconds)

    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO public.pairing_codes (code_hash, profile_id, created_by_jti, expires_at)
            VALUES (%s, %s, %s, %s)
            """,
            (code_hash, principal.profile_id, principal.jti, expires_at),
        )
        conn.commit()

    return {"code": code, "expires_in": cfg.pairing_code_ttl_seconds}


@router.post("/pair", response_model=AuthTokenResponse, dependencies=[Depends(require_csrf)])
def exchange_pairing_code(
    body: PairExchangeRequest,
    request: Request,
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Atomically consume a single-use pairing code and mint a 2h `rmt+jwt` (`remote:control`)."""
    cfg = get_settings()
    ip = _client_ip(request)
    pair_rate_limiter.check_db(conn, ip, "pair")
    code_hash = hash_token(body.code.strip().upper())

    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE public.pairing_codes
            SET consumed_at = now()
            WHERE code_hash = %s
              AND consumed_at IS NULL
              AND expires_at > now()
            RETURNING profile_id
            """,
            (code_hash,),
        )
        row = cur.fetchone()
        if not row:
            pair_rate_limiter.record_failure_db(conn, ip, "pair")
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Pairing code is invalid, expired, or already used.",
            )

        profile_id = row["profile_id"]
        cur.execute(
            "SELECT COALESCE(token_version, 1) AS token_version FROM public.profiles WHERE id = %s",
            (profile_id,),
        )
        prof = cur.fetchone()
        token_version = int((prof or {}).get("token_version") or 1)
        conn.commit()

    pair_rate_limiter.reset_db(conn, ip, "pair")
    remote_token, _ = mint_access_token(
        profile_id=profile_id,
        token_version=token_version,
        scopes=REMOTE_SCOPES,
        token_type=REMOTE_TOKEN_TYP,
        auth_level="remote",
        settings=cfg,
    )
    return {
        "access_token": remote_token,
        "token_type": "Bearer",
        "expires_in": cfg.remote_token_ttl_seconds,
        "profile_id": profile_id,
        "scopes": list(REMOTE_SCOPES),
    }
