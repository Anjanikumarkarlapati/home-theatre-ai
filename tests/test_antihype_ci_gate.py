"""Tests for tools/eval_antihype_recsys.py CI gate (MACR anti-hype, calibration, zero leakage)."""

from __future__ import annotations

import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tools import eval_antihype_recsys as gate


def test_real_exported_catalog_passes_antihype_ci_gate():
    catalog = json.loads(gate.CATALOG_PATH.read_text(encoding="utf-8"))
    meta = json.loads(gate.META_PATH.read_text(encoding="utf-8")) if gate.META_PATH.exists() else {}
    report = gate.evaluate_catalog(catalog, meta)

    assert report["catalog_size"] >= 500
    assert report["pre_2000_count"] == 0
    assert report["genre_coverage"] >= 0.50
    assert report["diversity_score"] >= 0.30
    assert report["hidden_gems_pool"] >= 8
    assert len(report["personas"]) >= 3

    for persona in report["personas"]:
        assert persona["disliked_leaks"] == 0
        assert persona["abandoned_leaks"] == 0
        assert persona["mean_pop_propensity"] < persona["baseline_pop_propensity"]
        assert persona["max_director_repeat"] <= gate.DIRECTOR_CAP
        assert persona["calibrated_kl"] <= persona["greedy_kl"] + 0.05


def test_antihype_ranker_strictly_blocks_disliked_and_abandoned_and_caps_directors():
    synthetic = [
        {
            "id": 100 + i,
            "title": f"DirectorA Thriller {i}",
            "year": 2023,
            "is_released": True,
            "original_language": "te",
            "genres": ["Thriller", "Mystery"],
            "director": "Auteur One",
            "rating": 8.1,
            "vote_count": 120,
            "popularity": 12.0,
        }
        for i in range(6)
    ] + [
        {
            "id": 200 + i,
            "title": f"Mega Hype Blockbuster {i}",
            "year": 2024,
            "is_released": True,
            "original_language": "te",
            "genres": ["Action"],
            "director": f"BigDir {i}",
            "rating": 7.4,
            "vote_count": 25000,
            "popularity": 950.0,
        }
        for i in range(6)
    ] + [
        {
            "id": 300 + i,
            "title": f"Indie SciFi Gem {i}",
            "year": 2022,
            "is_released": True,
            "original_language": "en",
            "genres": ["Science Fiction", "Drama"],
            "director": f"IndieDir {i}",
            "rating": 8.2,
            "vote_count": 180,
            "popularity": 15.0,
        }
        for i in range(6)
    ]

    recs = gate.rank_true_taste_antihype(
        synthetic,
        liked_ids={100},
        disliked_ids={200, 101},
        abandoned_ids={201, 300},
        target_genres={"thriller": 0.5, "science fiction": 0.5},
        preferred_langs={"te", "en"},
        top_k=10,
        calibrate=True,
    )
    rec_ids = [int(m["id"]) for m in recs]
    assert 100 not in rec_ids
    assert 200 not in rec_ids and 101 not in rec_ids
    assert 201 not in rec_ids and 300 not in rec_ids
    auteur_count = sum(1 for m in recs if m.get("director") == "Auteur One")
    assert auteur_count <= gate.DIRECTOR_CAP
    # Top 4 should favor craft-matched indie gems over mega-hype action blockbusters
    top4_ids = rec_ids[:4]
    assert not any(mid >= 200 and mid < 300 for mid in top4_ids)


def test_antihype_normalizes_science_fiction_and_scifi_synonyms():
    assert gate.normalize_genre("Science Fiction") == "sci-fi"
    assert gate.normalize_genre("Sci-Fi") == "sci-fi"
    catalog = json.loads(gate.CATALOG_PATH.read_text(encoding="utf-8"))
    meta = json.loads(gate.META_PATH.read_text(encoding="utf-8")) if gate.META_PATH.exists() else {}
    report = gate.evaluate_catalog(catalog, meta)
    scifi_persona = next(p for p in report["personas"] if p["persona"] == "telugu_noir_and_scifi_auteur")
    assert scifi_persona["target_genre_recall"] >= 0.99
    assert scifi_persona["calibrated_kl"] < 0.60
    assert scifi_persona["ild"] > 0.30
