"""Multi-model personal recommendation package for Home Theatre AI."""

from .agentic_rag import GEMINI_MODEL, AgenticRAGRecommender
from .ensemble import MODEL_VERSION, PersonalRecSysPipeline, run_ablation
from .gan_hard_negatives import (
    AdversarialHardNegativeSampler,
    HardNegativeDiscriminator,
    HardNegativeGenerator,
)
from .gbdt_ranker import FEATURE_NAMES, MIN_GBDT_EVENTS, GBDTMetaRanker, LinUCBScorer
from .muse_agent import compute_muse_discoveries
from .sasrec_transformer import SASRecEncoder, SASRecModel
from .sequential_rnn import LSTMSequenceEncoder, LSTMSequenceModel
from .two_tower_ncf import ItemTower, TwoTowerNCF, TwoTowerNCFModel, UserTower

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
