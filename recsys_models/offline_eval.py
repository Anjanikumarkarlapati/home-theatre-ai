"""Closed-loop offline evaluation of logged impressions and champion model selection.

Computes CTR, dwell-weighted engagement, and NDCG@K per ``model_version`` and ``surface``
from ``public.impressions`` rows, then decides whether to keep the current champion,
promote a challenger, or roll back to ``stage0-v1`` if offline metrics regress.
"""

from __future__ import annotations

import math
from collections import defaultdict
from typing import Any, Mapping, Sequence

__all__ = [
    "BASELINE_MODEL_VERSION",
    "DEFAULT_MIN_IMPRESSIONS",
    "compute_impression_metrics",
    "evaluate_and_select_champion",
]

BASELINE_MODEL_VERSION = "stage0-v1"
DEFAULT_MIN_IMPRESSIONS = 20


def _relevance_gain(imp: Mapping[str, Any]) -> float:
    """Graded relevance in [0, 1] from click + dwell time."""
    clicked = bool(imp.get("clicked", False))
    dwell_ms = max(0, int(imp.get("dwell_ms") or 0))
    if clicked:
        return 1.0
    if dwell_ms >= 4000:
        return 0.4
    if dwell_ms >= 1500:
        return 0.15
    return 0.0


def _ndcg_at_k(impressions: Sequence[Mapping[str, Any]], k: int = 10) -> float:
    """Compute position-based NDCG@K over a list of impressions."""
    if not impressions or k <= 0:
        return 0.0
    ordered = sorted(impressions, key=lambda r: int(r.get("position") or 0))[:k]
    dcg = 0.0
    gains: list[float] = []
    for rank_idx, row in enumerate(ordered):
        rel = _relevance_gain(row)
        gains.append(rel)
        if rel > 0.0:
            dcg += (2.0**rel - 1.0) / math.log2(rank_idx + 2.0)

    ideal_gains = sorted(gains, reverse=True)
    idcg = 0.0
    for rank_idx, rel in enumerate(ideal_gains):
        if rel > 0.0:
            idcg += (2.0**rel - 1.0) / math.log2(rank_idx + 2.0)
    if idcg <= 0.0:
        return 0.0
    return dcg / idcg


def compute_impression_metrics(
    impressions: Sequence[Mapping[str, Any]],
    *,
    k: int = 10,
) -> dict[str, dict[str, Any]]:
    """Aggregate CTR, dwell_rate, and mean NDCG@K per ``model_version``."""
    by_version: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    for row in impressions:
        mv = str(row.get("model_version") or BASELINE_MODEL_VERSION).strip() or BASELINE_MODEL_VERSION
        by_version[mv].append(row)

    results: dict[str, dict[str, Any]] = {}
    for version, rows in by_version.items():
        total = len(rows)
        clicks = sum(1 for r in rows if bool(r.get("clicked", False)))
        dwell_engaged = sum(1 for r in rows if int(r.get("dwell_ms") or 0) >= 1500)

        # Group by (profile_id, surface) to evaluate per-list NDCG@K cleanly
        by_list: dict[tuple[str, str], list[Mapping[str, Any]]] = defaultdict(list)
        surfaces: dict[str, dict[str, int]] = defaultdict(lambda: {"impressions": 0, "clicks": 0})
        for r in rows:
            pid = str(r.get("profile_id") or "primary")
            surf = str(r.get("surface") or "home")
            by_list[(pid, surf)].append(r)
            surfaces[surf]["impressions"] += 1
            if bool(r.get("clicked", False)):
                surfaces[surf]["clicks"] += 1

        ndcg_scores = [_ndcg_at_k(group, k=k) for group in by_list.values()]
        mean_ndcg = sum(ndcg_scores) / len(ndcg_scores) if ndcg_scores else 0.0
        ctr = clicks / total if total > 0 else 0.0
        dwell_rate = dwell_engaged / total if total > 0 else 0.0

        results[version] = {
            "model_version": version,
            "impressions": total,
            "clicks": clicks,
            "ctr": round(ctr, 5),
            "dwell_rate": round(dwell_rate, 5),
            "ndcg_at_10": round(mean_ndcg, 5),
            "surfaces": {
                s: {
                    "impressions": d["impressions"],
                    "clicks": d["clicks"],
                    "ctr": round(d["clicks"] / d["impressions"], 5) if d["impressions"] else 0.0,
                }
                for s, d in surfaces.items()
            },
        }
    return results


def evaluate_and_select_champion(
    metrics_by_version: Mapping[str, Mapping[str, Any]],
    *,
    current_champion: str = "recsys-v2-multi",
    baseline_version: str = BASELINE_MODEL_VERSION,
    min_impressions: int = DEFAULT_MIN_IMPRESSIONS,
    rollback_drop_tolerance: float = 0.05,
    promotion_margin: float = 0.02,
) -> dict[str, Any]:
    """Compare model versions using offline CTR & NDCG@10 and decide keep / promote / rollback.

    Composite score = 0.65 * ndcg_at_10 + 0.35 * ctr.
    - Rolls back to ``baseline_version`` if ``current_champion`` has >= ``min_impressions``
      and underperforms ``baseline_version`` by more than ``rollback_drop_tolerance``.
    - Promotes the best challenger if it has >= ``min_impressions`` and beats the champion
      by at least ``promotion_margin``.
    """

    def _composite(m: Mapping[str, Any]) -> float:
        return 0.65 * float(m.get("ndcg_at_10") or 0.0) + 0.35 * float(m.get("ctr") or 0.0)

    champ_metrics = metrics_by_version.get(current_champion)
    base_metrics = metrics_by_version.get(baseline_version)

    # 1. Check rollback condition: champion regressed materially below baseline
    if (
        current_champion != baseline_version
        and champ_metrics is not None
        and base_metrics is not None
        and int(champ_metrics.get("impressions") or 0) >= min_impressions
        and int(base_metrics.get("impressions") or 0) >= min_impressions
    ):
        champ_score = _composite(champ_metrics)
        base_score = _composite(base_metrics)
        if champ_score + rollback_drop_tolerance < base_score:
            return {
                "action": "rollback",
                "previous_champion": current_champion,
                "selected_champion": baseline_version,
                "reason": (
                    f"{current_champion} regressed below {baseline_version} "
                    f"(score {champ_score:.4f} < {base_score:.4f})."
                ),
            }

    # 2. Check challenger promotion (hold if champion metrics are missing or below sample floor)
    if champ_metrics is None or int(champ_metrics.get("impressions") or 0) < min_impressions:
        return {
            "action": "keep",
            "previous_champion": current_champion,
            "selected_champion": current_champion,
            "reason": (
                f"Holding {current_champion}: insufficient champion impressions for comparison."
            ),
        }

    champ_score = _composite(champ_metrics)
    best_challenger: str | None = None
    best_challenger_score = champ_score

    for version, m in metrics_by_version.items():
        if version == current_champion:
            continue
        if int(m.get("impressions") or 0) < min_impressions:
            continue
        sc = _composite(m)
        if sc >= champ_score + promotion_margin and sc > best_challenger_score:
            best_challenger = version
            best_challenger_score = sc

    if best_challenger is not None:
        return {
            "action": "promote",
            "previous_champion": current_champion,
            "selected_champion": best_challenger,
            "reason": (
                f"Promoted {best_challenger} over {current_champion} "
                f"(score {best_challenger_score:.4f} vs {champ_score:.4f})."
            ),
        }

    return {
        "action": "keep",
        "previous_champion": current_champion,
        "selected_champion": current_champion,
        "reason": f"Retaining champion {current_champion}.",
    }
