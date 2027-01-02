"""FastAPI entry point for Home Theatre AI (Neon Lakebase Postgres 17 backend)."""

from __future__ import annotations

import logging
import re
import time
import uuid

import psycopg
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from backend.config import DEFAULT_CORS_ORIGINS, get_settings
from backend.http_common import (
    _SECURITY_ERROR_HEADERS,
    RequestBodyLimitMiddleware,
    _append_vary_origin,
    _lifespan,
    _sanitize_json,
)
from backend.routers import assistant, auth, catalog, events, health, nlp, profiles, recommendations, social

logger = logging.getLogger("home_theatre_api")
_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
API_VERSION = "2026-12"


def create_app() -> FastAPI:
    cfg = get_settings()
    is_dev = cfg.env in ("local", "test")
    if cfg.env == "local":
        logger.info("Starting Home Theatre AI API in local mode (cookie_secure=%s).", cfg.cookie_secure)
    elif not is_dev and not cfg.cookie_secure:
        logger.warning("HT_COOKIE_SECURE is disabled while HT_ENV=%s; cookies will lack the Secure flag.", cfg.env)

    app = FastAPI(
        title=cfg.app_title,
        version=cfg.app_version,
        description="Netflix-style multi-profile API backed exclusively by Neon Lakebase Postgres 17.",
        debug=False,
        redirect_slashes=False,
        docs_url="/docs" if is_dev else None,
        redoc_url="/redoc" if is_dev else None,
        openapi_url="/openapi.json" if is_dev else None,
        lifespan=_lifespan,
    )
    app.add_middleware(RequestBodyLimitMiddleware)
    cors_origins = list(cfg.cors_origins) if cfg.cors_origins else list(DEFAULT_CORS_ORIGINS)

    # Registered inside CORSMiddleware so unhandled 500s still carry CORS and security headers.
    @app.middleware("http")
    async def catch_unhandled_exceptions(request: Request, call_next):
        try:
            return await call_next(request)
        except Exception as exc:
            logger.error("Unhandled server error: %s", type(exc).__name__)
            return JSONResponse(
                status_code=500,
                content={"detail": "Internal server error."},
                headers=dict(_SECURITY_ERROR_HEADERS),
            )

    @app.middleware("http")
    async def add_security_headers(request: Request, call_next):
        started = time.perf_counter()
        raw_req_id = (request.headers.get("x-request-id") or "").strip()
        request_id = raw_req_id if _REQUEST_ID_RE.fullmatch(raw_req_id) else uuid.uuid4().hex
        response = await call_next(request)
        elapsed_ms = max(0.01, round((time.perf_counter() - started) * 1000.0, 2))
        path = request.url.path
        _append_vary_origin(response.headers)
        response.headers.setdefault("X-Request-Id", request_id)
        response.headers.setdefault("X-API-Version", API_VERSION)
        rate_limit_meta = getattr(request.state, "rate_limit", None)
        if isinstance(rate_limit_meta, tuple) and len(rate_limit_meta) == 2:
            response.headers.setdefault("X-RateLimit-Limit", str(rate_limit_meta[0]))
            response.headers.setdefault("X-RateLimit-Remaining", str(rate_limit_meta[1]))
        response.headers.setdefault("Server-Timing", f"app;dur={elapsed_ms}")
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault(
            "Permissions-Policy",
            "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        )
        response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        response.headers.setdefault("X-DNS-Prefetch-Control", "off")
        if not (is_dev and path in ("/docs", "/redoc")):
            response.headers.setdefault(
                "Content-Security-Policy",
                "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
            )
        if (
            response.status_code >= 400
            or path.startswith("/api/v1/auth")
            or path.startswith("/api/v1/profiles")
            or path.startswith("/api/v1/recommendations")
            or path.startswith("/api/v1/events")
            or path.startswith("/api/v1/impressions")
            or path.startswith("/api/v1/assistant")
            or path.startswith("/api/v1/nlp")
            or path.startswith("/api/v1/social")
            or path.startswith("/api/v1/catalog/hybrid-search")
            or path.startswith("/api/v1/catalog/smart-search")
            or path.endswith("/export")
        ):
            response.headers["Cache-Control"] = "no-store"
            response.headers.setdefault("Pragma", "no-cache")
        if cfg.cookie_secure:
            response.headers.setdefault(
                "Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload"
            )
        return response

    # Registered last so CORSMiddleware is outermost — even 500/413/400 middleware responses carry CORS headers.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "X-Requested-With",
            "X-TV-Poll-Secret",
            "X-Expected-Profile-Email",
            "X-Expected-Local-User",
            "X-Expected-Profile-Id",
            "X-Request-Id",
        ],
        expose_headers=[
            "Retry-After",
            "X-CineQ-LLM-Tier",
            "X-Request-Id",
            "X-API-Version",
            "X-RateLimit-Limit",
            "X-RateLimit-Remaining",
            "X-Total-Count",
            "X-Limit",
            "X-Offset",
            "X-Next-Offset",
            "X-Min-Release-Year",
            "Server-Timing",
            "X-Response-Time-Ms",
            "X-Cache",
        ],
        max_age=600,
    )

    @app.exception_handler(RequestValidationError)
    async def request_validation_error_handler(_request: Request, exc: RequestValidationError) -> JSONResponse:
        # Never echo input/ctx/url so passwords, tokens, and secrets never bounce back in 422 bodies.
        scrubbed = [
            {
                "type": str(err.get("type") or "value_error"),
                "loc": _sanitize_json(err.get("loc") or ()),
                "msg": str(err.get("msg") or "Invalid input."),
            }
            for err in exc.errors()
        ]
        return JSONResponse(
            status_code=422,
            content={"detail": scrubbed},
        )

    @app.exception_handler(psycopg.Error)
    async def db_error_handler(_request: Request, exc: psycopg.Error) -> JSONResponse:
        # Never expose raw SQL, DSNs, or stack traces to clients.
        logger.error("Database error (%s): %s", exc.sqlstate, type(exc).__name__)
        if exc.sqlstate == "23505":
            return JSONResponse(status_code=409, content={"detail": "Record conflicts with existing data."})
        if exc.sqlstate in ("23502", "23503", "23514", "22P02"):
            return JSONResponse(status_code=400, content={"detail": "Invalid reference or field constraint."})
        return JSONResponse(status_code=500, content={"detail": "Database operation failed."})

    @app.exception_handler(Exception)
    async def unhandled_error_handler(_request: Request, exc: Exception) -> JSONResponse:
        logger.error("Unhandled server error: %s", type(exc).__name__)
        return JSONResponse(status_code=500, content={"detail": "Internal server error."})

    app.include_router(health.router)
    app.include_router(auth.router, prefix="/api/v1")
    app.include_router(profiles.router, prefix="/api/v1")
    app.include_router(recommendations.router, prefix="/api/v1")
    app.include_router(events.router, prefix="/api/v1")
    app.include_router(catalog.router, prefix="/api/v1")
    app.include_router(assistant.router, prefix="/api/v1")
    app.include_router(nlp.router, prefix="/api/v1")
    app.include_router(social.router, prefix="/api/v1")
    return app


app = create_app()
