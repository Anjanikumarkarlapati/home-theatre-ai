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
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge

try:
    import xgboost as xgb  # type: ignore[import-not-found]
except Exception:  # pragma: no cover - optional dependency
    xgb = None

__all__ = [
    "FEATURE_NAMES",
    "STAGE0_WEIGHTS",
    "MIN_GBDT_EVENTS",
    "LinUCBScorer",
    "GBDTMetaRanker",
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
        self._a_inv: np.ndarray | None = None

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
        for ev in state.get("labeled_events") or ():
            idx = id_to_idx.get(ev["item_id"])
            if idx is None:
                continue
            obs_x.append(item_matrix[idx])
            obs_y.append(float(ev["label"]))

        if not obs_x:
            return np.full(n_items, 0.5, dtype=np.float32)

        x_mat = np.stack(obs_x, axis=0).astype(np.float64)
        y_vec = np.asarray(obs_y, dtype=np.float64)

        a_mat = self.reg_lambda * np.eye(dim, dtype=np.float64) + x_mat.T @ x_mat
        b_vec = x_mat.T @ y_vec
        a_inv = np.linalg.inv(a_mat)
        theta = a_inv @ b_vec
        self._a_inv = a_inv.astype(np.float32)
        self._theta = theta.astype(np.float32)

        x_all = item_matrix.astype(np.float64)
        mean = x_all @ theta
        # Vectorized x^T A^-1 x
        var = np.sum((x_all @ a_inv) * x_all, axis=1)
        ucb = mean + self.alpha * np.sqrt(np.maximum(0.0, var))
        return np.clip(ucb, 0.0, 1.0).astype(np.float32)


def stage0_blend(feature_matrix: np.ndarray) -> np.ndarray:
    """Weighted linear blend of the 12 ranking signals used for cold-start fallback."""
    weights = np.array([STAGE0_WEIGHTS[name] for name in FEATURE_NAMES], dtype=np.float32)
    weights = weights / max(float(weights.sum()), 1e-6)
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

        # Add modest sampled pseudo-negatives when user history is heavily positive-skewed
        rng = np.random.default_rng(seed)
        n_neg_explicit = sum(1 for y in y_rows if y <= 0.35)
        if n_neg_explicit < 4 and feature_matrix.shape[0] > len(used_idx):
            pool = [i for i in range(feature_matrix.shape[0]) if i not in used_idx]
            n_add = min(len(pool), max(6, len(x_rows) // 2))
            for idx in rng.choice(pool, size=n_add, replace=False).tolist():
                x_rows.append(feature_matrix[idx])
                y_rows.append(0.1)
                w_rows.append(0.45)

        x_train = np.stack(x_rows, axis=0).astype(np.float32)
        y_train = np.asarray(y_rows, dtype=np.float32)
        w_train = np.asarray(w_rows, dtype=np.float32)

        if float(np.std(y_train)) <= 1e-6:
            self.model = None
            self.active = False
            self.backend_name = "stage0_gate"
            self.train_rows = len(x_train)
            return {"active": False, "backend": self.backend_name, "reason": "zero_target_variance"}

        if xgb is not None:
            try:
                model = xgb.XGBRegressor(
                    n_estimators=50,
                    max_depth=3,
                    learning_rate=0.08,
                    subsample=0.9,
                    colsample_bytree=0.9,
                    reg_lambda=1.5,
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
                max_iter=60,
                max_depth=4,
                learning_rate=0.08,
                min_samples_leaf=max(2, min(5, len(x_train) // 5)),
                l2_regularization=1.0,
                random_state=seed,
            )
            model.fit(x_train, y_train, sample_weight=w_train)
            self.model = model
            self.backend_name = "hist_gbdt"
            self.active = True
            self.train_rows = len(x_train)
            return {"active": True, "backend": self.backend_name, "train_rows": self.train_rows}
        except Exception:
            model = Ridge(alpha=1.5, random_state=seed)
            model.fit(x_train, y_train, sample_weight=w_train)
            self.model = model
            self.backend_name = "ridge"
            self.active = True
            self.train_rows = len(x_train)
            return {"active": True, "backend": self.backend_name, "train_rows": self.train_rows}

    def predict(self, feature_matrix: np.ndarray, *, blend_with_stage0: float = 0.25) -> np.ndarray:
        base = stage0_blend(feature_matrix)
        if not self.active or self.model is None or feature_matrix.shape[0] == 0:
            return base
        raw = np.asarray(self.model.predict(feature_matrix), dtype=np.float32)
        if not np.all(np.isfinite(raw)):
            return base
        # Preserve small Stage 0 prior so unvisited regions never collapse arbitrarily
        alpha = max(0.0, min(1.0, float(blend_with_stage0)))
        combined = (1.0 - alpha) * np.clip(raw, 0.0, 1.0) + alpha * base
        return np.clip(combined, 0.0, 1.0).astype(np.float32)
