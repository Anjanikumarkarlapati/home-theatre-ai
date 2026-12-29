"""Safe JSONB persistence and validation for ``public.profile_model_state``.

Strictly zero ``pickle``, ``eval``, or arbitrary object deserialization: only finite
JSON numeric arrays matching expected version and matrix dimensions are accepted.
"""

from __future__ import annotations

import logging
import math
from typing import Any, Mapping

from psycopg.types.json import Jsonb

logger = logging.getLogger("home_theatre_api.state_store")

MODEL_VERSION = "recsys-v2-multi"
MAX_BANDIT_DIM = 512

__all__ = [
    "MODEL_VERSION",
    "MAX_BANDIT_DIM",
    "validate_model_state",
    "load_model_state",
    "save_model_state",
]


def _is_finite_number(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return math.isfinite(float(value))


def _validate_vector(raw: Any) -> list[float] | None:
    if not isinstance(raw, list):
        return None
    out: list[float] = []
    for elem in raw:
        if not _is_finite_number(elem):
            return None
        out.append(float(elem))
    return out


def _validate_matrix(raw: Any) -> list[list[float]] | None:
    if not isinstance(raw, list):
        return None
    if not raw:
        return []
    dim = len(raw)
    if dim > MAX_BANDIT_DIM:
        return None
    out: list[list[float]] = []
    for row in raw:
        if not isinstance(row, list) or len(row) != dim:
            return None
        validated_row: list[float] = []
        for elem in row:
            if not _is_finite_number(elem):
                return None
            validated_row.append(float(elem))
        out.append(validated_row)
    return out


def validate_model_state(
    payload: Mapping[str, Any] | None,
    *,
    expected_version: str = MODEL_VERSION,
) -> dict[str, Any] | None:
    """Validate version, finite floats, and matrix shapes of cached model state.

    Returns a normalized dict on success or ``None`` on corruption/mismatch.
    """
    if not isinstance(payload, Mapping):
        return None

    version = str(payload.get("model_version") or "").strip()
    if not version or (expected_version and version != expected_version):
        return None

    ridge_w = _validate_vector(payload.get("ridge_w"))
    linucb_b = _validate_vector(payload.get("linucb_b"))
    linucb_a = _validate_matrix(payload.get("linucb_a"))
    if ridge_w is None or linucb_b is None or linucb_a is None:
        return None

    dim_a = len(linucb_a)
    dim_b = len(linucb_b)
    dim_w = len(ridge_w)

    if dim_a != dim_b:
        return None
    if dim_a > MAX_BANDIT_DIM:
        return None
    if dim_w != 0 and dim_a != 0 and dim_w != dim_a:
        return None
    if dim_w > MAX_BANDIT_DIM:
        return None

    event_count_raw = payload.get("event_count")
    event_count = (
        int(event_count_raw)
        if isinstance(event_count_raw, (int, float))
        and not isinstance(event_count_raw, bool)
        and math.isfinite(float(event_count_raw))
        and int(event_count_raw) >= 0
        else 0
    )
    state_meta = payload.get("state_meta") if isinstance(payload.get("state_meta"), dict) else {}

    return {
        "model_version": version,
        "ridge_w": ridge_w,
        "linucb_a": linucb_a,
        "linucb_b": linucb_b,
        "event_count": event_count,
        "state_meta": dict(state_meta),
    }


def _row_to_mapping(row: Any) -> dict[str, Any] | None:
    if row is None:
        return None
    if isinstance(row, Mapping):
        return dict(row)
    try:
        if len(row) >= 7:
            return {
                "model_version": row[0],
                "ridge_w": row[1],
                "linucb_a": row[2],
                "linucb_b": row[3],
                "event_count": row[4],
                "state_meta": row[5],
                "updated_at": row[6],
            }
        return {
            "model_version": row[0],
            "ridge_w": row[1],
            "linucb_a": row[2],
            "linucb_b": row[3],
            "updated_at": row[4] if len(row) > 4 else None,
        }
    except (IndexError, TypeError):
        return None


def load_model_state(
    cur: Any,
    profile_id: str,
    expected_version: str = MODEL_VERSION,
) -> dict[str, Any] | None:
    """Safely load and validate ``profile_model_state`` JSONB row for hot-path scoring."""
    savepoint_open = False
    row: Any = None
    try:
        cur.execute("SAVEPOINT sp_profile_model_state")
        savepoint_open = True
        cur.execute(
            """
            SELECT model_version, ridge_w, linucb_a, linucb_b, event_count, state_meta, updated_at
            FROM public.profile_model_state
            WHERE profile_id = %s
            """,
            (profile_id,),
        )
        row = cur.fetchone()
        cur.execute("RELEASE SAVEPOINT sp_profile_model_state")
        savepoint_open = False
    except Exception:
        if savepoint_open:
            try:
                cur.execute("ROLLBACK TO SAVEPOINT sp_profile_model_state")
                cur.execute("RELEASE SAVEPOINT sp_profile_model_state")
            except Exception:
                pass
            savepoint_open = False
        # Backward-compatible select for base schema without event_count/state_meta columns
        try:
            cur.execute("SAVEPOINT sp_profile_model_state_legacy")
            savepoint_open = True
            cur.execute(
                """
                SELECT model_version, ridge_w, linucb_a, linucb_b, updated_at
                FROM public.profile_model_state
                WHERE profile_id = %s
                """,
                (profile_id,),
            )
            row = cur.fetchone()
            cur.execute("RELEASE SAVEPOINT sp_profile_model_state_legacy")
            savepoint_open = False
        except Exception as exc:
            logger.warning("Skipping profile_model_state load: %s", type(exc).__name__)
            if savepoint_open:
                try:
                    cur.execute("ROLLBACK TO SAVEPOINT sp_profile_model_state_legacy")
                    cur.execute("RELEASE SAVEPOINT sp_profile_model_state_legacy")
                except Exception:
                    pass
            return None

    mapped = _row_to_mapping(row)
    if mapped is None:
        return None
    return validate_model_state(mapped, expected_version=expected_version)


def save_model_state(
    cur: Any,
    profile_id: str,
    state: Mapping[str, Any],
    model_version: str = MODEL_VERSION,
) -> None:
    """Persist validated finite JSONB bandit weights via parameterized upsert (zero pickle)."""
    payload = dict(state)
    payload["model_version"] = model_version
    validated = validate_model_state(payload, expected_version=model_version)
    if validated is None:
        raise ValueError("Invalid or non-finite profile_model_state payload.")

    ridge_w = Jsonb(validated["ridge_w"])
    linucb_a = Jsonb(validated["linucb_a"])
    linucb_b = Jsonb(validated["linucb_b"])
    event_count = validated["event_count"]
    state_meta = Jsonb(validated["state_meta"])

    savepoint_open = False
    try:
        cur.execute("SAVEPOINT sp_save_model_state")
        savepoint_open = True
        cur.execute(
            """
            INSERT INTO public.profile_model_state (
              profile_id, model_version, ridge_w, linucb_a, linucb_b,
              event_count, state_meta, trained_at, updated_at
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, now(), now())
            ON CONFLICT (profile_id) DO UPDATE
            SET model_version = EXCLUDED.model_version,
                ridge_w = EXCLUDED.ridge_w,
                linucb_a = EXCLUDED.linucb_a,
                linucb_b = EXCLUDED.linucb_b,
                event_count = EXCLUDED.event_count,
                state_meta = EXCLUDED.state_meta,
                trained_at = now(),
                updated_at = now()
            """,
            (profile_id, model_version[:40], ridge_w, linucb_a, linucb_b, event_count, state_meta),
        )
        cur.execute("RELEASE SAVEPOINT sp_save_model_state")
        savepoint_open = False
    except Exception:
        if savepoint_open:
            try:
                cur.execute("ROLLBACK TO SAVEPOINT sp_save_model_state")
                cur.execute("RELEASE SAVEPOINT sp_save_model_state")
            except Exception:
                pass
        # Backward-compatible upsert for base schema without event_count/state_meta/trained_at
        cur.execute(
            """
            INSERT INTO public.profile_model_state (
              profile_id, model_version, ridge_w, linucb_a, linucb_b, updated_at
            )
            VALUES (%s, %s, %s, %s, %s, now())
            ON CONFLICT (profile_id) DO UPDATE
            SET model_version = EXCLUDED.model_version,
                ridge_w = EXCLUDED.ridge_w,
                linucb_a = EXCLUDED.linucb_a,
                linucb_b = EXCLUDED.linucb_b,
                updated_at = now()
            """,
            (profile_id, model_version[:40], ridge_w, linucb_a, linucb_b),
        )
