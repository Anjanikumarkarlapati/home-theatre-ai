"""Shared HTTP middleware and security helpers for FastAPI monolith and microservices.

Kept free of router and ML imports so lightweight services (e.g. auth-profile)
do not pull in numpy/recsys modules at startup.
"""

from __future__ import annotations

import math
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import JSONResponse

from backend.db import close_pool

_MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024  # 4 MiB (covers max 500-event batch at 4 KiB/event)

_SECURITY_ERROR_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
}


class _RequestBodyTooLarge(Exception):
    pass


class RequestBodyLimitMiddleware:
    """Enforce the request body limit while receiving, including chunked requests."""

    def __init__(self, app, max_bytes: int = _MAX_REQUEST_BODY_BYTES):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        # Reject invalid/negative Content-Length (400) or oversized payloads (413) before buffering.
        for raw_key, raw_val in scope.get("headers") or ():
            if raw_key.lower() == b"content-length":
                try:
                    cl = int(raw_val.decode("ascii").strip())
                except (UnicodeDecodeError, ValueError):
                    response = JSONResponse(
                        status_code=400,
                        content={"detail": "Invalid Content-Length header."},
                        headers=dict(_SECURITY_ERROR_HEADERS),
                    )
                    await response(scope, receive, send)
                    return
                if cl < 0:
                    response = JSONResponse(
                        status_code=400,
                        content={"detail": "Negative Content-Length header is not allowed."},
                        headers=dict(_SECURITY_ERROR_HEADERS),
                    )
                    await response(scope, receive, send)
                    return
                if cl > self.max_bytes:
                    response = JSONResponse(
                        status_code=413,
                        content={"detail": "Request payload is too large."},
                        headers=dict(_SECURITY_ERROR_HEADERS),
                    )
                    await response(scope, receive, send)
                    return
                break

        received = 0

        async def bounded_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise _RequestBodyTooLarge
            return message

        try:
            await self.app(scope, bounded_receive, send)
        except _RequestBodyTooLarge:
            response = JSONResponse(
                status_code=413,
                content={"detail": "Request payload is too large."},
                headers=dict(_SECURITY_ERROR_HEADERS),
            )
            await response(scope, receive, send)


def _sanitize_json(value: object) -> object:
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, dict):
        return {k: _sanitize_json(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_sanitize_json(v) for v in value]
    if isinstance(value, Exception):
        return str(value)
    return value


def _append_vary_origin(headers) -> None:
    existing = headers.get("Vary")
    if not existing:
        headers["Vary"] = "Origin"
        return
    parts = [p.strip() for p in existing.split(",") if p.strip()]
    if not any(p.lower() == "origin" for p in parts):
        parts.append("Origin")
        headers["Vary"] = ", ".join(parts)


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    try:
        yield
    finally:
        close_pool()
