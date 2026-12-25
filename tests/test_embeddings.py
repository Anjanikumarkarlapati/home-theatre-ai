"""TDD tests for Task 4: hash-cached multilingual embeddings, int8 slice, and te/hi/en benchmark."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import embeddings as emb


def test_build_item_text_handles_missing_director_cast_overview() -> None:
    text = emb.build_item_text({
        "id": 1,
        "title": "Cold Regional Movie",
        "original_language": "te",
        "release_date": "2026-10-01",
        "genres": ["Drama"],
        "moods": ["family"],
    })
    assert "Cold Regional Movie" in text
    assert "None" not in text
    assert "Drama" in text


def test_quantized_roundtrip_cosine_error_below_0_01(tmp_path: Path) -> None:
    rng = np.random.default_rng(42)
    raw_mat = rng.normal(size=(40, 768)).astype(np.float32)
    raw_mat /= np.linalg.norm(raw_mat, axis=1, keepdims=True)
    emb_map = {100 + i: raw_mat[i] for i in range(40)}
    bin_path = tmp_path / "embeddings.q8.bin"
    idx_path = tmp_path / "embeddings.idx.json"
    emb.export_quantized(emb_map, bin_path, idx_path)

    loaded = emb.load_quantized(bin_path, idx_path)
    max_err = 0.0
    for i in range(40):
        for j in range(i + 1, min(i + 6, 40)):
            c_f32 = float(np.dot(emb_map[100 + i], emb_map[100 + j]))
            c_q8 = float(np.dot(loaded[100 + i], loaded[100 + j]))
            max_err = max(max_err, abs(c_f32 - c_q8))
    assert max_err < 0.01


def test_content_hash_cache_avoids_reembedding_unchanged_items(tmp_path: Path) -> None:
    calls = 0

    def fake_embed_fn(texts: list[str], dims: int) -> list[list[float]]:
        nonlocal calls
        calls += len(texts)
        rng = np.random.default_rng(7)
        vecs = rng.normal(size=(len(texts), dims)).astype(np.float32)
        vecs /= np.linalg.norm(vecs, axis=1, keepdims=True)
        return vecs.tolist()

    items = [
        {"id": 1, "title": "A", "overview": "One", "original_language": "te"},
        {"id": 2, "title": "B", "overview": "Two", "original_language": "hi"},
    ]
    cache_path = tmp_path / ".embedding_cache.json"
    out1 = emb.compute_embeddings(items, provider="mock", dims=64, cache_path=cache_path, embed_fn=fake_embed_fn)
    assert calls == 2
    assert set(out1) == {1, 2}

    out2 = emb.compute_embeddings(items, provider="mock", dims=64, cache_path=cache_path, embed_fn=fake_embed_fn)
    assert calls == 2
    assert np.allclose(out1[1], out2[1], atol=1e-5)


def test_artifact_size_budget_1324_x_768(tmp_path: Path) -> None:
    rng = np.random.default_rng(1)
    mat = rng.normal(size=(1324, 768)).astype(np.float32)
    mat /= np.linalg.norm(mat, axis=1, keepdims=True)
    emb_map = {i + 1: mat[i] for i in range(1324)}
    bin_path = tmp_path / "embeddings.q8.bin"
    idx_path = tmp_path / "embeddings.idx.json"
    meta = emb.export_quantized(emb_map, bin_path, idx_path)
    assert meta["dims"] == 768
    assert bin_path.stat().st_size <= 1_200_000


def test_benchmark_retrieval_reports_te_hi_en_separately(tmp_path: Path) -> None:
    dims = 8
    emb_map = {
        1: np.eye(dims, dtype=np.float32)[0],
        2: np.eye(dims, dtype=np.float32)[1],
        3: np.eye(dims, dtype=np.float32)[2],
    }
    q_map = {
        "q te": np.eye(dims, dtype=np.float32)[0],
        "q hi": np.eye(dims, dtype=np.float32)[1],
        "q en": np.eye(dims, dtype=np.float32)[2],
    }
    golden = tmp_path / "golden.json"
    golden.write_text(json.dumps([
        {"lang": "te", "query": "q te", "relevant_ids": [1]},
        {"lang": "hi", "query": "q hi", "relevant_ids": [2]},
        {"lang": "en", "query": "q en", "relevant_ids": [3]},
    ]), encoding="utf-8")
    res = emb.benchmark_retrieval(emb_map, golden, query_emb_map=q_map, ks=(5, 10))
    assert res["te"]["recall@5"] == 1.0
    assert res["hi"]["recall@10"] == 1.0
    assert res["en"]["mrr"] == 1.0
    assert res["overall"]["mrr"] == 1.0
