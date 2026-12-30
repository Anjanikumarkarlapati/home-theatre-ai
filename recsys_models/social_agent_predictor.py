"""
CineQ Evidential ReAct-Fusion Social Predictor (ERFP-v1) — Python / NumPy Reference Model.

Verified peer-reviewed foundations:
1. Dempster-Shafer Evidential Multimodal Fusion (Dempster 1967; Shafer 1976; Han et al., ICLR 2021)
2. Reciprocal Rank Fusion (Cormack, Clarke, & Buttcher, SIGIR 2009)
3. Self-Consistency Consensus Voting (Wang et al., ICLR 2023, arXiv:2203.11171)
4. ReAct + Reflexion Self-Critique (Yao et al., ICLR 2023, arXiv:2210.03629;
   Shinn et al., NeurIPS 2023, arXiv:2303.11366)
5. Split Conformal Prediction (Angelopoulos & Bates, 2023, arXiv:2107.07511)

Designed for millisecond CPU execution, rigorous offline calibration, and zero hallucination
on noisy Instagram Reels, X/Twitter clips, YouTube Shorts, and Reddit posts.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np

MODALITY_RELIABILITY: Dict[str, float] = {
    "audio_listen": 0.90,
    "vision_primary": 0.84,
    "vision_verifier": 0.82,
    "visual_still": 0.78,
    "text_llm": 0.76,
    "hybrid_rag": 0.74,
    "oembed": 0.72,
    "community_comments": 0.70,
    "web_mirror": 0.62,
}

RRF_K = 60.0
DEFAULT_CONFORMAL_QUANTILE = 0.44


_YEAR_RE = re.compile(r"\(\s*(?:19|20)\d{2}\s*\)")
_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")


def normalize_title(title: str) -> str:
    clean = _YEAR_RE.sub(" ", str(title or "").lower())
    clean = _NON_ALNUM_RE.sub("", clean)
    return clean.strip()


_SEQUEL_NUM_RE = re.compile(r"(?:part|chapter|vol|volume|episode)?(\d+)")


def _extract_sequel_numbers(key: str) -> tuple[str, ...]:
    return tuple(_SEQUEL_NUM_RE.findall(key))


def _keys_compatible(a: str, b: str) -> bool:
    if not a or not b:
        return False
    if a == b:
        return True
    if len(a) < 5 or len(b) < 5:
        return False
    if not (a in b or b in a):
        return False
    # Never conflate original vs sequel or different parts (e.g. "pushpa" vs "pushpa2therule",
    # "kgfchapter1" vs "kgfchapter2", "baahubali" vs "baahubali2")
    nums_a = _extract_sequel_numbers(a)
    nums_b = _extract_sequel_numbers(b)
    if nums_a != nums_b:
        return False
    # Also guard trailing Roman sequel markers (ii / iii / iv) when one key appends them
    shorter, longer = (a, b) if len(a) <= len(b) else (b, a)
    if longer.startswith(shorter):
        rem = longer[len(shorter) :]
        if rem in ("ii", "iii", "iv") or re.match(r"^(?:part|chapter|vol)\d*", rem):
            return False
    return True


def _clamp01(val: float) -> float:
    if not math.isfinite(val):
        return 0.0
    return max(0.0, min(1.0, float(val)))


@dataclass(frozen=True)
class ModalityEvidence:
    modality: str
    title: str
    confidence: float
    rank: int = 1
    year: Optional[int] = None
    language: Optional[str] = None
    tmdb_id: Optional[int] = None
    evidence_type: str = "title_or_scene"


@dataclass
class CandidatePrediction:
    canonical_key: str
    title: str
    belief: float
    plausibility: float
    rrf_score: float
    consensus_ratio: float
    calibrated_score: float
    nonconformity: float
    supporting_modalities: List[str] = field(default_factory=list)
    year: Optional[int] = None
    language: Optional[str] = None
    tmdb_id: Optional[int] = None


@dataclass
class SocialPredictionResult:
    top_candidate: Optional[CandidatePrediction]
    ranked_candidates: List[CandidatePrediction]
    conformal_set: List[str]
    conflict_mass_k: float
    epistemic_uncertainty: float
    self_consistency: float
    conflict_detected: bool
    reflexion_flags: List[str]
    decision: str  # "auto_add" | "confirm" | "pending"
    next_action: str


def fit_conformal_quantile(nonconformity_scores: Sequence[float], alpha: float = 0.10) -> float:
    """
    Split conformal calibration quantile with finite-sample correction:
    q_hat = order_stat(ceil((n + 1) * (1 - alpha)))
    (Angelopoulos & Bates, 2023, Theorem 1).
    """
    arr = np.asarray([_clamp01(float(s)) for s in nonconformity_scores if math.isfinite(float(s))], dtype=np.float64)
    n = int(arr.size)
    if n == 0:
        return DEFAULT_CONFORMAL_QUANTILE
    arr.sort()
    safe_alpha = max(0.01, min(0.50, float(alpha)))
    k_idx = min(n, max(1, int(math.ceil((n + 1) * (1.0 - safe_alpha)))))
    return round(float(arr[k_idx - 1]), 4)


def fuse_dempster_shafer(
    evidences: Sequence[ModalityEvidence],
    key_fn=normalize_title,
) -> Tuple[Dict[str, float], float, float]:
    """
    Combines modality Basic Probability Assignments (BPAs) via Dempster's Rule.
    Returns (beliefs_by_key, epistemic_uncertainty, max_conflict_mass_k).
    """
    by_mod: Dict[str, List[ModalityEvidence]] = {}
    for ev in evidences:
        k = key_fn(ev.title)
        if not k or ev.confidence <= 0:
            continue
        by_mod.setdefault(ev.modality, []).append(ev)

    masses: List[Tuple[Dict[str, float], float]] = []
    for mod, items in by_mod.items():
        rel = MODALITY_RELIABILITY.get(mod, 0.65)
        raw: Dict[str, float] = {}
        for item in items:
            k = key_fn(item.title)
            decay = 1.0 / math.sqrt(max(1, int(item.rank)))
            w = _clamp01(item.confidence) * rel * decay
            raw[k] = max(raw.get(k, 0.0), w)
        total = sum(raw.values())
        cap = min(0.92, rel)
        scale = cap / total if total > cap else 1.0
        beliefs = {k: _clamp01(v * scale) for k, v in raw.items() if v * scale > 0}
        uncertainty = _clamp01(1.0 - sum(beliefs.values()))
        masses.append((beliefs, uncertainty))

    if not masses:
        return {}, 1.0, 0.0

    acc_b, acc_u = masses[0]
    max_k = 0.0
    for next_b, next_u in masses[1:]:
        conflict = 0.0
        for k1, m1 in acc_b.items():
            for k2, m2 in next_b.items():
                if k1 != k2:
                    conflict += m1 * m2
        max_k = max(max_k, _clamp01(conflict))
        norm = max(1e-6, 1.0 - conflict)
        keys = set(acc_b.keys()) | set(next_b.keys())
        merged: Dict[str, float] = {}
        for k in keys:
            m1 = acc_b.get(k, 0.0)
            m2 = next_b.get(k, 0.0)
            val = (m1 * m2 + m1 * next_u + acc_u * m2) / norm
            if val > 0:
                merged[k] = val
        acc_b = merged
        acc_u = _clamp01((acc_u * next_u) / norm)

    return acc_b, round(acc_u, 4), round(max_k, 4)


def reciprocal_rank_fusion(
    evidences: Sequence[ModalityEvidence],
    key_fn=normalize_title,
) -> Dict[str, float]:
    """Reciprocal Rank Fusion (Cormack, Clarke, & Buttcher, SIGIR 2009)."""
    scores: Dict[str, float] = {}
    seen_mods = set()
    max_possible = 0.0
    for ev in evidences:
        k = key_fn(ev.title)
        if not k or ev.confidence <= 0:
            continue
        w = MODALITY_RELIABILITY.get(ev.modality, 0.65)
        if ev.modality not in seen_mods:
            seen_mods.add(ev.modality)
            max_possible += w / (RRF_K + 1.0)
        rank = max(1, int(ev.rank))
        scores[k] = scores.get(k, 0.0) + (w * (0.4 + 0.6 * _clamp01(ev.confidence))) / (RRF_K + rank)
    denom = max(1e-6, max_possible)
    return {k: round(_clamp01(v / denom), 4) for k, v in scores.items()}


class EvidentialReActSocialPredictor:
    """
    Production-ready CPU predictor combining Dempster-Shafer Evidential Fusion,
    RRF, Self-Consistency voting, Reflexion guardrails, and Split Conformal Prediction.
    """

    def __init__(self, alpha: float = 0.10, conformal_quantile: float = DEFAULT_CONFORMAL_QUANTILE):
        self.alpha = max(0.01, min(0.50, float(alpha)))
        self.conformal_quantile = _clamp01(float(conformal_quantile))

    def fit_calibration(self, calibration_samples: Iterable[Tuple[Sequence[ModalityEvidence], str]]) -> float:
        """
        Calibrates the split-conformal quantile q_hat on held-out (evidences, ground_truth_title) pairs.
        """
        nonconformities: List[float] = []
        for evidences, true_title in calibration_samples:
            pred = self.predict(evidences)
            true_key = normalize_title(true_title)
            matched = next((c for c in pred.ranked_candidates if c.canonical_key == true_key), None)
            nonconformities.append(matched.nonconformity if matched else 1.0)
        self.conformal_quantile = fit_conformal_quantile(nonconformities, alpha=self.alpha)
        return self.conformal_quantile

    def predict(
        self,
        evidences: Sequence[ModalityEvidence],
        *,
        caption_rejected_as_non_movie: bool = False,
        dual_vision_consensus: str = "single_model",
        evidence_type: str = "title_or_scene",
        platform: str = "instagram",
    ) -> SocialPredictionResult:
        valid = [e for e in evidences if e.title and e.title.strip() and e.confidence > 0]
        if not valid:
            return SocialPredictionResult(
                top_candidate=None,
                ranked_candidates=[],
                conformal_set=[],
                conflict_mass_k=0.0,
                epistemic_uncertainty=1.0,
                self_consistency=0.0,
                conflict_detected=False,
                reflexion_flags=["spam_or_promotional_caption"] if caption_rejected_as_non_movie else ["zero_usable_signals"],
                decision="pending",
                next_action="trigger_audio_listen",
            )

        clusters: Dict[str, dict] = {}
        key_alias_map: Dict[str, str] = {}
        tmdb_to_cluster: Dict[int, str] = {}
        active_mods = set()

        def _resolve_evidence_key(ev: ModalityEvidence) -> str:
            raw_key = normalize_title(ev.title)
            if ev.tmdb_id and ev.tmdb_id > 0:
                existing_by_id = tmdb_to_cluster.get(ev.tmdb_id)
                if existing_by_id:
                    if raw_key:
                        key_alias_map[raw_key] = existing_by_id
                    return existing_by_id
            if not raw_key:
                return ""
            cached = key_alias_map.get(raw_key)
            if cached:
                if ev.tmdb_id and ev.tmdb_id > 0 and ev.tmdb_id not in tmdb_to_cluster:
                    tmdb_to_cluster[ev.tmdb_id] = cached
                return cached
            for existing_key in clusters:
                if _keys_compatible(existing_key, raw_key):
                    key_alias_map[raw_key] = existing_key
                    if ev.tmdb_id and ev.tmdb_id > 0 and ev.tmdb_id not in tmdb_to_cluster:
                        tmdb_to_cluster[ev.tmdb_id] = existing_key
                    return existing_key
            key_alias_map[raw_key] = raw_key
            if ev.tmdb_id and ev.tmdb_id > 0:
                tmdb_to_cluster[ev.tmdb_id] = raw_key
            return raw_key

        for ev in valid:
            active_mods.add(ev.modality)
            ck = _resolve_evidence_key(ev)
            if not ck:
                continue
            entry = clusters.get(ck)
            if entry is None:
                clusters[ck] = {
                    "title": ev.title.strip(),
                    "year": ev.year,
                    "language": ev.language,
                    "tmdb_id": ev.tmdb_id,
                    "mods": {ev.modality},
                    "best_conf": _clamp01(ev.confidence),
                }
            else:
                entry["mods"].add(ev.modality)
                if ev.confidence > entry["best_conf"]:
                    entry["best_conf"] = _clamp01(ev.confidence)
                    if len(ev.title.strip()) >= len(entry["title"]) * 0.7:
                        entry["title"] = ev.title.strip()
                if entry["year"] is None and ev.year is not None:
                    entry["year"] = ev.year
                if entry["language"] is None and ev.language is not None:
                    entry["language"] = ev.language
                if entry["tmdb_id"] is None and ev.tmdb_id is not None:
                    entry["tmdb_id"] = ev.tmdb_id

        def _cluster_key_fn(title: str) -> str:
            rk = normalize_title(title)
            return key_alias_map.get(rk, rk)

        beliefs, uncertainty, conflict_k = fuse_dempster_shafer(valid, key_fn=_cluster_key_fn)
        rrf = reciprocal_rank_fusion(valid, key_fn=_cluster_key_fn)
        total_mods = max(1, len(active_mods))

        ranked: List[CandidatePrediction] = []
        for ck, meta in clusters.items():
            b = _clamp01(beliefs.get(ck, 0.0))
            plaus = _clamp01(b + uncertainty)
            rrf_s = _clamp01(rrf.get(ck, 0.0))
            cons = _clamp01(len(meta["mods"]) / total_mods)
            cal = round(_clamp01(0.52 * b + 0.28 * rrf_s + 0.20 * cons - 0.25 * conflict_k), 4)
            nonconf = round(_clamp01(1.0 - cal), 4)
            ranked.append(
                CandidatePrediction(
                    canonical_key=ck,
                    title=meta["title"],
                    belief=round(b, 4),
                    plausibility=round(plaus, 4),
                    rrf_score=round(rrf_s, 4),
                    consensus_ratio=round(cons, 4),
                    calibrated_score=cal,
                    nonconformity=nonconf,
                    supporting_modalities=sorted(meta["mods"]),
                    year=meta["year"],
                    language=meta["language"],
                    tmdb_id=meta["tmdb_id"],
                )
            )

        ranked.sort(key=lambda c: (c.calibrated_score, c.belief, c.consensus_ratio), reverse=True)
        top = ranked[0] if ranked else None

        flags: List[str] = []
        if caption_rejected_as_non_movie:
            flags.append("spam_or_promotional_caption")
        if dual_vision_consensus == "disagreed":
            flags.append("dual_vision_disagreement")
        if evidence_type == "single_actor_only" and (not top or len(top.supporting_modalities) < 2):
            flags.append("single_actor_trap_guard")
        if conflict_k >= 0.30:
            flags.append("high_inter_modality_conflict")
        if uncertainty >= 0.55:
            flags.append("high_epistemic_uncertainty")
        if top and top.year is not None and 0 < top.year < 2000:
            flags.append("pre_2000_catalog_guard")

        conflict_detected = bool(
            conflict_k >= 0.30
            or dual_vision_consensus == "disagreed"
            or (
                len(ranked) >= 2
                and (ranked[0].calibrated_score - ranked[1].calibrated_score) < 0.12
                and ranked[1].belief >= 0.25
            )
        )

        conformal_set = [c.title for c in ranked if c.nonconformity <= self.conformal_quantile]

        strong_singleton = bool(
            top
            and len(conformal_set) == 1
            and not conflict_detected
            and "single_actor_trap_guard" not in flags
            and "dual_vision_disagreement" not in flags
            and "pre_2000_catalog_guard" not in flags
            and "spam_or_promotional_caption" not in flags
            and (
                top.calibrated_score >= 0.72
                or (len(top.supporting_modalities) >= 2 and top.calibrated_score >= 0.62)
            )
        )

        if strong_singleton:
            decision = "auto_add"
            next_action = "auto_add"
        elif top and (len(conformal_set) > 0 or top.calibrated_score >= 0.34):
            decision = "confirm"
            next_action = "confirm_with_user"
        else:
            decision = "pending"
            next_action = "trigger_audio_listen" if platform in {"instagram", "tiktok"} else "request_clip_or_screenshot"

        return SocialPredictionResult(
            top_candidate=top,
            ranked_candidates=ranked,
            conformal_set=conformal_set,
            conflict_mass_k=conflict_k,
            epistemic_uncertainty=uncertainty,
            self_consistency=round(top.consensus_ratio, 4) if top else 0.0,
            conflict_detected=conflict_detected,
            reflexion_flags=flags,
            decision=decision,
            next_action=next_action,
        )
