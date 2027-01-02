"""GBDT Meta-Ranker stacking 12 heterogeneous ranking signals + LinUCB bandit scorer.

Uses ``xgboost.XGBRegressor`` when ``xgboost`` is installed, seamlessly falling back to
``sklearn.ensemble.HistGradientBoostingRegressor`` (and ``Ridge`` on tiny degenerate splits).
Enforces an honest cold-start gate: when a profile has ``< 15`` labeled events, falls back
cleanly to the weighted Stage 0 hybrid blend so cold-start never degrades.
"""

from __future__ import annotations

import math
from typing import Any, Mapping

import numpy as np
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import LogisticRegression, Ridge

try:
    import xgboost as xgb  # type: ignore[import-not-found]
except Exception:  # pragma: no cover - optional dependency
    xgb = None

from recsys_eval import stage1_gate_ready

from ._features import parse_ts

__all__ = [
    "FEATURE_NAMES",
    "STAGE0_WEIGHTS",
    "MIN_GBDT_EVENTS",
    "LinUCBScorer",
    "GBDTMetaRanker",
    "CalibratedActionHeads",
]

FEATURE_NAMES: tuple[str, ...] = (
    "dense_sim",
    "ncf_score",
    "lstm_score",
    "sasrec_score",
    "gan_margin",
    "linucb_score",
    "bayesian_quality",
    "freshness",
    "social_buzz",
    "director_cast_affinity",
    "ott_match",
    "runtime_fit",
)

STAGE0_WEIGHTS: dict[str, float] = {
    "dense_sim": 0.16,
    "ncf_score": 0.14,
    "lstm_score": 0.10,
    "sasrec_score": 0.10,
    "gan_margin": 0.08,
    "linucb_score": 0.07,
    "bayesian_quality": 0.15,
    "freshness": 0.07,
    "social_buzz": 0.04,
    "director_cast_affinity": 0.04,
    "ott_match": 0.03,
    "runtime_fit": 0.02,
}

MIN_GBDT_EVENTS = 15


class LinUCBScorer:
    """Lightweight closed-form ridge contextual bandit (UCB) scorer."""

    def __init__(self, alpha: float = 0.25, reg_lambda: float = 2.0) -> None:
        self.alpha = float(alpha)
        self.reg_lambda = float(reg_lambda)
        self._theta: np.ndarray | None = None
        self._intercept: float = 0.0
        self._a_inv: np.ndarray | None = None
        self._a_mat: np.ndarray | None = None
        self._b_vec: np.ndarray | None = None

    def serialize_state(self) -> dict[str, Any]:
        """Return safe JSON-serializable bandit weights (zero pickle)."""
        return {
            "ridge_w": [round(float(x), 6) for x in self._theta.tolist()] if self._theta is not None else [],
            "linucb_a": (
                [[round(float(v), 6) for v in row] for row in self._a_mat.tolist()]
                if self._a_mat is not None
                else []
            ),
            "linucb_b": [round(float(x), 6) for x in self._b_vec.tolist()] if self._b_vec is not None else [],
        }

    def load_state(self, payload: Mapping[str, Any]) -> bool:
        """Hydrate bandit matrices from validated JSONB lists."""
        raw_a = payload.get("linucb_a")
        raw_b = payload.get("linucb_b")
        raw_w = payload.get("ridge_w")
        meta = payload.get("state_meta") if isinstance(payload.get("state_meta"), Mapping) else {}
        raw_intercept = meta.get("linucb_intercept", 0.0)
        try:
            intercept = float(raw_intercept)
            if not math.isfinite(intercept):
                intercept = 0.0
        except (TypeError, ValueError):
            intercept = 0.0
        if not isinstance(raw_a, list) or not isinstance(raw_b, list) or not raw_a or not raw_b:
            return False
        try:
            a_mat = np.asarray(raw_a, dtype=np.float64)
            b_vec = np.asarray(raw_b, dtype=np.float64)
        except (TypeError, ValueError):
            return False
        if a_mat.ndim != 2 or b_vec.ndim != 1 or a_mat.shape[0] != a_mat.shape[1] or a_mat.shape[0] != b_vec.shape[0]:
            return False
        if a_mat.shape[0] > 512:
            return False
        if not (np.all(np.isfinite(a_mat)) and np.all(np.isfinite(b_vec))):
            return False
        try:
            a_inv = np.linalg.inv(a_mat)
        except np.linalg.LinAlgError:
            return False
        if isinstance(raw_w, list) and len(raw_w) == b_vec.shape[0]:
            try:
                theta = np.asarray(raw_w, dtype=np.float64)
                if not np.all(np.isfinite(theta)):
                    theta = a_inv @ b_vec
            except (TypeError, ValueError):
                theta = a_inv @ b_vec
        else:
            theta = a_inv @ b_vec
        self._a_mat = a_mat.astype(np.float32)
        self._b_vec = b_vec.astype(np.float32)
        self._a_inv = a_inv.astype(np.float32)
        self._theta = theta.astype(np.float32)
        self._intercept = intercept
        return True

    def score_cached(self, item_matrix: np.ndarray) -> np.ndarray | None:
        """Fast hot-path float32 scoring using hydrated JSONB matrices without refitting."""
        if self._theta is None or self._a_inv is None or item_matrix.shape[0] == 0:
            return None
        if item_matrix.shape[1] != self._theta.shape[0]:
            return None
        x_all = np.asarray(item_matrix, dtype=np.float32)
        mean = float(self._intercept) + (x_all @ self._theta)
        var = np.sum((x_all @ self._a_inv) * x_all, axis=1)
        ucb = mean + self.alpha * np.sqrt(np.maximum(0.0, var))
        return np.clip(ucb, 0.0, 1.0).astype(np.float32)

    def fit_and_score(
        self,
        item_matrix: np.ndarray,
        state: Mapping[str, Any],
        id_to_idx: Mapping[int, int],
    ) -> np.ndarray:
        n_items, dim = item_matrix.shape
        if n_items == 0:
            return np.zeros(0, dtype=np.float32)

        obs_x: list[np.ndarray] = []
        obs_y: list[float] = []
        obs_w: list[float] = []
        for ev in state.get("labeled_events") or ():
            idx = id_to_idx.get(ev["item_id"])
            if idx is None:
                continue
            obs_x.append(item_matrix[idx])
            obs_y.append(float(ev["label"]))
            obs_w.append(max(0.05, float(ev.get("weight", 1.0))))

        if not obs_x:
            cached = self.score_cached(item_matrix)
            if cached is not None:
                return cached
            return np.full(n_items, 0.5, dtype=np.float32)

        x_mat = np.stack(obs_x, axis=0).astype(np.float64)
        y_vec = np.asarray(obs_y, dtype=np.float64)
        w_vec = np.asarray(obs_w, dtype=np.float64)

        # Weighted Empirical-Bayes centering prevents ridge shrinkage from dragging positive users toward 0
        w_sum = max(1e-9, float(w_vec.sum()))
        y_prior = float(np.sum(w_vec * y_vec) / w_sum)
        # Shrink prior gently toward neutral 0.5 for very small histories
        prior_strength = min(1.0, len(obs_y) / 8.0)
        y_mean = prior_strength * y_prior + (1.0 - prior_strength) * 0.5
        y_centered = y_vec - y_mean

        wx_mat = x_mat * w_vec[:, None]
        a_mat = self.reg_lambda * np.eye(dim, dtype=np.float64) + x_mat.T @ wx_mat
        b_vec = wx_mat.T @ y_centered
        a_inv = np.linalg.inv(a_mat)
        theta = a_inv @ b_vec
        self._a_mat = a_mat.astype(np.float32)
        self._b_vec = b_vec.astype(np.float32)
        self._a_inv = a_inv.astype(np.float32)
        self._theta = theta.astype(np.float32)
        self._intercept = float(np.clip(y_mean, 0.05, 0.95))

        x_all = np.asarray(item_matrix, dtype=np.float32)
        mean = self._intercept + (x_all @ self._theta)
        # Vectorized x^T A^-1 x
        var = np.sum((x_all @ self._a_inv) * x_all, axis=1)
        ucb = mean + self.alpha * np.sqrt(np.maximum(0.0, var))
        return np.clip(ucb, 0.0, 1.0).astype(np.float32)


_STAGE0_WEIGHT_VEC = np.array([STAGE0_WEIGHTS[name] for name in FEATURE_NAMES], dtype=np.float32)
_STAGE0_WEIGHT_VEC = _STAGE0_WEIGHT_VEC / max(float(_STAGE0_WEIGHT_VEC.sum()), 1e-6)


def stage0_blend(feature_matrix: np.ndarray) -> np.ndarray:
    """Weighted linear blend of the 12 ranking signals with dynamic active-signal renormalization.

    When serving on the hot path (``train_models=False``), untrained neural columns are constant
    neutral placeholders (0.5). Reallocating their weight across informative non-flat signals
    prevents score compression and improves top-K precision without changing trained behavior.
    """
    if feature_matrix.shape[0] == 0:
        return np.zeros(0, dtype=np.float32)
    weights = _STAGE0_WEIGHT_VEC
    if feature_matrix.shape[0] >= 3 and feature_matrix.shape[1] == weights.shape[0]:
        spread = np.ptp(feature_matrix, axis=0)
        active_mask = spread > 1e-6
        if np.any(active_mask) and not np.all(active_mask):
            masked = np.where(active_mask, weights, 0.0).astype(np.float32)
            total = float(masked.sum())
            if total > 1e-6:
                weights = masked / total
    scores = feature_matrix @ weights
    return np.clip(scores, 0.0, 1.0).astype(np.float32)


def build_feature_matrix(signals: Mapping[str, np.ndarray]) -> np.ndarray:
    """Assemble ``(N, 12)`` float32 feature matrix in canonical ``FEATURE_NAMES`` order."""
    cols = [np.asarray(signals[name], dtype=np.float32) for name in FEATURE_NAMES]
    return np.column_stack(cols).astype(np.float32)


class GBDTMetaRanker:
    """Stacked meta-ranker with automatic XGBoost -> HistGBDT -> Ridge fallback & cold-start gate."""

    def __init__(self, min_events: int = MIN_GBDT_EVENTS) -> None:
        self.min_events = int(min_events)
        self.model: Any = None
        self.backend_name: str = "stage0_gate"
        self.active: bool = False
        self.train_rows: int = 0

    @staticmethod
    def has_xgboost() -> bool:
        return xgb is not None

    def fit(
        self,
        feature_matrix: np.ndarray,
        state: Mapping[str, Any],
        id_to_idx: Mapping[int, int],
        *,
        seed: int = 42,
    ) -> dict[str, Any]:
        labeled = state.get("labeled_events") or ()
        if len(labeled) < self.min_events:
            self.model = None
            self.active = False
            self.backend_name = "stage0_gate"
            self.train_rows = len(labeled)
            return {
                "active": False,
                "backend": self.backend_name,
                "reason": "below_min_events",
                "labeled_events": len(labeled),
                "min_events": self.min_events,
            }

        x_rows: list[np.ndarray] = []
        y_rows: list[float] = []
        w_rows: list[float] = []
        used_idx: set[int] = set()
        for ev in labeled:
            idx = id_to_idx.get(ev["item_id"])
            if idx is None:
                continue
            x_rows.append(feature_matrix[idx])
            y_rows.append(float(ev["label"]))
            w_rows.append(float(ev["weight"]))
            used_idx.add(idx)

        if len(x_rows) < self.min_events:
            self.model = None
            self.active = False
            self.backend_name = "stage0_gate"
            self.train_rows = len(x_rows)
            return {
                "active": False,
                "backend": self.backend_name,
                "reason": "insufficient_catalog_matches",
                "labeled_events": len(x_rows),
            }

        # Add modest balanced pseudo-negatives when user history is heavily positive-skewed
        rng = np.random.default_rng(seed)
        n_neg_explicit = sum(1 for y in y_rows if y <= 0.35)
        if n_neg_explicit < 4 and feature_matrix.shape[0] > len(used_idx):
            pool = [i for i in range(feature_matrix.shape[0]) if i not in used_idx]
            n_add = min(len(pool), max(4, len(x_rows) // 3))
            pos_w_sum = sum(w for y, w in zip(y_rows, w_rows) if y >= 0.6)
            pseudo_w = min(0.35, (0.40 * max(1.0, pos_w_sum)) / max(1, n_add))
            for idx in rng.choice(pool, size=n_add, replace=False).tolist():
                x_rows.append(feature_matrix[idx])
                y_rows.append(0.22)
                w_rows.append(pseudo_w)

        x_train = np.stack(x_rows, axis=0).astype(np.float32)
        y_train = np.asarray(y_rows, dtype=np.float32)
        w_train = np.asarray(w_rows, dtype=np.float32)
        small_sample = len(x_train) < 60

        if float(np.std(y_train)) <= 1e-6:
            self.model = None
            self.active = False
            self.backend_name = "stage0_gate"
            self.train_rows = len(x_train)
            return {"active": False, "backend": self.backend_name, "reason": "zero_target_variance"}

        if xgb is not None:
            try:
                model = xgb.XGBRegressor(
                    n_estimators=30 if small_sample else 50,
                    max_depth=2 if small_sample else 3,
                    learning_rate=0.06 if small_sample else 0.08,
                    subsample=0.85,
                    colsample_bytree=0.85,
                    reg_lambda=3.0 if small_sample else 1.5,
                    random_state=seed,
                    n_jobs=1,
                    verbosity=0,
                )
                model.fit(x_train, y_train, sample_weight=w_train)
                self.model = model
                self.backend_name = "xgboost"
                self.active = True
                self.train_rows = len(x_train)
                return {"active": True, "backend": self.backend_name, "train_rows": self.train_rows}
            except Exception:
                pass

        try:
            model = HistGradientBoostingRegressor(
                max_iter=30 if small_sample else 60,
                max_depth=3 if small_sample else 4,
                learning_rate=0.06 if small_sample else 0.08,
                min_samples_leaf=max(2, min(6, len(x_train) // 4)) if small_sample else max(2, min(5, len(x_train) // 5)),
                l2_regularization=3.0 if small_sample else 1.0,
                random_state=seed,
            )
            model.fit(x_train, y_train, sample_weight=w_train)
            self.model = model
            self.backend_name = "hist_gbdt"
            self.active = True
            self.train_rows = len(x_train)
            return {"active": True, "backend": self.backend_name, "train_rows": self.train_rows}
        except Exception:
            model = Ridge(alpha=2.0 if small_sample else 1.5, random_state=seed)
            model.fit(x_train, y_train, sample_weight=w_train)
            self.model = model
            self.backend_name = "ridge"
            self.active = True
            self.train_rows = len(x_train)
            return {"active": True, "backend": self.backend_name, "train_rows": self.train_rows}

    def predict(self, feature_matrix: np.ndarray, *, blend_with_stage0: float | None = None) -> np.ndarray:
        base = stage0_blend(feature_matrix)
        if not self.active or self.model is None or feature_matrix.shape[0] == 0:
            return base
        raw = np.asarray(self.model.predict(feature_matrix), dtype=np.float32)
        if not np.all(np.isfinite(raw)):
            return base
        # Adaptive Empirical-Bayes shrinkage toward Stage 0 prior on small histories
        if blend_with_stage0 is None:
            alpha = 0.55 if self.train_rows < 35 else (0.35 if self.train_rows < 80 else 0.25)
        else:
            alpha = max(0.0, min(1.0, float(blend_with_stage0)))
        combined = (1.0 - alpha) * np.clip(raw, 0.0, 1.0) + alpha * base
        return np.clip(combined, 0.0, 1.0).astype(np.float32)


class CalibratedActionHeads:
    """Offline calibrated binary action heads: P(finish), P(save), P(dismiss).

    Strictly gated behind ``stage1_gate_ready(events, impressions)`` (>= 500 impressions
    and >= 50 explicit negatives) so small datasets never overfit or leak noisy probabilities.
    """

    HEAD_EVENTS: dict[str, set[str]] = {
        "finish": {"watch", "like"},
        "save": {"watchlist_add"},
        "dismiss": {"dismiss", "ignore", "dislike", "skip"},
    }

    def __init__(self) -> None:
        self.active: bool = False
        self.heads: dict[str, Any] = {}
        self.gate_summary: dict[str, Any] = {}

    def fit(
        self,
        feature_matrix: np.ndarray,
        events: list[dict[str, Any]],
        impressions: list[dict[str, Any]],
        id_to_idx: Mapping[int, int],
        *,
        candidate_metrics: dict[str, float] | None = None,
        baseline_metrics: dict[str, float] | None = None,
        seed: int = 42,
    ) -> dict[str, Any]:
        ready, summary = stage1_gate_ready(
            events,
            impressions,
            candidate_metrics=candidate_metrics,
            baseline_metrics=baseline_metrics,
        )
        self.gate_summary = summary
        if not ready:
            self.active = False
            self.heads = {}
            return {"active": False, **summary}

        events_by_item: dict[int, list[tuple[float, str]]] = {}
        for ev in events:
            mid = int(ev.get("tmdb_id") or ev.get("itemId") or 0)
            etype = str(ev.get("event_type") or ev.get("type") or "").strip().lower()
            ets = parse_ts(ev.get("occurred_at") or ev.get("ts") or ev.get("timestamp"))
            if mid > 0 and etype:
                events_by_item.setdefault(mid, []).append((ets, etype))

        x_rows: list[np.ndarray] = []
        head_labels: dict[str, list[int]] = {name: [] for name in self.HEAD_EVENTS}
        for imp in impressions:
            mid = int(imp.get("tmdb_id") or imp.get("itemId") or 0)
            idx = id_to_idx.get(mid)
            if idx is None:
                continue
            imp_ts = parse_ts(imp.get("shown_at") or imp.get("ts") or imp.get("timestamp"))
            acts = {et for ets, et in events_by_item.get(mid, ()) if imp_ts <= 0.0 or ets >= imp_ts}
            x_rows.append(feature_matrix[idx])
            for head_name, trigger_types in self.HEAD_EVENTS.items():
                head_labels[head_name].append(1 if (acts & trigger_types) else 0)

        if len(x_rows) < 20:
            self.active = False
            self.heads = {}
            return {"active": False, "reason": "insufficient_matched_impressions", **summary}

        x_mat = np.stack(x_rows, axis=0).astype(np.float32)
        fitted_heads: dict[str, Any] = {}
        for head_name, labels in head_labels.items():
            y = np.asarray(labels, dtype=np.int32)
            pos_count = int(np.sum(y == 1))
            neg_count = int(np.sum(y == 0))
            if pos_count < 3 or neg_count < 3:
                continue
            cv_folds = min(3, pos_count, neg_count)
            base = LogisticRegression(C=1.0, max_iter=200, random_state=seed)
            clf = CalibratedClassifierCV(base, method="sigmoid", cv=cv_folds)
            clf.fit(x_mat, y)
            fitted_heads[head_name] = clf

        self.heads = fitted_heads
        self.active = bool(fitted_heads)
        return {
            "active": self.active,
            "trained_heads": sorted(fitted_heads.keys()),
            "rows": len(x_rows),
            **summary,
        }

    def predict_proba(self, feature_matrix: np.ndarray) -> dict[str, np.ndarray]:
        n = feature_matrix.shape[0]
        if not self.active or n == 0:
            return {
                "finish": np.full(n, 0.5, dtype=np.float32),
                "save": np.full(n, 0.25, dtype=np.float32),
                "dismiss": np.full(n, 0.1, dtype=np.float32),
            }
        out: dict[str, np.ndarray] = {}
        defaults = {"finish": 0.5, "save": 0.25, "dismiss": 0.1}
        for head_name, default_val in defaults.items():
            clf = self.heads.get(head_name)
            if clf is None:
                out[head_name] = np.full(n, default_val, dtype=np.float32)
            else:
                probs = np.asarray(clf.predict_proba(feature_matrix)[:, 1], dtype=np.float32)
                out[head_name] = np.clip(probs, 0.0, 1.0)
        return out
