"""Multilingual embedding pipeline, te/hi/en recall benchmark, and int8 offline exporter.

Computes L2-normalized embeddings offline (cached by content hash), never exposing
API keys to client code or URL query strings (uses ``x-goog-api-key`` header).
For K=1,324 movies at 768 dims, per-row int8 quantization fits in ~1.02 MB raw
with negligible cosine error (< 0.01), enabling exact <1ms dot products in TV WebView.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any, Callable

import numpy as np
import requests

DEFAULT_PROVIDER = "gemini-embedding-001"
DEFAULT_DIMS = 768
_LANG_FULL = {
    "te": "Telugu",
    "hi": "Hindi",
    "en": "English",
    "ta": "Tamil",
    "ml": "Malayalam",
    "kn": "Kannada",
}
_BATCH_SIZE = 64


def _clean_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (list, tuple, set)):
        parts = [str(v).strip() for v in value if v is not None and str(v).strip()]
        return ", ".join(parts)
    text = str(value).strip()
    return "" if text.lower() in ("none", "null") else text


def build_item_text(item: dict[str, Any]) -> str:
    """Build deterministic semantic description handling missing regional credits/overviews."""
    title = _clean_text(item.get("title"))
    orig = _clean_text(item.get("original_title"))
    year = _clean_text(item.get("release_date"))[:4]
    lang_code = _clean_text(item.get("original_language") or item.get("lang_code")).lower()
    lang_name = _LANG_FULL.get(lang_code, lang_code)
    genres = _clean_text(item.get("genres"))
    moods = _clean_text(item.get("moods"))
    director = _clean_text(item.get("director"))
    cast = _clean_text(item.get("cast"))
    keywords = _clean_text(item.get("keywords"))
    overview = _clean_text(item.get("overview"))

    parts = []
    if title:
        header = f"Title: {title}"
        if orig and orig.lower() != title.lower():
            header += f" ({orig})"
        if year:
            header += f" [{year}]"
        parts.append(header)
    if lang_name:
        parts.append(f"Language: {lang_name}")
    if genres:
        parts.append(f"Genres: {genres}")
    if moods:
        parts.append(f"Moods: {moods}")
    if director:
        parts.append(f"Director: {director}")
    if cast:
        parts.append(f"Cast: {cast}")
    if keywords:
        parts.append(f"Keywords: {keywords}")
    if overview:
        parts.append(f"Plot: {overview[:600]}")
    return " | ".join(parts)


def _l2_normalize(vec: np.ndarray) -> np.ndarray:
    arr = np.asarray(vec, dtype=np.float32)
    norm = float(np.linalg.norm(arr))
    if norm <= 1e-12:
        return np.zeros_like(arr, dtype=np.float32)
    return arr / norm


def _text_hash(provider: str, dims: int, text: str) -> str:
    return hashlib.sha256(f"{provider}|{dims}|{text}".encode("utf-8")).hexdigest()


def _load_gemini_key() -> str:
    key = os.getenv("GEMINI_API_KEY", "").strip()
    if key:
        return key
    env_path = Path(__file__).resolve().parent / ".env"
    if env_path.exists():
        for line in env_path.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith("GEMINI_API_KEY="):
                val = line.split("=", 1)[1].strip().strip('"').strip("'")
                if val:
                    return val
    return ""


_MODEL_NAME_RE = __import__("re").compile(r"^[A-Za-z0-9._-]{1,80}$")


def _embed_gemini_batch(texts: list[str], dims: int, model: str = "gemini-embedding-001", task_type: str = "RETRIEVAL_DOCUMENT") -> list[list[float]]:
    key = _load_gemini_key()
    if not key:
        raise RuntimeError("GEMINI_API_KEY required for gemini-embedding-001")
    clean_model = str(model or "").strip()
    if not _MODEL_NAME_RE.match(clean_model):
        raise ValueError(f"Invalid Gemini embedding model identifier: {model!r}")
    dims_i = int(dims)
    if not (1 <= dims_i <= 4096):
        raise ValueError(f"Embedding dims out of allowed range [1, 4096]: {dims!r}")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{clean_model}:batchEmbedContents"
    out: list[list[float]] = []
    for i in range(0, len(texts), _BATCH_SIZE):
        chunk = texts[i : i + _BATCH_SIZE]
        body = {
            "requests": [
                {
                    "model": f"models/{clean_model}",
                    "content": {"parts": [{"text": t}]},
                    "taskType": task_type,
                    "outputDimensionality": dims_i,
                }
                for t in chunk
            ]
        }
        resp = requests.post(url, headers={"x-goog-api-key": key}, json=body, timeout=120)
        resp.raise_for_status()
        embeddings = resp.json().get("embeddings") or []
        if len(embeddings) != len(chunk):
            raise RuntimeError(f"Expected {len(chunk)} embeddings, got {len(embeddings)}")
        for e in embeddings:
            out.append(list(e["values"]))
    return out


def _embed_bge_m3(texts: list[str], dims: int) -> list[list[float]]:
    from sentence_transformers import SentenceTransformer

    model = SentenceTransformer("BAAI/bge-m3")
    vecs = model.encode(texts, normalize_embeddings=True, show_progress_bar=False)
    vecs = np.asarray(vecs, dtype=np.float32)
    if dims < vecs.shape[1]:
        vecs = vecs[:, :dims]
    return [_l2_normalize(v).tolist() for v in vecs]


def _load_cache(cache_path: str | Path) -> dict[str, list[float]]:
    p = Path(cache_path)
    if not p.exists():
        return {}
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_cache(cache_path: str | Path, cache: dict[str, list[float]]) -> None:
    import tempfile

    p = Path(cache_path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=p.parent,
            prefix=f".{p.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp_path = Path(tmp.name)
            json.dump(cache, tmp)
        os.replace(tmp_path, p)
    finally:
        if tmp_path is not None and tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def compute_embeddings(
    items: list[dict[str, Any]],
    provider: str = DEFAULT_PROVIDER,
    dims: int = DEFAULT_DIMS,
    cache_path: str | Path = ".embedding_cache.json",
    embed_fn: Callable[[list[str], int], list[list[float]]] | None = None,
) -> dict[int, np.ndarray]:
    """Compute content-hash-cached L2-normalized embeddings keyed by TMDB movie ID."""
    cache = _load_cache(cache_path)
    result: dict[int, np.ndarray] = {}
    pending_ids: list[int] = []
    pending_hashes: list[str] = []
    pending_texts: list[str] = []

    for item in items:
        mid = int(item.get("id") or 0)
        if not mid or mid in result:
            continue
        text = build_item_text(item)
        if not text:
            continue
        h = _text_hash(provider, dims, text)
        cached = cache.get(h)
        if isinstance(cached, list) and len(cached) == dims:
            result[mid] = _l2_normalize(np.asarray(cached, dtype=np.float32))
        else:
            pending_ids.append(mid)
            pending_hashes.append(h)
            pending_texts.append(text)

    if pending_texts:
        if embed_fn is not None:
            new_vecs = embed_fn(pending_texts, dims)
        elif provider.startswith("gemini"):
            new_vecs = _embed_gemini_batch(pending_texts, dims, model=provider, task_type="RETRIEVAL_DOCUMENT")
        elif provider in ("bge-m3", "BAAI/bge-m3"):
            new_vecs = _embed_bge_m3(pending_texts, dims)
        else:
            raise ValueError(f"Unsupported embedding provider: {provider!r}")

        for mid, h, vec in zip(pending_ids, pending_hashes, new_vecs):
            normed = _l2_normalize(np.asarray(vec, dtype=np.float32))
            result[mid] = normed
            cache[h] = [round(float(x), 6) for x in normed.tolist()]
        _save_cache(cache_path, cache)

    return result


def export_quantized(
    emb_map: dict[int, np.ndarray],
    out_bin: str | Path,
    out_idx: str | Path,
) -> dict[str, Any]:
    """Export per-row scaled int8 matrix + JSON index for compact offline TV/browser dot products."""
    ids = sorted(int(k) for k in emb_map.keys())
    if not ids:
        raise ValueError("Cannot export empty embedding map")
    dims = int(emb_map[ids[0]].shape[0])
    q_mat = np.zeros((len(ids), dims), dtype=np.int8)
    scales: list[float] = []
    for row_idx, mid in enumerate(ids):
        vec = _l2_normalize(emb_map[mid])
        max_abs = float(np.max(np.abs(vec)))
        scale = max_abs / 127.0 if max_abs > 1e-12 else 1.0
        q_mat[row_idx] = np.clip(np.round(vec / scale), -127, 127).astype(np.int8)
        scales.append(round(scale, 8))

    bin_p = Path(out_bin)
    idx_p = Path(out_idx)
    bin_p.parent.mkdir(parents=True, exist_ok=True)
    idx_p.parent.mkdir(parents=True, exist_ok=True)
    bin_p.write_bytes(q_mat.tobytes())
    meta = {"ids": ids, "dims": dims, "count": len(ids), "scales": scales}
    idx_p.write_text(json.dumps(meta, separators=(",", ":")), encoding="utf-8")
    return meta


def load_quantized(bin_path: str | Path, idx_path: str | Path) -> dict[int, np.ndarray]:
    """Load quantized int8 slice back into L2-normalized float32 vectors."""
    meta = json.loads(Path(idx_path).read_text(encoding="utf-8"))
    ids = [int(i) for i in meta["ids"]]
    dims = int(meta["dims"])
    scales = np.asarray(meta["scales"], dtype=np.float32)
    if dims <= 0 or dims > 4096 or len(ids) != len(scales):
        raise ValueError("Invalid quantized embedding index metadata")
    buf = Path(bin_path).read_bytes()
    expected_bytes = len(ids) * dims
    if len(buf) != expected_bytes:
        raise ValueError(f"Quantized embedding size mismatch: expected {expected_bytes} bytes, got {len(buf)}")
    raw = np.frombuffer(buf, dtype=np.int8).reshape((len(ids), dims))
    out: dict[int, np.ndarray] = {}
    for row_idx, mid in enumerate(ids):
        out[mid] = _l2_normalize(raw[row_idx].astype(np.float32) * scales[row_idx])
    return out


def benchmark_retrieval(
    emb_map: dict[int, np.ndarray],
    golden_path: str | Path,
    *,
    query_emb_map: dict[str, np.ndarray] | None = None,
    provider: str = DEFAULT_PROVIDER,
    dims: int | None = None,
    ks: tuple[int, ...] = (5, 10),
) -> dict[str, dict[str, float]]:
    """Measure Recall@K and MRR separately for te/hi/en and overall on a hand-curated golden set."""
    golden = json.loads(Path(golden_path).read_text(encoding="utf-8"))
    ids = sorted(emb_map.keys())
    mat = np.stack([_l2_normalize(emb_map[i]) for i in ids], axis=0)
    inferred_dims = dims or int(mat.shape[1])

    if query_emb_map is None:
        queries = [str(row["query"]) for row in golden]
        if provider.startswith("gemini"):
            q_vecs = _embed_gemini_batch(queries, inferred_dims, model=provider, task_type="RETRIEVAL_QUERY")
        elif provider in ("bge-m3", "BAAI/bge-m3"):
            q_vecs = _embed_bge_m3(queries, inferred_dims)
        else:
            raise ValueError(f"Unsupported provider for query embedding: {provider!r}")
        query_emb_map = {q: _l2_normalize(np.asarray(v, dtype=np.float32)) for q, v in zip(queries, q_vecs)}

    buckets: dict[str, list[dict[str, float]]] = {}
    for row in golden:
        lang = str(row.get("lang") or "all").lower()
        q = str(row["query"])
        rel = {int(x) for x in row["relevant_ids"]}
        qv = _l2_normalize(query_emb_map[q])
        scores = mat @ qv
        order = np.argsort(-scores)
        ranked_ids = [ids[int(idx)] for idx in order]

        metrics: dict[str, float] = {}
        for k in ks:
            top_k = set(ranked_ids[:k])
            metrics[f"recall@{k}"] = len(top_k & rel) / max(len(rel), 1)
        rr = 0.0
        for pos, mid in enumerate(ranked_ids, start=1):
            if mid in rel:
                rr = 1.0 / pos
                break
        metrics["mrr"] = rr
        buckets.setdefault(lang, []).append(metrics)
        buckets.setdefault("overall", []).append(metrics)

    summary: dict[str, dict[str, float]] = {}
    for lang, rows in buckets.items():
        keys = rows[0].keys()
        summary[lang] = {k: round(sum(r[k] for r in rows) / len(rows), 4) for k in keys}
    return summary
