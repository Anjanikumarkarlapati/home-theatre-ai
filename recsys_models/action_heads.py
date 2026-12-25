"""Calibrated binary multi-action heads: P(finish), P(save), P(dismiss).

Strictly wraps discrete binary classifiers (``HistGradientBoostingClassifier``) in
``CalibratedClassifierCV(..., method="sigmoid")`` — never pairwise rankers such as
``LGBMRanker``. Promotion/training on real user data is gated behind
``recsys_eval.stage1_gate_ready`` (>= 500 impressions and >= 50 explicit negatives).
"""

from __future__ import annotations

from typing import Any, Mapping

import numpy as np
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import HistGradientBoostingClassifier

from recsys_contract import CONTRACT
from recsys_eval import stage1_gate_ready

__all__ = [
    "ACTION_NAMES",
    "DEFAULT_PRIORS",
    "DEFAULT_VALUE_WEIGHTS",
    "MultiActionValueModel",
    "is_stage1_gate_ready",
]

ACTION_NAMES: tuple[str, ...] = ("finish", "save", "dismiss")
DEFAULT_PRIORS: dict[str, float] = {
    "finish": 0.5,
    "save": 0.25,
    "dismiss": 0.1,
}
_FALLBACK_WEIGHTS: dict[str, float] = {
    "finish": 0.6,
    "save": 0.35,
    "dismiss": -0.5,
}


def _load_default_weights() -> dict[str, float]:
    raw = CONTRACT.get("value_model_weights")
    if isinstance(raw, Mapping):
        out: dict[str, float] = {}
        for name in ACTION_NAMES:
            try:
                out[name] = float(raw.get(name, _FALLBACK_WEIGHTS[name]))
            except (TypeError, ValueError):
                out[name] = _FALLBACK_WEIGHTS[name]
        return out
    return dict(_FALLBACK_WEIGHTS)


DEFAULT_VALUE_WEIGHTS: dict[str, float] = _load_default_weights()


def is_stage1_gate_ready(
    events: list[dict[str, Any]],
    impressions: list[dict[str, Any]],
    *,
    candidate_metrics: dict[str, float] | None = None,
    baseline_metrics: dict[str, float] | None = None,
    min_labeled_rows: int = 500,
    min_negatives: int = 50,
    max_regression: float = 0.02,
) -> tuple[bool, dict[str, Any]]:
    """Delegate promotion gate check to ``recsys_eval.stage1_gate_ready``."""
    return stage1_gate_ready(
        events,
        impressions,
        candidate_metrics=candidate_metrics,
        baseline_metrics=baseline_metrics,
        min_labeled_rows=min_labeled_rows,
        min_negatives=min_negatives,
        max_regression=max_regression,
    )


class MultiActionValueModel:
    """Calibrated binary probability heads combined into a bounded ``[0, 1]`` value score."""

    def __init__(self, priors: Mapping[str, float] | None = None) -> None:
        self.priors: dict[str, float] = {
            name: float((priors or {}).get(name, DEFAULT_PRIORS[name])) for name in ACTION_NAMES
        }
        self.models: dict[str, CalibratedClassifierCV] = {}
        self.head_reports: dict[str, dict[str, Any]] = {}
        self.gate_summary: dict[str, Any] = {}
        self.active: bool = False

    def fit_gated(
        self,
        X: np.ndarray,
        action_labels: Mapping[str, np.ndarray],
        *,
        events: list[dict[str, Any]],
        impressions: list[dict[str, Any]],
        candidate_metrics: dict[str, float] | None = None,
        baseline_metrics: dict[str, float] | None = None,
        min_labeled_rows: int = 500,
        min_negatives: int = 50,
        seed: int = 42,
    ) -> dict[str, Any]:
        """Strictly gate training behind ``stage1_gate_ready`` before fitting any head."""
        ready, summary = is_stage1_gate_ready(
            events,
            impressions,
            candidate_metrics=candidate_metrics,
            baseline_metrics=baseline_metrics,
            min_labeled_rows=min_labeled_rows,
            min_negatives=min_negatives,
        )
        self.gate_summary = summary
        if not ready:
            self.models = {}
            self.active = False
            self.head_reports = {
                name: {"status": "gated_out", "prior": self.priors[name]} for name in ACTION_NAMES
            }
            return {
                "active": False,
                "status": "gated_out",
                "heads": dict(self.head_reports),
                **summary,
            }
        report = self.fit(X, action_labels, seed=seed)
        return {**report, **summary}

    def fit(
        self,
        X: np.ndarray,
        action_labels: Mapping[str, np.ndarray],
        *,
        events: list[dict[str, Any]] | None = None,
        impressions: list[dict[str, Any]] | None = None,
        candidate_metrics: dict[str, float] | None = None,
        baseline_metrics: dict[str, float] | None = None,
        seed: int = 42,
    ) -> dict[str, Any]:
        """Fit calibrated binary heads; skips single-class actions cleanly with neutral prior.

        When ``events`` or ``impressions`` are provided, ``stage1_gate_ready`` is enforced
        automatically before fitting.
        """
        if events is not None or impressions is not None:
            return self.fit_gated(
                X,
                action_labels,
                events=events or [],
                impressions=impressions or [],
                candidate_metrics=candidate_metrics,
                baseline_metrics=baseline_metrics,
                seed=seed,
            )

        x_mat = np.asarray(X, dtype=np.float32)
        n_rows = x_mat.shape[0] if x_mat.ndim == 2 else 0
        self.models = {}
        self.head_reports = {}

        if n_rows == 0:
            self.active = False
            for name in ACTION_NAMES:
                self.head_reports[name] = {
                    "status": "constant_prior",
                    "prior": self.priors[name],
                    "pos": 0,
                    "neg": 0,
                }
            return {"active": False, "heads": dict(self.head_reports)}

        for action in ACTION_NAMES:
            raw_y = action_labels.get(action)
            if raw_y is None:
                self.head_reports[action] = {
                    "status": "constant_prior",
                    "prior": self.priors[action],
                    "pos": 0,
                    "neg": 0,
                }
                continue
            y = (np.asarray(raw_y, dtype=np.float32) >= 0.5).astype(np.int32)
            if y.shape[0] != n_rows:
                raise ValueError(f"Label length mismatch for action '{action}': {y.shape[0]} != {n_rows}")

            pos_count = int(np.sum(y == 1))
            neg_count = int(np.sum(y == 0))
            if pos_count < 3 or neg_count < 3:
                # Zero-variance / single-class action: return neutral prior instead of crashing fit()
                self.head_reports[action] = {
                    "status": "constant_prior",
                    "prior": self.priors[action],
                    "pos": pos_count,
                    "neg": neg_count,
                }
                continue

            cv_folds = min(3, pos_count, neg_count)
            base_clf = HistGradientBoostingClassifier(
                max_iter=60,
                max_depth=3,
                learning_rate=0.08,
                min_samples_leaf=max(2, min(5, n_rows // 5)),
                l2_regularization=1.0,
                random_state=seed,
            )
            calibrated = CalibratedClassifierCV(base_clf, method="sigmoid", cv=cv_folds)
            calibrated.fit(x_mat, y)
            self.models[action] = calibrated
            self.head_reports[action] = {
                "status": "calibrated",
                "cv_folds": cv_folds,
                "pos": pos_count,
                "neg": neg_count,
            }

        self.active = bool(self.models)
        return {"active": self.active, "heads": dict(self.head_reports)}

    def predict_proba(self, X: np.ndarray) -> dict[str, np.ndarray]:
        """Predict calibrated probabilities in ``[0, 1]`` for each action head."""
        x_mat = np.asarray(X, dtype=np.float32)
        n_rows = x_mat.shape[0] if x_mat.ndim == 2 else 0
        out: dict[str, np.ndarray] = {}
        for action in ACTION_NAMES:
            prior = float(np.clip(self.priors[action], 0.0, 1.0))
            clf = self.models.get(action)
            if clf is None or n_rows == 0:
                out[action] = np.full(n_rows, prior, dtype=np.float32)
                continue
            probs = np.asarray(clf.predict_proba(x_mat)[:, 1], dtype=np.float32)
            probs = np.where(np.isfinite(probs), probs, prior)
            out[action] = np.clip(probs, 0.0, 1.0).astype(np.float32)
        return out

    def predict_value(
        self,
        X: np.ndarray,
        weights: Mapping[str, float] | None = None,
    ) -> np.ndarray:
        """Combine calibrated action probabilities into a bounded finite ``[0, 1]`` value score."""
        probs = self.predict_proba(X)
        n_rows = len(probs["finish"])
        if n_rows == 0:
            return np.zeros(0, dtype=np.float32)
        w_map = dict(DEFAULT_VALUE_WEIGHTS)
        if weights:
            for k, v in weights.items():
                if k in ACTION_NAMES:
                    w_map[k] = float(v)

        raw = np.zeros(n_rows, dtype=np.float32)
        for action in ACTION_NAMES:
            raw += float(w_map.get(action, 0.0)) * probs[action]
        raw = np.where(np.isfinite(raw), raw, 0.0)
        return np.clip(raw, 0.0, 1.0).astype(np.float32)
