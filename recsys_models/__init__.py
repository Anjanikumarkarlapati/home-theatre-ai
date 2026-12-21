"""Multi-model personal recommendation package for Home Theatre AI."""

from __future__ import annotations

import importlib
from typing import Any

_LAZY_EXPORTS: dict[str, tuple[str, str]] = {
    "GEMINI_MODEL": (".agentic_rag", "GEMINI_MODEL"),
    "AgenticRAGRecommender": (".agentic_rag", "AgenticRAGRecommender"),
    "MODEL_VERSION": (".ensemble", "MODEL_VERSION"),
    "PersonalRecSysPipeline": (".ensemble", "PersonalRecSysPipeline"),
    "run_ablation": (".ensemble", "run_ablation"),
    "AdversarialHardNegativeSampler": (".gan_hard_negatives", "AdversarialHardNegativeSampler"),
    "HardNegativeDiscriminator": (".gan_hard_negatives", "HardNegativeDiscriminator"),
    "HardNegativeGenerator": (".gan_hard_negatives", "HardNegativeGenerator"),
    "FEATURE_NAMES": (".gbdt_ranker", "FEATURE_NAMES"),
    "MIN_GBDT_EVENTS": (".gbdt_ranker", "MIN_GBDT_EVENTS"),
    "GBDTMetaRanker": (".gbdt_ranker", "GBDTMetaRanker"),
    "LinUCBScorer": (".gbdt_ranker", "LinUCBScorer"),
    "compute_muse_discoveries": (".muse_agent", "compute_muse_discoveries"),
    "SASRecEncoder": (".sasrec_transformer", "SASRecEncoder"),
    "SASRecModel": (".sasrec_transformer", "SASRecModel"),
    "LSTMSequenceEncoder": (".sequential_rnn", "LSTMSequenceEncoder"),
    "LSTMSequenceModel": (".sequential_rnn", "LSTMSequenceModel"),
    "ItemTower": (".two_tower_ncf", "ItemTower"),
    "TwoTowerNCF": (".two_tower_ncf", "TwoTowerNCF"),
    "TwoTowerNCFModel": (".two_tower_ncf", "TwoTowerNCFModel"),
    "UserTower": (".two_tower_ncf", "UserTower"),
}

__all__ = [
    "MODEL_VERSION",
    "GEMINI_MODEL",
    "FEATURE_NAMES",
    "MIN_GBDT_EVENTS",
    "UserTower",
    "ItemTower",
    "TwoTowerNCF",
    "TwoTowerNCFModel",
    "LSTMSequenceEncoder",
    "LSTMSequenceModel",
    "SASRecEncoder",
    "SASRecModel",
    "HardNegativeGenerator",
    "HardNegativeDiscriminator",
    "AdversarialHardNegativeSampler",
    "LinUCBScorer",
    "GBDTMetaRanker",
    "AgenticRAGRecommender",
    "compute_muse_discoveries",
    "PersonalRecSysPipeline",
    "run_ablation",
]


def __getattr__(name: str) -> Any:
    target = _LAZY_EXPORTS.get(name)
    if target is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    module_name, attr_name = target
    mod = importlib.import_module(module_name, __name__)
    value = getattr(mod, attr_name)
    globals()[name] = value
    return value


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(__all__))
