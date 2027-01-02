"""Non-circular expanding-window temporal CV and Stage 1 GBDT promotion gate.

Never reports synthetic self-grading as real user accuracy: empty or unlogged event
histories are explicitly tagged ``mode = "fixture_only"``.
"""

from __future__ import annotations

import json
import math
from collections import Counter
from typing import Any, Callable

from datetime import datetime, timezone

try:
    from scipy.stats import spearmanr  # type: ignore[import-not-found]
except Exception:  # pragma: no cover - optional dependency
    spearmanr = None


def _parse_event_ts(raw: Any) -> int:
    try:
        from recsys_models._features import parse_ts
        return int(parse_ts(raw))
    except Exception:
        if isinstance(raw, (int, float)):
            return int(raw)
        if isinstance(raw, str) and raw.strip():
            s = raw.strip()
            if s.isdigit():
                return int(s)
            try:
                dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                return int(dt.timestamp())
            except ValueError:
                return 0
        return 0


def _genre_dist(items: list[dict[str, Any]]) -> dict[str, float]:
    counts: Counter[str] = Counter()
    for m in items:
        for g in (m.get("genres") or []):
            counts[str(g).lower()] += 1
    total = sum(counts.values())
    if total <= 0:
        return {}
    return {k: v / total for k, v in counts.items()}


def _kl_divergence(p: dict[str, float], q: dict[str, float], eps: float = 1e-4) -> float:
    keys = set(p) | set(q)
    if not keys:
        return 0.0
    kl = 0.0
    for k in keys:
        pk = max(eps, p.get(k, 0.0))
        qk = max(eps, q.get(k, 0.0))
        kl += pk * math.log(pk / qk)
    return float(max(0.0, kl))


def _ild(top_items: list[dict[str, Any]]) -> float:
    if len(top_items) < 2:
        return 0.0
    pairs = 0
    total_dist = 0.0
    for i in range(len(top_items)):
        gi = {str(g).lower() for g in (top_items[i].get("genres") or [])}
        for j in range(i + 1, len(top_items)):
            gj = {str(g).lower() for g in (top_items[j].get("genres") or [])}
            jacc = (len(gi & gj) / len(gi | gj)) if (gi and gj) else 0.0
            total_dist += 1.0 - jacc
            pairs += 1
    return float(total_dist / max(1, pairs))


def _compute_ece(probs: list[float], labels: list[float], n_bins: int = 5) -> float:
    """Expected Calibration Error (F-ECE) across equal-width probability bins."""
    if not probs or len(probs) != len(labels):
        return 0.0
    total = len(probs)
    ece = 0.0
    for b in range(n_bins):
        lo = b / n_bins
        hi = (b + 1) / n_bins
        idxs = [
            i for i, p in enumerate(probs)
            if (lo <= p <= hi if b == n_bins - 1 else lo <= p < hi)
        ]
        if not idxs:
            continue
        avg_p = sum(probs[i] for i in idxs) / len(idxs)
        avg_y = sum(labels[i] for i in idxs) / len(idxs)
        ece += (len(idxs) / total) * abs(avg_p - avg_y)
    return float(max(0.0, ece))


def hit_rate_at_k(ranked_ids: list[int], relevant_ids: set[int], k: int = 10) -> float:
    """Binary HitRate@K: 1.0 if any relevant item appears in ranked_ids[:k], else 0.0."""
    if not relevant_ids or k <= 0:
        return 0.0
    return 1.0 if any(mid in relevant_ids for mid in ranked_ids[:k]) else 0.0


def novelty_at_k(top_k_items: list[dict[str, Any]], catalog_items: list[dict[str, Any]]) -> float:
    """Mean self-information novelty (-log2 p(item)) normalized into [0, 1] over catalog popularity."""
    if not top_k_items or not catalog_items:
        return 0.0
    max_votes = max((float(m.get("vote_count") or m.get("votes") or 1.0) for m in catalog_items), default=1.0)
    denom = math.log1p(max(1.0, max_votes))
    if denom <= 0:
        return 0.0
    vals = []
    for item in top_k_items:
        v = max(0.0, float(item.get("vote_count") or item.get("votes") or 0.0))
        vals.append(max(0.0, min(1.0, 1.0 - math.log1p(v) / denom)))
    return float(round(sum(vals) / len(vals), 4))


def feature_ece_at_k(probs: list[float], labels: list[float], n_bins: int = 5) -> float:
    """Public Feature/Expected Calibration Error (F-ECE@K) wrapper."""
    return round(_compute_ece(probs, labels, n_bins=n_bins), 4)


def temporal_cv(
    events: list[dict[str, Any]],
    catalog_items: list[dict[str, Any]],
    scorer_fn: Callable[[list[dict[str, Any]], list[dict[str, Any]]], dict[int, float]],
    *,
    min_train: int = 5,
    k: int = 10,
) -> dict[str, Any]:
    """Expanding-window chronological CV; future events never enter training history."""
    ordered = sorted(
        [
            e
            for e in events
            if (e.get("itemId") or e.get("tmdb_id"))
            and (e.get("ts") is not None or e.get("created_at") is not None)
        ],
        key=lambda e: _parse_event_ts(e.get("ts") if e.get("ts") is not None else e.get("created_at")),
    )
    if len(ordered) <= min_train or not catalog_items:
        return {
            "mode": "fixture_only",
            "evaluated_steps": 0,
            "ndcg_at_k": 0.0,
            "hit_rate_at_k": 0.0,
            "rating_mae": 0.0,
            "rating_spearman": 0.0,
            "calibration_kl": 0.0,
            "calibration_ece": 0.0,
            "slice_ece": {},
            "ild": 0.0,
            "novelty_at_k": 0.0,
            "catalog_coverage": 0.0,
            "pop_lift": 0.0,
        }

    item_by_id = {int(m["id"]): m for m in catalog_items if m.get("id")}
    def _item_pop(m: dict[str, Any]) -> float:
        raw_p = float(m.get("popularity") or 0.0)
        if raw_p > 0.0:
            return raw_p
        return math.log1p(max(0.0, float(m.get("vote_count") or m.get("votes") or 0.0)))

    cat_mean_pop = sum(_item_pop(m) for m in catalog_items) / len(catalog_items)

    ndcgs: list[float] = []
    disc_ndcgs: list[float] = []
    mrrs: list[float] = []
    hits: list[float] = []
    novelties: list[float] = []
    y_true: list[float] = []
    y_pred: list[float] = []
    ece_probs: list[float] = []
    ece_labels: list[float] = []
    briers: list[float] = []
    slice_ece_data: dict[str, tuple[list[float], list[float]]] = {}
    kls: list[float] = []
    ilds: list[float] = []
    pops: list[float] = []
    recommended_ids: set[int] = set()

    for idx in range(min_train, len(ordered)):
        train_ev = ordered[:idx]
        target = ordered[idx]
        tid = int(target.get("itemId") or target.get("tmdb_id") or 0)
        if tid not in item_by_id:
            continue

        scores = scorer_fn(train_ev, catalog_items)
        # Exclude already-seen training items from top-k ranking (keeping tid eligible if repeat-rated)
        train_seen_ids_strict = {
            int(e.get("itemId") or e.get("tmdb_id") or 0)
            for e in train_ev
            if int(e.get("itemId") or e.get("tmdb_id") or 0) > 0
        }
        train_seen_ids = set(train_seen_ids_strict)
        is_repeat = tid in train_seen_ids_strict
        train_seen_ids.discard(tid)
        eligible_items = [m for m in catalog_items if int(m["id"]) not in train_seen_ids] or catalog_items
        ranked = sorted(eligible_items, key=lambda m: -float(scores.get(int(m["id"]), -1e9)))
        top_k = ranked[:k]
        top_ids = [int(m["id"]) for m in top_k]
        recommended_ids.update(top_ids)

        ttype = target.get("type") or target.get("event_type")
        is_pos = (
            ttype in ("like", "watch", "watchlist_add")
            or (ttype == "rate" and float(target.get("value") or 0.0) >= 4.0)
        )
        raw_pred = float(scores.get(tid, 0.0))
        prob_pred = min(1.0, max(0.0, raw_pred)) if 0.0 <= raw_pred <= 1.0 else (1.0 / (1.0 + math.exp(-max(-10.0, min(10.0, raw_pred)))))
        label_f = 1.0 if is_pos else 0.0
        ece_probs.append(prob_pred)
        ece_labels.append(label_f)
        briers.append((prob_pred - label_f) ** 2)
        lang_slice = str(item_by_id[tid].get("lang_code") or item_by_id[tid].get("original_language") or "other").lower()
        sp, sl = slice_ece_data.setdefault(lang_slice, ([], []))
        sp.append(prob_pred)
        sl.append(label_f)

        if is_pos:
            if tid in top_ids:
                rank_pos = top_ids.index(tid) + 1
                step_ndcg = 1.0 / math.log2(rank_pos + 1.0)
                ndcgs.append(step_ndcg)
                mrrs.append(1.0 / rank_pos)
                hits.append(1.0)
                if not is_repeat:
                    disc_ndcgs.append(step_ndcg)
            else:
                ndcgs.append(0.0)
                mrrs.append(0.0)
                hits.append(0.0)
                if not is_repeat:
                    disc_ndcgs.append(0.0)

        if ttype == "rate" and target.get("value") is not None:
            y_true.append(float(target["value"]))
            y_pred.append(raw_pred)

        train_pos_items = [
            item_by_id[int(e.get("itemId") or e.get("tmdb_id") or 0)]
            for e in train_ev
            if int(e.get("itemId") or e.get("tmdb_id") or 0) in item_by_id
            and (
                (e.get("type") or e.get("event_type")) in ("like", "watch")
                or ((e.get("type") or e.get("event_type")) == "rate" and float(e.get("value") or 0.0) >= 4.0)
            )
        ]
        kls.append(_kl_divergence(_genre_dist(train_pos_items), _genre_dist(top_k)))
        ilds.append(_ild(top_k))
        novelties.append(novelty_at_k(top_k, catalog_items))
        if top_k:
            pops.append(sum(_item_pop(m) for m in top_k) / len(top_k))

    # Per-row safe conversion onto the 1..5 star scale before computing MAE
    if y_true:
        star_mode = any(t > 1.0 for t in y_true)
        preds_on_star_scale = []
        for p in y_pred:
            if not star_mode:
                preds_on_star_scale.append(p)
            elif 0.0 <= p <= 1.0:
                preds_on_star_scale.append(1.0 + 4.0 * p)
            elif 1.0 < p <= 5.0:
                preds_on_star_scale.append(p)
            else:
                sig = 1.0 / (1.0 + math.exp(-max(-10.0, min(10.0, p))))
                preds_on_star_scale.append(1.0 + 4.0 * sig)
        mae = sum(abs(a - b) for a, b in zip(y_true, preds_on_star_scale)) / len(y_true)
    else:
        mae = 0.0

    sp_corr = 0.0
    if spearmanr is not None and len(y_true) >= 3 and len(set(y_true)) > 1 and len(set(y_pred)) > 1:
        corr_val = spearmanr(y_true, y_pred).statistic
        sp_corr = 0.0 if math.isnan(corr_val) else float(corr_val)

    slice_ece = {
        lg: round(_compute_ece(ps, ls), 4)
        for lg, (ps, ls) in sorted(slice_ece_data.items())
        if ps
    }
    mean_pop = (sum(pops) / len(pops)) if pops else cat_mean_pop
    return {
        "mode": "real",
        "evaluated_steps": len(kls),
        "ndcg_at_k": round(sum(ndcgs) / len(ndcgs), 4) if ndcgs else 0.0,
        "discovery_ndcg_at_k": round(sum(disc_ndcgs) / len(disc_ndcgs), 4) if disc_ndcgs else 0.0,
        "mrr_at_k": round(sum(mrrs) / len(mrrs), 4) if mrrs else 0.0,
        "hit_rate_at_k": round(sum(hits) / len(hits), 4) if hits else 0.0,
        "novelty_at_k": round(sum(novelties) / len(novelties), 4) if novelties else 0.0,
        "rating_mae": round(mae, 4),
        "rating_spearman": round(sp_corr, 4),
        "calibration_kl": round(sum(kls) / len(kls), 4) if kls else 0.0,
        "calibration_ece": round(_compute_ece(ece_probs, ece_labels), 4),
        "brier_score": round(sum(briers) / len(briers), 4) if briers else 0.0,
        "slice_ece": slice_ece,
        "ild": round(sum(ilds) / len(ilds), 4) if ilds else 0.0,
        "catalog_coverage": round(len(recommended_ids) / max(1, len(catalog_items)), 4),
        "pop_lift": round(mean_pop - cat_mean_pop, 4),
    }


def stage1_gate_ready(
    events: list[dict[str, Any]],
    impressions: list[dict[str, Any]],
    *,
    candidate_metrics: dict[str, float] | None = None,
    baseline_metrics: dict[str, float] | None = None,
    min_labeled_rows: int = 500,
    min_negatives: int = 50,
    max_regression: float = 0.02,
) -> tuple[bool, dict[str, Any]]:
    """Gate promotion of shadow Stage 1 LightGBM/CatBoost/Calibrated heads over Stage 0 linear+LinUCB."""
    imp_count = len(impressions)
    neg_count = sum(
        1
        for e in events
        if (e.get("type") or e.get("event_type")) in ("ignore", "skip", "dismiss", "dislike")
        or ((e.get("type") or e.get("event_type")) == "rate" and float(e.get("value") or 0.0) <= 2.0)
    ) + sum(1 for imp in impressions if imp.get("clicked") is False and imp.get("skipped") is True)

    summary = {"impressions": imp_count, "negatives": neg_count, "events": len(events)}
    if imp_count < min_labeled_rows:
        return False, {**summary, "reason": "insufficient_impressions"}
    if neg_count < min_negatives:
        return False, {**summary, "reason": "insufficient_negatives"}
    if not candidate_metrics or not baseline_metrics:
        return False, {**summary, "reason": "missing_shadow_metrics"}

    if candidate_metrics.get("ndcg_at_k", 0.0) <= baseline_metrics.get("ndcg_at_k", 0.0):
        return False, {**summary, "reason": "ndcg_not_improved"}
    if candidate_metrics.get("calibration_kl", 0.0) > baseline_metrics.get("calibration_kl", 0.0) + max_regression:
        return False, {**summary, "reason": "calibration_regression"}
    if candidate_metrics.get("ild", 0.0) < baseline_metrics.get("ild", 0.0) - max_regression:
        return False, {**summary, "reason": "ild_regression"}
    return True, {**summary, "reason": "ready_for_promotion"}


if __name__ == "__main__":
    print(json.dumps({"mode": "fixture_only", "note": "Pass exported user_events + impressions to run real temporal CV"}, indent=2))
