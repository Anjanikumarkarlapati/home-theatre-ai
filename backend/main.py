"""FastAPI entry point for Home Theatre AI (Neon Lakebase Postgres 17 backend)."""

from __future__ import annotations

import hmac
import logging

import psycopg
from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from backend.config import get_settings
from backend.routers import catalog, events, health, profiles, recommendations

logger = logging.getLogger("home_theatre_api")
_bearer = HTTPBearer(auto_error=False)


def require_api_token(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> None:
    """Enforce Bearer token auth on /api/v1/* whenever HT_API_TOKEN is configured."""
    expected = get_settings().api_token
    if not expected:
        return  # Local-dev mode (explicitly logged at startup).
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing bearer token.",
        )
    if not hmac.compare_digest(credentials.credentials, expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid bearer token.",
        )


def create_app() -> FastAPI:
    cfg = get_settings()
    if not cfg.api_token:
        logger.warning("HT_API_TOKEN is not set; /api/v1 routes are running in local-dev unauthenticated mode.")

    app = FastAPI(
        title=cfg.app_title,
        version=cfg.app_version,
        description="Netflix-style multi-profile API backed exclusively by Neon Lakebase Postgres 17.",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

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
    api_deps = [Depends(require_api_token)]
    app.include_router(profiles.router, prefix="/api/v1", dependencies=api_deps)
    app.include_router(recommendations.router, prefix="/api/v1", dependencies=api_deps)
    app.include_router(events.router, prefix="/api/v1", dependencies=api_deps)
    app.include_router(catalog.router, prefix="/api/v1", dependencies=api_deps)
    return app


app = create_app()
