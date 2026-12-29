"""RFC 8725 JWT authentication, refresh rotation, logout, and phone-remote pairing routes."""

from __future__ import annotations

import hashlib
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from jwt import InvalidTokenError

from backend.auth_deps import (
    Principal,
    _ensure_utc,
    extract_client_ip,
    google_auth_rate_limiter,
    login_ip_rate_limiter,
    login_rate_limiter,
    logout_rate_limiter,
    pair_global_rate_limiter,
    pair_rate_limiter,
    pairing_code_rate_limiter,
    refresh_rate_limiter,
    require_csrf,
    require_scope,
)
from backend.auth_passwords import dummy_verify_password, verify_and_upgrade_password
from backend.auth_tokens import (
    ACCESS_TOKEN_TYP,
    REMOTE_TOKEN_TYP,
    generate_pairing_code,
    generate_refresh_token,
    hash_token,
    mint_access_token,
    verify_neon_auth_jwt,
)
from backend.config import Settings, get_settings
from backend.db import get_conn
from backend.schemas import (
    AuthTokenResponse,
    GoogleAuthExchangeRequest,
    LoginRequest,
    PairExchangeRequest,
    PairingCodeResponse,
)

router = APIRouter(prefix="/auth", tags=["auth"])

REFRESH_COOKIE_NAME = "ht_refresh"
_MAX_COOKIE_TOKEN_LEN = 256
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
    login_ip_rate_limiter.check_db(conn, ip, "*")
    login_rate_limiter.check_db(conn, ip, body.profile_id)

    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, password_hash, COALESCE(token_version, 1) AS token_version FROM public.profiles WHERE id = %s",
            (body.profile_id,),
        )
        row = cur.fetchone()
        stored_hash = row.get("password_hash") if row else None
        if not row or not stored_hash:
            # Spend comparable Argon2id/PBKDF2 time to prevent profile enumeration timing oracle.
            dummy_verify_password(body.password)
            login_ip_rate_limiter.record_failure_db(conn, ip, "*")
            login_rate_limiter.record_failure_db(conn, ip, body.profile_id)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid profile or password.",
            )

        matched, upgraded_hash = verify_and_upgrade_password(body.password, stored_hash)
        if not matched:
            login_ip_rate_limiter.record_failure_db(conn, ip, "*")
            login_rate_limiter.record_failure_db(conn, ip, body.profile_id)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid profile or password.",
            )

        if upgraded_hash:
            # Compare-and-swap avoids clobbering a password rotated concurrently.
            cur.execute(
                "UPDATE public.profiles SET password_hash = %s WHERE id = %s AND password_hash = %s",
                (upgraded_hash, body.profile_id, stored_hash),
            )

        payload = _issue_session(
            cur,
            response,
            body.profile_id,
            int(row.get("token_version") or 1),
            body.device_label,
            cfg,
        )
        conn.commit()
    login_rate_limiter.reset_db(conn, ip, body.profile_id)
    return payload


def _normalize_google_email(email: str | None) -> str | None:
    if not email:
        return None
    norm = email.strip().lower()
    if len(norm) < 3 or len(norm) > 254:
        return None
    if not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", norm):
        return None
    return norm


def _build_google_profile_id(google_sub: str, email: str | None = None) -> str:
    norm_email = _normalize_google_email(email)
    if norm_email:
        return norm_email
    raw_sub = google_sub.strip()
    digest = hashlib.sha256(raw_sub.encode("utf-8")).hexdigest()[:12]
    cleaned = re.sub(r"[^a-z0-9_-]+", "-", raw_sub.lower()).strip("-")[:35]
    return f"google-{cleaned or 'user'}-{digest}"


def _google_initials(display_name: str) -> str:
    parts = [p for p in display_name.strip().split() if p]
    if not parts:
        return "G"
    if len(parts) == 1:
        return parts[0][0].upper()
    return (parts[0][0] + parts[1][0]).upper()


@router.post("/google", response_model=AuthTokenResponse, dependencies=[Depends(require_csrf)])
def exchange_google_session(
    body: GoogleAuthExchangeRequest,
    request: Request,
    response: Response,
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Verify a Neon Auth Google JWT, upsert the central Neon profile, and issue an RFC 8725 session."""
    cfg = get_settings()
    ip = _client_ip(request)
    google_auth_rate_limiter.hit_db(conn, ip, "google")

    try:
        claims = verify_neon_auth_jwt(body.neon_token, settings=cfg)
    except InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired Google sign-in token.",
        ) from exc

    google_sub = claims["sub"]
    email = _normalize_google_email(claims.get("email"))
    avatar_url = claims.get("avatar_url")
    fallback_name = (email.split("@")[0] if email and "@" in email else "Viewer")[:40]
    display_name = (claims.get("name") or fallback_name).strip()[:60] or "Viewer"
    profile_id = _build_google_profile_id(google_sub, email)

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, display_name, COALESCE(account_type, 'household') AS account_type,
                   COALESCE(token_version, 1) AS token_version
            FROM public.profiles
            WHERE (%s IS NOT NULL AND (id = %s OR lower(google_email) = %s))
               OR google_user_id = %s
               OR id = %s
            ORDER BY (id = %s) DESC, created_at ASC
            LIMIT 1
            """,
            (email, email, email, google_sub, profile_id, profile_id),
        )
        existing = cur.fetchone()
        if existing:
            found_id = str(existing["id"])
            existing_account_type = str(existing.get("account_type") or "household")
            resolved_id = email if email else found_id
            converting_to_google = existing_account_type != "google" or bool(email and found_id != email)
            token_version = int(existing.get("token_version") or 1) + (1 if converting_to_google else 0)
            resolved_name = str(existing.get("display_name") or display_name)
            if converting_to_google:
                # Close Google pre-hijack: clear any pre-existing password and revoke prior sessions.
                cur.execute(
                    "DELETE FROM public.profile_sessions WHERE profile_id = %s",
                    (found_id,),
                )
                cur.execute(
                    """
                    UPDATE public.profiles
                    SET id = %s,
                        account_type = 'google',
                        auth_provider = 'google',
                        password_hash = NULL,
                        password_updated_at = NULL,
                        token_version = COALESCE(token_version, 1) + 1,
                        google_user_id = %s,
                        google_email = %s,
                        avatar_url = COALESCE(%s, avatar_url),
                        google_linked_at = COALESCE(google_linked_at, now()),
                        last_synced_at = now()
                    WHERE id = %s
                    """,
                    (resolved_id, google_sub, email, avatar_url, found_id),
                )
            else:
                cur.execute(
                    """
                    UPDATE public.profiles
                    SET google_user_id = %s,
                        avatar_url = COALESCE(%s, avatar_url),
                        google_linked_at = COALESCE(google_linked_at, now()),
                        last_synced_at = now()
                    WHERE id = %s
                    """,
                    (google_sub, avatar_url, found_id),
                )
        else:
            resolved_id = profile_id
            token_version = 1
            resolved_name = display_name
            cur.execute(
                """
                INSERT INTO public.profiles (
                  id, display_name, avatar_initials, avatar_color,
                  account_type, auth_provider, google_user_id, google_email,
                  avatar_url, google_linked_at, last_synced_at, is_primary, sort_order
                )
                VALUES (%s, %s, %s, '#e66c49', 'google', 'google', %s, %s, %s, now(), now(), FALSE, 50)
                """,
                (
                    resolved_id,
                    resolved_name,
                    _google_initials(resolved_name),
                    google_sub,
                    email,
                    avatar_url,
                ),
            )

        payload = _issue_session(
            cur,
            response,
            resolved_id,
            token_version,
            body.device_label,
            cfg,
            scopes=DEFAULT_SCOPES,
            auth_level="google",
        )
        conn.commit()

    payload.update(
        {
            "account_type": "google",
            "email": email,
            "display_name": resolved_name,
            "avatar_url": avatar_url,
        }
    )
    return payload


@router.post("/refresh", response_model=AuthTokenResponse, dependencies=[Depends(require_csrf)])
def refresh_session(
    request: Request,
    response: Response,
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Rotate HttpOnly refresh cookie with 5s grace window and family-wide replay revocation."""
    cfg = get_settings()
    refresh_rate_limiter.hit_db(conn, _client_ip(request), "refresh")
    raw_cookie = request.cookies.get(REFRESH_COOKIE_NAME)
    if not raw_cookie or len(raw_cookie) > _MAX_COOKIE_TOKEN_LEN:
        _clear_refresh_cookie(response, cfg)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing refresh cookie.")

    token_hash = hash_token(raw_cookie)
    now = datetime.now(timezone.utc)

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT s.id, s.family_id, s.profile_id, s.refresh_token_hash, s.previous_token_hash,
                   s.rotated_at, s.revoked_at, s.expires_at, s.created_at,
                   COALESCE(p.token_version, 1) AS token_version,
                   COALESCE(p.account_type, 'household') AS account_type,
                   (p.password_hash IS NOT NULL AND p.password_hash <> '') AS has_password,
                   p.password_updated_at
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

        expires_at = _ensure_utc(sess["expires_at"]) if sess.get("expires_at") else now
        if sess.get("revoked_at") is not None or expires_at <= now:
            _clear_refresh_cookie(response, cfg)
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token expired or revoked.")

        account_type = str(sess.get("account_type") or "household")
        has_pw = bool(sess.get("has_password"))
        pw_updated_at = sess.get("password_updated_at")
        sess_created_at = sess.get("created_at")
        if has_pw and pw_updated_at is not None and sess_created_at is not None:
            if _ensure_utc(sess_created_at) < _ensure_utc(pw_updated_at):
                cur.execute(
                    "UPDATE public.profile_sessions SET revoked_at = now() WHERE family_id = %s AND revoked_at IS NULL",
                    (sess["family_id"],),
                )
                conn.commit()
                _clear_refresh_cookie(response, cfg)
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Session invalidated by password change.",
                )

        if account_type == "google":
            scopes = DEFAULT_SCOPES
            auth_level = "google"
        else:
            scopes = DEFAULT_SCOPES if has_pw else OPEN_PROFILE_SCOPES
            auth_level = "password" if has_pw else "open"

        # Replay detection vs. 5-second concurrent grace window
        if sess["refresh_token_hash"] != token_hash and sess.get("previous_token_hash") == token_hash:
            rotated_at = sess.get("rotated_at")
            within_grace = (
                rotated_at is not None
                and (now - _ensure_utc(rotated_at)).total_seconds() <= cfg.refresh_grace_seconds
            )
            if not within_grace:
                # Replayed refresh token outside grace window: revoke ENTIRE token family and bump token_version
                cur.execute(
                    "UPDATE public.profile_sessions SET revoked_at = now() WHERE family_id = %s AND revoked_at IS NULL",
                    (sess["family_id"],),
                )
                cur.execute(
                    "UPDATE public.profiles SET token_version = COALESCE(token_version, 1) + 1 WHERE id = %s",
                    (sess["profile_id"],),
                )
                conn.commit()
                _clear_refresh_cookie(response, cfg)
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Refresh token reuse detected; session family revoked.",
                )
            # Release FOR UPDATE lock cleanly before returning access token
            conn.commit()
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
    logout_rate_limiter.hit_db(conn, _client_ip(request), "logout")
    raw_cookie = request.cookies.get(REFRESH_COOKIE_NAME)
    if raw_cookie and len(raw_cookie) <= _MAX_COOKIE_TOKEN_LEN:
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
                RETURNING profile_id
                """,
                (token_hash, token_hash),
            )
            revoked_rows = cur.fetchall() or []
            revoked_profile_ids = sorted({str(r["profile_id"]) for r in revoked_rows if r.get("profile_id")})
            if revoked_profile_ids:
                cur.execute(
                    """
                    UPDATE public.profiles
                    SET token_version = COALESCE(token_version, 1) + 1
                    WHERE id = ANY(%s)
                    """,
                    (revoked_profile_ids,),
                )
            conn.commit()
    _clear_refresh_cookie(response, cfg)


@router.post("/pairing-code", response_model=PairingCodeResponse)
def create_pairing_code(
    request: Request,
    principal: Principal = Depends(require_scope("profile:read")),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Mint a single-use 6-char CSPRNG pairing code bound to the authenticated TV profile."""
    if principal.auth_level == "open":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Sign in with a password or Google account before generating a remote pairing code.",
        )
    cfg = get_settings()
    pairing_code_rate_limiter.hit_db(conn, _client_ip(request), principal.profile_id)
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
    pair_global_rate_limiter.check_db(conn, "global", "pair")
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
            pair_global_rate_limiter.record_failure_db(conn, "global", "pair")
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
        if not prof:
            conn.commit()
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Pairing code is invalid, expired, or already used.",
            )
        token_version = int(prof.get("token_version") or 1)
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
