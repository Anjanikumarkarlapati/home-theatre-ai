"""Canonical RecSys & telemetry contract loader shared across Python modules."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

_DEFAULT_CONTRACT_PATH = Path(__file__).resolve().parent / "shared" / "recsys_contract.json"


def load_contract(path: Path | None = None) -> dict[str, Any]:
    """Load and return the canonical cross-language RecSys contract."""
    target = Path(path) if path is not None else _DEFAULT_CONTRACT_PATH
    with target.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict):
        raise ValueError(f"Expected JSON object in {target}")
    return data


CONTRACT: dict[str, Any] = load_contract()

__all__ = ["CONTRACT", "load_contract"]
