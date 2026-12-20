"""SASRec-style causal multi-head self-attention sequential encoder in PyTorch.

Uses learnable positional embeddings, ``nn.TransformerEncoderLayer``, and a strict
upper-triangular causal mask so position ``t`` never attends to future positions ``> t``.
"""

from __future__ import annotations

from typing import Any, Mapping

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from ._features import seed_everything

__all__ = ["SASRecEncoder", "SASRecModel"]


class SASRecEncoder(nn.Module):
    """Causal Self-Attentive Sequential Recommendation encoder."""

    def __init__(
        self,
        item_dim: int,
        d_model: int = 48,
        nhead: int = 4,
        num_layers: int = 1,
        max_len: int = 30,
        dropout: float = 0.1,
    ) -> None:
        super().__init__()
        self.item_dim = item_dim
        self.d_model = d_model
        self.max_len = max_len

        self.in_proj = nn.Linear(item_dim, d_model)
        self.pos_emb = nn.Embedding(max_len, d_model)
        self.emb_dropout = nn.Dropout(dropout)

        layer = nn.TransformerEncoderLayer(
            d_model=d_model,
            nhead=nhead,
            dim_feedforward=d_model * 2,
            dropout=dropout,
            activation="gelu",
            batch_first=True,
            norm_first=True,
        )
        self.encoder = nn.TransformerEncoder(layer, num_layers=num_layers, enable_nested_tensor=False)
        self.out_norm = nn.LayerNorm(d_model)
        self.out_proj = nn.Linear(d_model, item_dim)

    @staticmethod
    def build_causal_mask(seq_len: int, device: torch.device | None = None) -> torch.Tensor:
        """Strict upper-triangular mask with ``-inf`` above the main diagonal."""
        return torch.triu(torch.full((seq_len, seq_len), float("-inf"), device=device), diagonal=1)

    def forward_sequence(self, seq_embs: torch.Tensor) -> torch.Tensor:
        """Return causal next-item affinity predictions ``(B, T, item_dim)`` for every position."""
        _, seq_len, _ = seq_embs.shape
        if seq_len > self.max_len:
            seq_embs = seq_embs[:, -self.max_len :, :]
            seq_len = self.max_len
        pos_ids = torch.arange(seq_len, device=seq_embs.device).unsqueeze(0)
        h = self.emb_dropout(self.in_proj(seq_embs) + self.pos_emb(pos_ids))
        causal_mask = self.build_causal_mask(seq_len, device=seq_embs.device)
        z = self.encoder(h, mask=causal_mask)
        z = self.out_norm(z)
        return F.normalize(self.out_proj(z), p=2, dim=-1, eps=1e-8)

    def forward(self, seq_embs: torch.Tensor) -> torch.Tensor:
        """Return final causal state prediction ``(B, item_dim)``."""
        return self.forward_sequence(seq_embs)[:, -1, :]


class SASRecModel:
    """Fast CPU-trainable wrapper around :class:`SASRecEncoder`."""

    def __init__(self, d_model: int = 48, nhead: int = 4, max_len: int = 30, epochs: int = 12, lr: float = 1.2e-2) -> None:
        self.d_model = d_model
        self.nhead = nhead
        self.max_len = max_len
        self.epochs = epochs
        self.lr = lr
        self.net: SASRecEncoder | None = None
        self.trained: bool = False
        self._last_pred_vec: np.ndarray | None = None

    def _extract_seq_indices(self, state: Mapping[str, Any], id_to_idx: Mapping[int, int]) -> list[int]:
        idxs: list[int] = []
        for row in state.get("pos_sequence") or ():
            idx = id_to_idx.get(row["item_id"])
            if idx is not None:
                idxs.append(idx)
        return idxs[-self.max_len :]

    def fit(
        self,
        item_matrix: np.ndarray,
        state: Mapping[str, Any],
        id_to_idx: Mapping[int, int],
        *,
        seed: int = 42,
    ) -> dict[str, Any]:
        seed_everything(seed)
        n_items, dim = item_matrix.shape
        seq_idxs = self._extract_seq_indices(state, id_to_idx)
        if len(seq_idxs) < 2 or n_items < 2:
            self.trained = False
            self._last_pred_vec = item_matrix[seq_idxs[-1]].astype(np.float32) if seq_idxs else None
            return {"trained": False, "reason": "short_sequence", "seq_len": len(seq_idxs)}

        self.net = SASRecEncoder(
            item_dim=dim,
            d_model=self.d_model,
            nhead=self.nhead,
            num_layers=1,
            max_len=self.max_len,
            dropout=0.1,
        )

        # Single full-sequence causal forward pass trains every t -> t+1 transition simultaneously
        seq_arr = item_matrix[seq_idxs].astype(np.float32)
        x_in = torch.from_numpy(seq_arr[:-1]).unsqueeze(0)  # (1, T-1, D)
        y_tgt = F.normalize(torch.from_numpy(seq_arr[1:]), p=2, dim=-1, eps=1e-8)  # (T-1, D)

        rng = np.random.default_rng(seed)
        neg_pool = [i for i in range(n_items) if i not in set(seq_idxs)]
        neg_count = min(len(neg_pool), 16)
        neg_t: torch.Tensor | None = None
        if neg_count > 0:
            neg_idx = rng.choice(neg_pool, size=neg_count, replace=False)
            neg_t = F.normalize(torch.from_numpy(item_matrix[neg_idx]), p=2, dim=-1, eps=1e-8)

        opt = torch.optim.AdamW(self.net.parameters(), lr=self.lr, weight_decay=1e-2)
        self.net.train()
        final_loss = 0.0
        for _ in range(self.epochs):
            opt.zero_grad()
            preds = self.net.forward_sequence(x_in).squeeze(0)  # (T-1, D)
            pos_sim = (preds * y_tgt).sum(dim=-1)
            loss = (1.0 - pos_sim).mean()
            if neg_t is not None:
                neg_logits = (preds @ neg_t.T) * 4.0
                pos_logits = (pos_sim * 4.0).unsqueeze(-1)
                logits = torch.cat([pos_logits, neg_logits], dim=-1)
                labels = torch.zeros(preds.shape[0], dtype=torch.long)
                loss = 0.5 * loss + 0.5 * F.cross_entropy(logits, labels)
            loss.backward()
            opt.step()
            final_loss = float(loss.item())

        self.net.eval()
        with torch.no_grad():
            full_in = torch.from_numpy(seq_arr).unsqueeze(0)
            self._last_pred_vec = self.net(full_in).squeeze(0).cpu().numpy().astype(np.float32)
        self.trained = True
        return {"trained": True, "seq_len": len(seq_idxs), "loss": round(final_loss, 5)}

    def predict_vector(self, item_matrix: np.ndarray, state: Mapping[str, Any], id_to_idx: Mapping[int, int]) -> np.ndarray:
        dim = item_matrix.shape[1]
        if self._last_pred_vec is not None and self._last_pred_vec.shape == (dim,):
            return self._last_pred_vec
        seq_idxs = self._extract_seq_indices(state, id_to_idx)
        if not seq_idxs:
            return np.zeros(dim, dtype=np.float32)
        vec = item_matrix[seq_idxs].mean(axis=0).astype(np.float32)
        norm = float(np.linalg.norm(vec))
        return (vec / norm).astype(np.float32) if norm > 1e-12 else np.zeros(dim, dtype=np.float32)

    def score(self, item_matrix: np.ndarray, state: Mapping[str, Any], id_to_idx: Mapping[int, int]) -> np.ndarray:
        n = item_matrix.shape[0]
        if n == 0:
            return np.zeros(0, dtype=np.float32)
        pred = self.predict_vector(item_matrix, state, id_to_idx)
        if float(np.linalg.norm(pred)) <= 1e-12:
            return np.full(n, 0.5, dtype=np.float32)
        cos = item_matrix @ pred
        return np.clip(0.5 * (cos + 1.0), 0.0, 1.0).astype(np.float32)
