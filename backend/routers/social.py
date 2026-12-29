"""Social media movie prediction API router powered by CineQ ERFP-v1.

Exposes the research-grounded Evidential ReAct-Fusion Social Predictor
(Dempster-Shafer + RRF + Self-Consistency + Reflexion + Split Conformal Prediction)
with strict Pydantic v2 input validation and bounded payloads.
"""

from __future__ import annotations

from typing import List, Literal, Optional

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field

from backend.auth_deps import extract_client_ip, social_rate_limiter
from recsys_models.social_agent_predictor import (
    EvidentialReActSocialPredictor,
    ModalityEvidence,
)

router = APIRouter(prefix="/social", tags=["social-prediction"])

_ALLOWED_MODALITIES = Literal[
    "text_llm",
    "oembed",
    "vision_primary",
    "vision_verifier",
    "visual_still",
    "hybrid_rag",
    "audio_listen",
    "web_mirror",
    "community_comments",
]

_ALLOWED_EVIDENCE_TYPES = Literal[
    "title_or_scene",
    "poster_or_title_card",
    "dialogue_or_song",
    "single_actor_only",
    "none",
]

_PREDICTOR = EvidentialReActSocialPredictor(alpha=0.10)


def _check_social_rate_limit(request: Request) -> None:
    social_rate_limiter.hit(extract_client_ip(request), "social")


class SocialEvidenceIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    modality: _ALLOWED_MODALITIES
    title: str = Field(..., min_length=1, max_length=180)
    confidence: float = Field(..., ge=0.0, le=1.0)
    rank: int = Field(default=1, ge=1, le=20)
    year: Optional[int] = Field(default=None, ge=1900, le=2100)
    language: Optional[str] = Field(default=None, max_length=16)
    tmdb_id: Optional[int] = Field(default=None, ge=1, le=2_147_483_647)
    evidence_type: _ALLOWED_EVIDENCE_TYPES = "title_or_scene"


class SocialPredictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    evidences: List[SocialEvidenceIn] = Field(default_factory=list, max_length=24)
    caption_rejected_as_non_movie: bool = False
    dual_vision_consensus: Literal["agreed", "disagreed", "single_model"] = "single_model"
    evidence_type: _ALLOWED_EVIDENCE_TYPES = "title_or_scene"
    platform: Literal[
        "instagram",
        "youtube",
        "x",
        "tiktok",
        "reddit",
        "threads",
        "other",
    ] = "instagram"
    alpha: float = Field(default=0.10, ge=0.01, le=0.50)


class SocialCandidateOut(BaseModel):
    canonical_key: str
    title: str
    belief: float
    plausibility: float
    rrf_score: float
    consensus_ratio: float
    calibrated_score: float
    nonconformity: float
    supporting_modalities: List[str]
    year: Optional[int] = None
    language: Optional[str] = None
    tmdb_id: Optional[int] = None


class SocialPredictResponse(BaseModel):
    model_version: str = "erfp-v1"
    top_candidate: Optional[SocialCandidateOut] = None
    ranked_candidates: List[SocialCandidateOut]
    conformal_set: List[str]
    conflict_mass_k: float
    epistemic_uncertainty: float
    self_consistency: float
    conflict_detected: bool
    reflexion_flags: List[str]
    decision: Literal["auto_add", "confirm", "pending"]
    next_action: str


@router.get("/model-info")
def social_model_info() -> dict:
    return {
        "model_version": "erfp-v1",
        "name": "CineQ Evidential ReAct-Fusion Social Predictor",
        "methods": [
            "Dempster-Shafer Evidential Multimodal Fusion",
            "Reciprocal Rank Fusion (Cormack et al., SIGIR 2009)",
            "Self-Consistency Consensus Voting (Wang et al., ICLR 2023)",
            "ReAct + Reflexion Self-Critique (Yao et al. & Shinn et al., 2023)",
            "Split Conformal Prediction (Angelopoulos & Bates, 2023)",
        ],
        "default_alpha": _PREDICTOR.alpha,
        "conformal_quantile": _PREDICTOR.conformal_quantile,
    }


@router.post("/predict", response_model=SocialPredictResponse)
def predict_social_movie(payload: SocialPredictRequest, request: Request) -> SocialPredictResponse:
    _check_social_rate_limit(request)
    predictor = (
        _PREDICTOR
        if abs(payload.alpha - _PREDICTOR.alpha) < 1e-6
        else EvidentialReActSocialPredictor(alpha=payload.alpha)
    )
    evidences = [
        ModalityEvidence(
            modality=e.modality,
            title=e.title.strip(),
            confidence=e.confidence,
            rank=e.rank,
            year=e.year,
            language=e.language,
            tmdb_id=e.tmdb_id,
            evidence_type=e.evidence_type,
        )
        for e in payload.evidences
    ]
    res = predictor.predict(
        evidences,
        caption_rejected_as_non_movie=payload.caption_rejected_as_non_movie,
        dual_vision_consensus=payload.dual_vision_consensus,
        evidence_type=payload.evidence_type,
        platform=payload.platform,
    )

    def _to_out(c) -> SocialCandidateOut:
        return SocialCandidateOut(
            canonical_key=c.canonical_key,
            title=c.title,
            belief=c.belief,
            plausibility=c.plausibility,
            rrf_score=c.rrf_score,
            consensus_ratio=c.consensus_ratio,
            calibrated_score=c.calibrated_score,
            nonconformity=c.nonconformity,
            supporting_modalities=list(c.supporting_modalities),
            year=c.year,
            language=c.language,
            tmdb_id=c.tmdb_id,
        )

    return SocialPredictResponse(
        top_candidate=_to_out(res.top_candidate) if res.top_candidate else None,
        ranked_candidates=[_to_out(c) for c in res.ranked_candidates],
        conformal_set=list(res.conformal_set),
        conflict_mass_k=res.conflict_mass_k,
        epistemic_uncertainty=res.epistemic_uncertainty,
        self_consistency=res.self_consistency,
        conflict_detected=res.conflict_detected,
        reflexion_flags=list(res.reflexion_flags),
        decision=res.decision,  # type: ignore[arg-type]
        next_action=res.next_action,
    )
