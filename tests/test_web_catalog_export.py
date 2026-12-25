"""Tests for tools/export_web_catalog.py static JSON catalog export."""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "web" / "public" / "data"


def _load_json(name: str):
    path = DATA_DIR / name
    assert path.exists(), f"Missing exported file: {path}"
    return json.loads(path.read_text(encoding="utf-8"))


def test_all_five_catalog_files_exist():
    for name in ("meta.json", "catalog.json", "catalog-te.json", "catalog-hi.json", "catalog-en.json"):
        path = DATA_DIR / name
        assert path.exists(), f"Expected {path} to exist"
        assert path.stat().st_size > 20, f"Expected {path} to be non-empty"


def test_meta_schema_and_build_day():
    meta = _load_json("meta.json")
    assert "build_day" in meta and isinstance(meta["build_day"], str) and len(meta["build_day"]) >= 10
    assert "total_movies" in meta and meta["total_movies"] > 0
    assert "counts_by_lang" in meta
    for lang in ("te", "hi", "en"):
        assert meta["counts_by_lang"].get(lang, 0) > 0, f"Expected movies for lang={lang}"
    for key in ("menu", "new_arrivals", "classics_2000s", "monthly", "classifier_model"):
        assert key in meta, f"Missing meta key: {key}"


def test_catalog_year_floor_and_no_duplicates():
    catalog = _load_json("catalog.json")
    assert isinstance(catalog, list) and len(catalog) > 0
    seen_ids: set[int] = set()
    for mv in catalog:
        mid = int(mv["id"])
        assert mid > 0, f"Invalid TMDB id: {mv}"
        assert mid not in seen_ids, f"Duplicate TMDB id: {mid}"
        seen_ids.add(mid)
        year = int(str(mv.get("year") or mv.get("release_date") or "")[:4])
        assert year >= 2000, f"Pre-2000 movie leaked: {mv.get('title')} ({year})"
        assert mv.get("is_released") is True, f"Unreleased movie leaked: {mv.get('title')}"
        for required in (
            "bayesian_quality",
            "moods",
            "genres",
            "platforms",
            "actions",
            "social",
            "classifier",
        ):
            assert required in mv, f"Movie {mv.get('title')} missing {required}"


def test_language_splits_cover_all_three_languages():
    all_items = _load_json("catalog.json")
    all_ids = {int(m["id"]) for m in all_items}
    te = _load_json("catalog-te.json")
    hi = _load_json("catalog-hi.json")
    en = _load_json("catalog-en.json")

    assert len(te) > 0
    assert len(hi) > 0
    assert len(en) > 0

    for label, subset, code in (("te", te, "te"), ("hi", hi, "hi"), ("en", en, "en")):
        sub_ids = set()
        for mv in subset:
            mid = int(mv["id"])
            assert mid in all_ids, f"{label} movie {mid} not in catalog.json"
            assert mid not in sub_ids, f"Duplicate ID {mid} in catalog-{label}.json"
            sub_ids.add(mid)
            if code == "te":
                assert (mv.get("lang_code") or "").lower() == "te" or bool(mv.get("is_dubbed"))
            else:
                assert (mv.get("lang_code") or "").lower() == code
            year = int(str(mv.get("year") or mv.get("release_date") or "")[:4])
            assert year >= 2000
