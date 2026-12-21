"""FastAPI entry point for Home Theatre AI (Neon Lakebase Postgres 17 backend)."""

from __future__ import annotations

import logging

import psycopg
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from backend.config import get_settings
from backend.routers import assistant, auth, catalog, events, health, profiles, recommendations

logger = logging.getLogger("home_theatre_api")


def create_app() -> FastAPI:
    cfg = get_settings()
    if cfg.env == "local":
        logger.info("Starting Home Theatre AI API in local mode (cookie_secure=%s).", cfg.cookie_secure)

    is_dev = cfg.env in ("local", "test")
    app = FastAPI(
        title=cfg.app_title,
        version=cfg.app_version,
        description="Netflix-style multi-profile API backed exclusively by Neon Lakebase Postgres 17.",
        docs_url="/docs" if is_dev else None,
        redoc_url="/redoc" if is_dev else None,
        openapi_url="/openapi.json" if is_dev else None,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Requested-With"],
    )

    @app.middleware("http")
    async def add_security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("Permissions-Policy", "camera=(), geolocation=()")
        if request.url.path.startswith("/api/v1/auth") or request.url.path.endswith("/export"):
            response.headers["Cache-Control"] = "no-store"
        if cfg.cookie_secure:
            response.headers.setdefault(
                "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
            )
        return response

    @app.exception_handler(psycopg.Error)
    async def db_error_handler(_request: Request, exc: psycopg.Error) -> JSONResponse:
        # Never expose raw SQL, DSNs, or stack traces to clients.
        logger.error("Database error (%s): %s", exc.sqlstate, type(exc).__name__)
        if exc.sqlstate == "23505":
            return JSONResponse(status_code=409, content={"detail": "Record conflicts with existing data."})
        if exc.sqlstate in ("23503", "23514"):
            return JSONResponse(status_code=400, content={"detail": "Invalid reference or field constraint."})
        return JSONResponse(status_code=500, content={"detail": "Database operation failed."})

    app.include_router(health.router)
    app.include_router(auth.router, prefix="/api/v1")
    app.include_router(profiles.router, prefix="/api/v1")
    app.include_router(recommendations.router, prefix="/api/v1")
    app.include_router(events.router, prefix="/api/v1")
    app.include_router(catalog.router, prefix="/api/v1")
    app.include_router(assistant.router, prefix="/api/v1")
    return app


app = create_app()
