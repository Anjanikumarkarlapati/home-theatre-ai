"""Two-Tower + Neural Collaborative Filtering (NCF) recommender model in PyTorch.

Architecture:
- ``UserTower``: MLP mapping profile centroid/preference features to L2-normalized embedding.
- ``ItemTower``: MLP mapping item content/embedding features to L2-normalized embedding.
- ``NCFInteractionMLP``: Interaction head over ``[u * v, |u - v|, u, v]`` capturing non-linear
  collaborative affinity beyond pure inner product.
"""

from __future__ import annotations

from typing import Any, Mapping

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from ._features import seed_everything

__all__ = ["TwoTowerNCF", "TwoTowerNCFModel"]


class UserTower(nn.Module):
    def __init__(self, in_dim: int, hidden_dim: int = 64, emb_dim: int = 32) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, hidden_dim),
            nn.LayerNorm(hidden_dim),
            nn.SiLU(),
            nn.Linear(hidden_dim, emb_dim),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return F.normalize(self.net(x), p=2, dim=-1, eps=1e-8)


class ItemTower(nn.Module):
    def __init__(self, in_dim: int, hidden_dim: int = 64, emb_dim: int = 32) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, hidden_dim),
            nn.LayerNorm(hidden_dim),
            nn.SiLU(),
            nn.Linear(hidden_dim, emb_dim),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return F.normalize(self.net(x), p=2, dim=-1, eps=1e-8)


class TwoTowerNCF(nn.Module):
    """Combined Two-Tower bi-encoder and NCF interaction MLP."""

    def __init__(
        self,
        item_dim: int,
        user_dim: int | None = None,
        hidden_dim: int = 64,
        emb_dim: int = 32,
        dropout: float = 0.1,
    ) -> None:
        super().__init__()
        u_dim = user_dim if user_dim is not None else item_dim
        self.user_tower = UserTower(u_dim, hidden_dim=hidden_dim, emb_dim=emb_dim)
        self.item_tower = ItemTower(item_dim, hidden_dim=hidden_dim, emb_dim=emb_dim)
        self.ncf_mlp = nn.Sequential(
            nn.Linear(emb_dim * 4, hidden_dim),
            nn.LayerNorm(hidden_dim),
            nn.SiLU(),
            nn.Dropout(dropout),
            nn.Linear(hidden_dim, hidden_dim // 2),
            nn.SiLU(),
            nn.Linear(hidden_dim // 2, 1),
        )
        self.logit_scale = nn.Parameter(torch.tensor(2.5))

    def encode_user(self, user_feat: torch.Tensor) -> torch.Tensor:
        return self.user_tower(user_feat)

    def encode_items(self, item_feats: torch.Tensor) -> torch.Tensor:
        return self.item_tower(item_feats)

    def forward(self, user_feat: torch.Tensor, item_feats: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        """Return ``(blended_logit, cosine_sim)`` for paired or broadcast ``(user, item)`` tensors."""
        u_emb = self.user_tower(user_feat)
        v_emb = self.item_tower(item_feats)
        if u_emb.shape[0] == 1 and v_emb.shape[0] > 1:
            u_exp = u_emb.expand(v_emb.shape[0], -1)
        else:
            u_exp = u_emb
        cos_sim = (u_exp * v_emb).sum(dim=-1)
        inter = torch.cat([u_exp * v_emb, torch.abs(u_exp - v_emb), u_exp, v_emb], dim=-1)
        ncf_logit = self.ncf_mlp(inter).squeeze(-1)
        scale = torch.clamp(self.logit_scale, 0.5, 6.0)
        blended = 0.55 * ncf_logit + 0.45 * (scale * cos_sim)
        return blended, cos_sim


class TwoTowerNCFModel:
    """Fast CPU-trainable wrapper around :class:`TwoTowerNCF` for single-profile scoring."""

    def __init__(self, emb_dim: int = 32, hidden_dim: int = 48, epochs: int = 12, lr: float = 1.5e-2) -> None:
        self.emb_dim = emb_dim
        self.hidden_dim = hidden_dim
        self.epochs = epochs
        self.lr = lr
        self.net: TwoTowerNCF | None = None
        self.trained: bool = False
        self.item_dim: int = 0
        self._real_event_count: int = 0

    def fit(
        self,
        item_matrix: np.ndarray,
        user_vec: np.ndarray,
        state: Mapping[str, Any],
        id_to_idx: Mapping[int, int],
        *,
        hard_neg_vecs: np.ndarray | None = None,
        seed: int = 42,
    ) -> dict[str, Any]:
        seed_everything(seed)
        n_items, dim = item_matrix.shape
        self.item_dim = dim
        self.net = TwoTowerNCF(item_dim=dim, user_dim=dim, hidden_dim=self.hidden_dim, emb_dim=self.emb_dim)

        pos_idx: list[int] = []
        pos_targets: list[float] = []
        pos_weights: list[float] = []
        neg_idx: list[int] = []
        neg_targets: list[float] = []
        neg_weights: list[float] = []

        for ev in state.get("labeled_events") or ():
            idx = id_to_idx.get(ev["item_id"])
            if idx is None:
                continue
            if ev["label"] >= 0.6:
                pos_idx.append(idx)
                pos_targets.append(float(ev["label"]))
                pos_weights.append(float(ev["weight"]))
            elif ev["label"] <= 0.35:
                neg_idx.append(idx)
                neg_targets.append(float(ev["label"]))
                neg_weights.append(float(ev["weight"]))

        if not pos_idx or n_items < 2:
            self.trained = False
            return {"trained": False, "reason": "insufficient_positives", "pos": len(pos_idx), "neg": len(neg_idx)}

        rng = np.random.default_rng(seed)
        excluded_for_neg = set(pos_idx) | set(neg_idx)
        pool = [i for i in range(n_items) if i not in excluded_for_neg]
        n_sample = min(len(pool), max(len(pos_idx) * 2, 10))
        sampled_neg_idx = rng.choice(pool, size=n_sample, replace=False).tolist() if pool and n_sample > 0 else []

        pos_w_sum = max(1e-6, float(sum(pos_weights)))
        neg_w_sum = float(sum(neg_weights))
        # Balance sampled pseudo-negatives so they never crush predicted positive probabilities toward 0
        pseudo_budget = max(0.0, 0.85 * pos_w_sum - neg_w_sum)
        per_pseudo_w = (pseudo_budget / len(sampled_neg_idx)) if (sampled_neg_idx and pseudo_budget > 0.0) else 0.0

        x_list = [item_matrix[i] for i in pos_idx] + [item_matrix[i] for i in neg_idx] + [item_matrix[i] for i in sampled_neg_idx]
        y_list = pos_targets + neg_targets + [0.22] * len(sampled_neg_idx)
        w_list = pos_weights + neg_weights + [per_pseudo_w if per_pseudo_w > 0.0 else 0.15] * len(sampled_neg_idx)

        if hard_neg_vecs is not None and len(hard_neg_vecs) > 0:
            hard_slice = hard_neg_vecs[: min(len(hard_neg_vecs), 12)]
            hard_w = min(0.35, (0.35 * pos_w_sum) / max(1, len(hard_slice)))
            for hv in hard_slice:
                x_list.append(np.asarray(hv, dtype=np.float32))
                y_list.append(0.18)
                w_list.append(hard_w)

        x_items = torch.from_numpy(np.stack(x_list, axis=0).astype(np.float32))
        y_t = torch.tensor(y_list, dtype=torch.float32)
        w_t = torch.tensor(w_list, dtype=torch.float32)
        u_t = torch.from_numpy(np.asarray(user_vec, dtype=np.float32)).unsqueeze(0)

        total_real = len(pos_idx) + len(neg_idx)
        self._real_event_count = total_real
        small_profile = total_real < 40
        fit_lr = min(self.lr, 4e-3) if small_profile else self.lr
        fit_wd = 0.15 if small_profile else 2e-2
        fit_epochs = min(self.epochs, 6) if small_profile else self.epochs
        fit_dropout = 0.25 if small_profile else 0.10

        self.net = TwoTowerNCF(
            item_dim=dim,
            user_dim=dim,
            hidden_dim=self.hidden_dim,
            emb_dim=self.emb_dim,
            dropout=fit_dropout,
        )
        optimizer = torch.optim.AdamW(self.net.parameters(), lr=fit_lr, weight_decay=fit_wd)
        self.net.train()
        final_loss = 0.0
        for _ in range(fit_epochs):
            optimizer.zero_grad()
            logits, _ = self.net(u_t, x_items)
            loss_vec = F.binary_cross_entropy_with_logits(logits, y_t, reduction="none")
            loss = (loss_vec * w_t).mean()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(self.net.parameters(), 1.0)
            optimizer.step()
            final_loss = float(loss.item())

        self.net.eval()
        self.trained = True
        return {
            "trained": True,
            "loss": round(final_loss, 5),
            "pos": len(pos_idx),
            "neg": len(neg_idx) + len(sampled_neg_idx),
        }

    def score(self, item_matrix: np.ndarray, user_vec: np.ndarray) -> np.ndarray:
        n = item_matrix.shape[0]
        if n == 0:
            return np.zeros(0, dtype=np.float32)
        cos_np = np.clip(
            0.5 * ((np.asarray(item_matrix, dtype=np.float32) @ np.asarray(user_vec, dtype=np.float32)) + 1.0),
            0.0,
            1.0,
        ).astype(np.float32)
        if not self.trained or self.net is None:
            return cos_np
        with torch.no_grad():
            self.net.eval()
            u_t = torch.from_numpy(np.asarray(user_vec, dtype=np.float32)).unsqueeze(0)
            v_t = torch.from_numpy(np.asarray(item_matrix, dtype=np.float32))
            logits, _ = self.net(u_t, v_t)
            probs = torch.sigmoid(logits).cpu().numpy().astype(np.float32)
        # Anchor small-profile NCF predictions to semantic cosine geometry to prevent memorization flips
        if self._real_event_count < 40:
            prior_w = max(0.25, 0.72 - 0.011 * self._real_event_count)
            probs = prior_w * cos_np + (1.0 - prior_w) * probs
        return np.clip(probs, 0.0, 1.0).astype(np.float32)
