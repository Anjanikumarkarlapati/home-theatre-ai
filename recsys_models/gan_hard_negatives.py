"""IRGAN/CFGAN-inspired lightweight adversarial hard-negative sampler in PyTorch.

Trains a compact Generator + Discriminator pair around the user's positive centroid:
- ``Generator`` produces calibrated L2-normalized hard-negative embeddings near the
  user's positive centroid to sharpen pairwise margins on sparse single-profile histories.
- ``Discriminator`` scores real positives vs. real/generated hard negatives and exposes
  ``discriminator_margin_scores()`` for downstream stacking in the GBDT meta-ranker.
"""

from __future__ import annotations

from typing import Any

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from ._features import seed_everything

__all__ = ["HardNegativeGenerator", "HardNegativeDiscriminator", "AdversarialHardNegativeSampler"]


class HardNegativeGenerator(nn.Module):
    """Perturbs user positive centroid with learned adversarial direction + noise."""

    def __init__(self, emb_dim: int, noise_dim: int = 16, hidden_dim: int = 48, perturbation_scale: float = 0.55) -> None:
        super().__init__()
        self.noise_dim = noise_dim
        self.perturbation_scale = perturbation_scale
        self.net = nn.Sequential(
            nn.Linear(emb_dim + noise_dim, hidden_dim),
            nn.SiLU(),
            nn.Linear(hidden_dim, emb_dim),
        )

    def forward(self, noise: torch.Tensor, user_centroid: torch.Tensor) -> torch.Tensor:
        if user_centroid.ndim == 1:
            user_centroid = user_centroid.unsqueeze(0)
        if user_centroid.shape[0] == 1 and noise.shape[0] > 1:
            user_centroid = user_centroid.expand(noise.shape[0], -1)
        delta = F.normalize(self.net(torch.cat([user_centroid, noise], dim=-1)), p=2, dim=-1, eps=1e-8)
        # Keep generated hard negatives near the positive centroid rather than trivially orthogonal
        mixed = user_centroid + self.perturbation_scale * delta
        return F.normalize(mixed, p=2, dim=-1, eps=1e-8)


class HardNegativeDiscriminator(nn.Module):
    """Pairwise margin discriminator separating positives from calibrated hard negatives."""

    def __init__(self, emb_dim: int, hidden_dim: int = 48) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(emb_dim * 3, hidden_dim),
            nn.LayerNorm(hidden_dim),
            nn.SiLU(),
            nn.Linear(hidden_dim, 1),
        )

    def forward(self, item_emb: torch.Tensor, user_centroid: torch.Tensor) -> torch.Tensor:
        if user_centroid.ndim == 1:
            user_centroid = user_centroid.unsqueeze(0)
        if user_centroid.shape[0] == 1 and item_emb.shape[0] > 1:
            user_centroid = user_centroid.expand(item_emb.shape[0], -1)
        feat = torch.cat([item_emb, user_centroid, item_emb * user_centroid], dim=-1)
        return self.net(feat).squeeze(-1)


class AdversarialHardNegativeSampler:
    """CPU-fast adversarial hard-negative generator and margin scorer."""

    def __init__(self, emb_dim: int = 64, noise_dim: int = 16, hidden_dim: int = 48) -> None:
        self.emb_dim = emb_dim
        self.noise_dim = noise_dim
        self.hidden_dim = hidden_dim
        self.generator: HardNegativeGenerator | None = None
        self.discriminator: HardNegativeDiscriminator | None = None
        self._user_centroid: np.ndarray | None = None
        self.trained: bool = False

    def fit(
        self,
        pos_embs: np.ndarray,
        neg_embs: np.ndarray | None,
        user_centroid: np.ndarray,
        *,
        steps: int = 12,
        lr: float = 1e-2,
        seed: int = 42,
    ) -> dict[str, Any]:
        seed_everything(seed)
        pos_arr = np.asarray(pos_embs, dtype=np.float32)
        if pos_arr.ndim == 1 and pos_arr.size > 0:
            pos_arr = pos_arr[None, :]
        if pos_arr.shape[0] == 0:
            self.trained = False
            return {"trained": False, "reason": "no_positives"}

        dim = pos_arr.shape[1]
        self.emb_dim = dim
        u_arr = np.asarray(user_centroid, dtype=np.float32)
        u_norm = float(np.linalg.norm(u_arr))
        if u_norm <= 1e-12:
            u_arr = pos_arr.mean(axis=0)
            u_norm = float(np.linalg.norm(u_arr))
        u_arr = u_arr / max(u_norm, 1e-12)
        self._user_centroid = u_arr.astype(np.float32)

        self.generator = HardNegativeGenerator(dim, noise_dim=self.noise_dim, hidden_dim=self.hidden_dim)
        self.discriminator = HardNegativeDiscriminator(dim, hidden_dim=self.hidden_dim)

        opt_g = torch.optim.Adam(self.generator.parameters(), lr=lr)
        opt_d = torch.optim.Adam(self.discriminator.parameters(), lr=lr)

        pos_t = F.normalize(torch.from_numpy(pos_arr), p=2, dim=-1, eps=1e-8)
        u_t = torch.from_numpy(self._user_centroid).unsqueeze(0)
        has_real_neg = neg_embs is not None and len(neg_embs) > 0
        if has_real_neg:
            rn_arr = np.asarray(neg_embs, dtype=np.float32)
            if rn_arr.ndim == 1 and rn_arr.size > 0:
                rn_arr = rn_arr[None, :]
            real_neg_t = F.normalize(torch.from_numpy(rn_arr), p=2, dim=-1, eps=1e-8)
        else:
            real_neg_t = None

        n_fake = max(8, min(24, pos_arr.shape[0] * 2))
        d_loss_val = 0.0
        g_loss_val = 0.0

        for _ in range(steps):
            # 1) Discriminator step: push positives up, hard fake/real negatives down
            noise = torch.randn(n_fake, self.noise_dim)
            with torch.no_grad():
                fake_neg = self.generator(noise, u_t)
            pos_logits = self.discriminator(pos_t, u_t)
            fake_logits = self.discriminator(fake_neg, u_t)
            loss_d = F.binary_cross_entropy_with_logits(pos_logits, torch.ones_like(pos_logits)) + 0.7 * F.binary_cross_entropy_with_logits(fake_logits, torch.zeros_like(fake_logits))
            if real_neg_t is not None:
                rn_logits = self.discriminator(real_neg_t, u_t)
                loss_d = loss_d + 0.8 * F.binary_cross_entropy_with_logits(rn_logits, torch.zeros_like(rn_logits))
            opt_d.zero_grad()
            loss_d.backward()
            opt_d.step()
            d_loss_val = float(loss_d.item())

            # 2) Generator step: craft negatives that fool D while staying close (but distinct) to centroid
            noise_g = torch.randn(n_fake, self.noise_dim)
            gen_neg = self.generator(noise_g, u_t)
            g_logits = self.discriminator(gen_neg, u_t)
            cos_to_u = (gen_neg * u_t).sum(dim=-1)
            # Target moderate-high cosine (~0.65) so negatives sit on the boundary rather than cloning positives
            boundary_reg = ((cos_to_u - 0.65) ** 2).mean()
            loss_g = F.binary_cross_entropy_with_logits(g_logits, torch.ones_like(g_logits)) + 0.6 * boundary_reg
            opt_g.zero_grad()
            loss_g.backward()
            opt_g.step()
            g_loss_val = float(loss_g.item())

        self.generator.eval()
        self.discriminator.eval()
        self.trained = True
        return {
            "trained": True,
            "d_loss": round(d_loss_val, 5),
            "g_loss": round(g_loss_val, 5),
            "pos_count": int(pos_arr.shape[0]),
            "real_neg_count": int(len(neg_embs)) if has_real_neg else 0,
        }

    def sample_hard_negatives(self, n: int = 12, *, seed: int = 42) -> np.ndarray:
        """Generate ``n`` calibrated L2-normalized hard-negative embeddings near the user's centroid."""
        if not self.trained or self.generator is None or self._user_centroid is None:
            return np.zeros((0, self.emb_dim), dtype=np.float32)
        seed_everything(seed + 101)
        with torch.no_grad():
            self.generator.eval()
            noise = torch.randn(max(1, int(n)), self.noise_dim)
            u_t = torch.from_numpy(self._user_centroid).unsqueeze(0)
            out = self.generator(noise, u_t).cpu().numpy().astype(np.float32)
        return out

    def discriminator_margin_scores(
        self,
        catalog_embs: np.ndarray,
        user_centroid: np.ndarray | None = None,
    ) -> np.ndarray:
        """Return bounded ``[0, 1]`` discriminator margin probabilities for each catalog item."""
        n = catalog_embs.shape[0]
        if n == 0:
            return np.zeros(0, dtype=np.float32)
        u_arr = user_centroid if user_centroid is not None else self._user_centroid
        if not self.trained or self.discriminator is None or u_arr is None:
            if u_arr is None:
                return np.full(n, 0.5, dtype=np.float32)
            cos = catalog_embs @ np.asarray(u_arr, dtype=np.float32)
            return np.clip(0.5 * (cos + 1.0), 0.0, 1.0).astype(np.float32)
        with torch.no_grad():
            self.discriminator.eval()
            x_t = torch.from_numpy(np.asarray(catalog_embs, dtype=np.float32))
            u_t = torch.from_numpy(np.asarray(u_arr, dtype=np.float32)).unsqueeze(0)
            logits = self.discriminator(x_t, u_t)
            probs = torch.sigmoid(logits).cpu().numpy().astype(np.float32)
        return np.clip(probs, 0.0, 1.0)
