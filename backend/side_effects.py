"""Fresh-connection FastAPI BackgroundTasks side-effect helpers.

FastAPI executes BackgroundTasks after request ``yield`` dependencies close. Every
helper here accepts primitives only and opens its own DB connection rather than
reusing ``Depends(get_conn)``. Never logs DSNs, raw SQL, or credentials.
"""

from __future__ import annotations

import logging
from typing import Any

import psycopg
from psycopg.rows import dict_row

from backend.recsys_runtime import persist_precomputed_surface

logger = logging.getLogger("home_theatre_api.side_effects")

__all__ = ["persist_recommendations_async"]


def persist_recommendations_async(
    database_url: str,
    profile_id: str,
    items: list[dict[str, Any]],
    model_version: str,
    replace_existing: bool = True,
    surface: str = "home",
) -> None:
    """Persist ranked recommendations on a fresh Neon connection after response teardown."""
    if not database_url or not profile_id:
        return
    try:
        with psycopg.connect(
            database_url,
            row_factory=dict_row,
            prepare_threshold=None,
            connect_timeout=10,
        ) as bg_conn:
            with bg_conn.cursor() as cur:
                persist_precomputed_surface(
                    cur,
                    profile_id,
                    items,
                    model_version,
                    surface=surface,
                    replace_existing=replace_existing,
                )
            bg_conn.commit()
    except psycopg.Error as exc:
        logger.warning(
            "Background recommendation persistence failed (%s): %s",
            exc.sqlstate or "unknown",
            type(exc).__name__,
        )
    except Exception as exc:
        logger.warning(
            "Background recommendation persistence error: %s",
            type(exc).__name__,
        )
