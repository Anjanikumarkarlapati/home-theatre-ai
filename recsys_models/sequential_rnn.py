"""Sequential LSTM encoder with time-decay weighted pooling for next-item prediction.

Processes a chronological user interaction sequence (up to ``max_len=30``) of item
embeddings and predicts an L2-normalized next-item affinity vector.
"""

from __future__ import annotations

import math
from typing import Any, Mapping

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from ._features import seed_everything

__all__ = ["LSTMSequenceEncoder", "LSTMSequenceModel"]


class LSTMSequenceEncoder(nn.Module):
    """Lightweight GRU/LSTM sequence encoder with exponential time-decay pooling."""

    def __init__(
        self,
        item_dim: int,
        hidden_dim: int = 48,
        max_len: int = 30,
        decay_rate: float = 0.14,
    ) -> None:
        super().__init__()
        self.item_dim = item_dim
        self.hidden_dim = hidden_dim
        self.max_len = max_len
        self.decay_rate = decay_rate

        self.in_proj = nn.Linear(item_dim, hidden_dim)
        self.lstm = nn.LSTM(hidden_dim, hidden_dim, num_layers=1, batch_first=True)
        self.attn_score = nn.Linear(hidden_dim, 1)
        self.out_proj = nn.Sequential(
            nn.LayerNorm(hidden_dim),
            nn.Linear(hidden_dim, item_dim),
        )

    def forward(self, seq_embs: torch.Tensor, lengths: torch.Tensor | None = None) -> torch.Tensor:
        """Encode ``(B, T, item_dim)`` sequence into ``(B, item_dim)`` L2-normalized affinity vector."""
        bsz, seq_len, _ = seq_embs.shape
        x = F.silu(self.in_proj(seq_embs))
        out, _ = self.lstm(x)  # (B, T, H)

        if lengths is None:
            lengths = torch.full((bsz,), seq_len, dtype=torch.long, device=seq_embs.device)

        pos = torch.arange(seq_len, device=seq_embs.device).unsqueeze(0)  # (1, T)
        valid_mask = pos < lengths.unsqueeze(1)
        recency = (lengths.unsqueeze(1) - 1 - pos).clamp(min=0).float()
        time_decay = torch.exp(-self.decay_rate * recency)  # newest step = 1.0

        gate_logits = self.attn_score(out).squeeze(-1) + torch.log(time_decay.clamp(min=1e-6))
        gate_logits = gate_logits.masked_fill(~valid_mask, float("-inf"))
        weights = torch.softmax(gate_logits, dim=-1).unsqueeze(-1)
        pooled = (out * weights).sum(dim=1)
        return F.normalize(self.out_proj(pooled), p=2, dim=-1, eps=1e-8)


class LSTMSequenceModel:
    """Fast CPU-trainable next-item LSTM wrapper over chronological profile history."""

    def __init__(self, hidden_dim: int = 48, max_len: int = 30, epochs: int = 12, lr: float = 1.5e-2) -> None:
        self.hidden_dim = hidden_dim
        self.max_len = max_len
        self.epochs = epochs
        self.lr = lr
        self.net: LSTMSequenceEncoder | None = None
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
        if not seq_idxs or n_items < 2:
            self.trained = False
            self._last_pred_vec = None
            return {"trained": False, "reason": "empty_sequence", "seq_len": len(seq_idxs)}

        self.net = LSTMSequenceEncoder(item_dim=dim, hidden_dim=self.hidden_dim, max_len=self.max_len)

        # Build causal prefix -> next-item training pairs when len(seq) >= 2
        if len(seq_idxs) >= 2:
            t_max = len(seq_idxs) - 1
            batch_x = np.zeros((t_max, t_max, dim), dtype=np.float32)
            batch_lens = np.zeros((t_max,), dtype=np.int64)
            targets = np.zeros((t_max, dim), dtype=np.float32)
            for step in range(t_max):
                prefix = seq_idxs[: step + 1]
                batch_x[step, : len(prefix), :] = item_matrix[prefix]
                batch_lens[step] = len(prefix)
                targets[step] = item_matrix[seq_idxs[step + 1]]

            x_t = torch.from_numpy(batch_x)
            len_t = torch.from_numpy(batch_lens)
            tgt_t = F.normalize(torch.from_numpy(targets), p=2, dim=-1, eps=1e-8)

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
                pred = self.net(x_t, len_t)
                pos_sim = (pred * tgt_t).sum(dim=-1)
                loss = (1.0 - pos_sim).mean()
                if neg_t is not None:
                    neg_logits = (pred @ neg_t.T) * 4.0
                    pos_logits = (pos_sim * 4.0).unsqueeze(-1)
                    logits = torch.cat([pos_logits, neg_logits], dim=-1)
                    labels = torch.zeros(t_max, dtype=torch.long)
                    loss = 0.5 * loss + 0.5 * F.cross_entropy(logits, labels)
                loss.backward()
                opt.step()
                final_loss = float(loss.item())

            self.net.eval()
            with torch.no_grad():
                full_seq = torch.from_numpy(item_matrix[seq_idxs]).unsqueeze(0)
                full_len = torch.tensor([len(seq_idxs)], dtype=torch.long)
                self._last_pred_vec = self.net(full_seq, full_len).squeeze(0).cpu().numpy().astype(np.float32)
            self.trained = True
            return {"trained": True, "seq_len": len(seq_idxs), "loss": round(final_loss, 5)}

        # Single item sequence: skip gradient steps, blend item vec with untrained encoder smoothly
        self._last_pred_vec = item_matrix[seq_idxs[-1]].astype(np.float32)
        self.trained = False
        return {"trained": False, "reason": "single_item_sequence", "seq_len": 1}

    def predict_vector(self, item_matrix: np.ndarray, state: Mapping[str, Any], id_to_idx: Mapping[int, int]) -> np.ndarray:
        dim = item_matrix.shape[1]
        if self._last_pred_vec is not None and self._last_pred_vec.shape == (dim,):
            return self._last_pred_vec
        seq_idxs = self._extract_seq_indices(state, id_to_idx)
        if not seq_idxs:
            return np.zeros(dim, dtype=np.float32)
        # Exponential time-decay centroid fallback
        weights = np.array([math.exp(-0.2 * (len(seq_idxs) - 1 - i)) for i in range(len(seq_idxs))], dtype=np.float32)
        vec = (item_matrix[seq_idxs] * weights[:, None]).sum(axis=0)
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
