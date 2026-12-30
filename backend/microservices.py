"""Bounded-context FastAPI microservice entrypoints for CineQ / Home Theatre AI.

Decomposes the backend into 3 independently deployable, least-privilege API microservices
while sharing the exact hardened security middleware, CORS allowlists, request body limits,
and scrubbed exception handlers from `backend.main`:

1. `auth_profile_app` (`auth-profile-service`, port 8001):
   - `/healthz`, `/readyz`, `/api/v1/auth/*`, `/api/v1/profiles/*`, `/api/v1/events/*`, `/api/v1/impressions/*`
   - Zero ML/NumPy dependencies; never requires `GEMINI_API_KEY` or `TMDB_API_KEY`.
2. `recsys_app` (`recsys-service`, port 8002):
   - `/healthz`, `/readyz`, `/api/v1/recommendations/*`, `/api/v1/catalog/*`
   - Runs worker-cached float32 vectorized recommendation & catalog scoring with independent CPU autoscaling.
3. `ai_social_app` (`ai-social-service`, port 8003):
   - `/healthz`, `/readyz`, `/api/v1/social/*`, `/api/v1/assistant/*`, `/api/v1/nlp/*`
   - Isolates ERFP-v1 social prediction, concierge RAG, and NLP queries so generative/multimodal latency
     never starves authentication or millisecond recommendation rails.
"""

from __future__ import annotations

import logging
import re
import time
import uuid
from typing import Literal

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
from backend.routers import health

logger = logging.getLogger("cineq_microservices")
_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
API_VERSION = "2026-12"

ServiceKind = Literal["auth-profile", "recsys", "ai-social"]


def create_service_app(service: ServiceKind) -> FastAPI:
    cfg = get_settings()
    is_dev = cfg.env in ("local", "test")

    titles = {
        "auth-profile": "CineQ Auth & Profile Microservice",
        "recsys": "CineQ Recommendations & Catalog Microservice",
        "ai-social": "CineQ AI Concierge & Social Prediction Microservice",
    }

    app = FastAPI(
        title=titles[service],
        version=cfg.app_version,
        debug=False,
        redirect_slashes=False,
        docs_url="/docs" if is_dev else None,
        redoc_url="/redoc" if is_dev else None,
        openapi_url="/openapi.json" if is_dev else None,
        lifespan=_lifespan,
    )
    app.add_middleware(RequestBodyLimitMiddleware)
    cors_origins = list(cfg.cors_origins) if cfg.cors_origins else list(DEFAULT_CORS_ORIGINS)

    @app.middleware("http")
    async def catch_unhandled_exceptions(request: Request, call_next):
        try:
            return await call_next(request)
        except Exception as exc:
            logger.error("[%s] Unhandled error: %s", service, type(exc).__name__)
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
        response.headers.setdefault("X-CineQ-Service", service)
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
            "X-Limit",
            "X-Offset",
            "X-Next-Offset",
            "Server-Timing",
            "X-Response-Time-Ms",
            "X-Cache",
        ],
        max_age=600,
    )

    @app.exception_handler(RequestValidationError)
    async def request_validation_error_handler(_request: Request, exc: RequestValidationError) -> JSONResponse:
        scrubbed = [
            {
                "type": str(err.get("type") or "value_error"),
                "loc": _sanitize_json(err.get("loc") or ()),
                "msg": str(err.get("msg") or "Invalid input."),
            }
            for err in exc.errors()
        ]
        return JSONResponse(status_code=422, content={"detail": scrubbed})

    @app.exception_handler(psycopg.Error)
    async def db_error_handler(_request: Request, exc: psycopg.Error) -> JSONResponse:
        logger.error("[%s] Database error (%s): %s", service, exc.sqlstate, type(exc).__name__)
        if exc.sqlstate == "23505":
            return JSONResponse(status_code=409, content={"detail": "Record conflicts with existing data."})
        if exc.sqlstate in ("23502", "23503", "23514", "22P02"):
            return JSONResponse(status_code=400, content={"detail": "Invalid reference or field constraint."})
        return JSONResponse(status_code=500, content={"detail": "Database operation failed."})

    @app.exception_handler(Exception)
    async def unhandled_error_handler(_request: Request, exc: Exception) -> JSONResponse:
        logger.error("[%s] Unhandled server error: %s", service, type(exc).__name__)
        return JSONResponse(status_code=500, content={"detail": "Internal server error."})

    app.include_router(health.router)

    if service == "auth-profile":
        from backend.routers import auth, events, profiles

        app.include_router(auth.router, prefix="/api/v1")
        app.include_router(profiles.router, prefix="/api/v1")
        app.include_router(events.router, prefix="/api/v1")
    elif service == "recsys":
        from backend.routers import catalog, recommendations

        app.include_router(recommendations.router, prefix="/api/v1")
        app.include_router(catalog.router, prefix="/api/v1")
    elif service == "ai-social":
        from backend.routers import assistant, nlp, social

        app.include_router(social.router, prefix="/api/v1")
        app.include_router(assistant.router, prefix="/api/v1")
        app.include_router(nlp.router, prefix="/api/v1")

    @app.get("/service-info", include_in_schema=False)
    def service_info() -> dict:
        return {"service": service, "version": cfg.app_version}

    return app


def get_auth_profile_app() -> FastAPI:
    return create_service_app("auth-profile")


def get_recsys_app() -> FastAPI:
    return create_service_app("recsys")


def get_ai_social_app() -> FastAPI:
    return create_service_app("ai-social")
