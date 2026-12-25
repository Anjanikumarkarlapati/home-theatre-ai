"""TDD tests for Task 2: Gemini header auth, grounded prompt, content-hash cache, and duplicate propagation."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from unittest.mock import MagicMock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import gemini_enrich as ge
import telugu_classifier as tc


def _mock_response(payload_items: list[dict]) -> MagicMock:
    resp = MagicMock()
    resp.raise_for_status.return_value = None
    resp.json.return_value = {
        "candidates": [{"content": {"parts": [{"text": json.dumps(payload_items)}]}}]
    }
    return resp


def test_api_key_sent_in_header_not_url(monkeypatch) -> None:
    captured: list[tuple[str, dict]] = []

    def fake_post(url, **kwargs):
        captured.append((url, kwargs))
        return _mock_response([
            {"id": 101, "language": "te", "is_dub": False, "moods": ["thriller"], "why": "Tight pacing through rural mystery."}
        ])

    monkeypatch.setattr(ge.requests, "post", fake_post)
    result = ge._call_gemini("SECRET_TEST_KEY", [{"id": 101, "title": "Test", "original_language": "te", "overview": "A detective investigates.", "director": "Dir X", "cast": "Actor A"}])
    assert result and result[0]["id"] == 101
    url, kwargs = captured[0]
    assert "key=" not in url
    assert "params" not in kwargs or "key" not in (kwargs.get("params") or {})
    assert kwargs["headers"]["x-goog-api-key"] == "SECRET_TEST_KEY"


def test_prompt_includes_overview_director_cast(monkeypatch) -> None:
    sent_bodies: list[dict] = []

    def fake_post(url, **kwargs):
        sent_bodies.append(kwargs["json"])
        return _mock_response([
            {"id": 102, "language": "te", "is_dub": False, "moods": ["family"], "why": "Warm sibling drama set in Vizag."}
        ])

    monkeypatch.setattr(ge.requests, "post", fake_post)
    ge._call_gemini("K", [{
        "id": 102,
        "title": "Harbour Lights",
        "original_language": "te",
        "overview": "Two brothers reunite in Visakhapatnam.",
        "director": "Sekhar Kammula",
        "cast": "Nani, Sai Pallavi",
    }])
    prompt_text = sent_bodies[0]["contents"][0]["parts"][0]["text"]
    assert "Two brothers reunite in Visakhapatnam." in prompt_text
    assert "Sekhar Kammula" in prompt_text
    assert "Nani, Sai Pallavi" in prompt_text


def test_content_hash_cache_skips_unchanged_items_and_propagates_why(monkeypatch, tmp_path) -> None:
    calls = 0

    def fake_post(url, **kwargs):
        nonlocal calls
        calls += 1
        return _mock_response([
            {"id": 201, "language": "te", "is_dub": False, "moods": ["comedy"], "why": "Sharp dialogue and brisk timing."}
        ])

    monkeypatch.setenv("GEMINI_API_KEY", "TEST_KEY")
    monkeypatch.setattr(ge.requests, "post", fake_post)
    monkeypatch.setattr(ge, "_SLEEP_BETWEEN_BATCHES", 0.0)
    cache_file = tmp_path / ".gemini_cache.json"

    dup_a = {"id": 201, "title": "Laugh Riot", "original_language": "te", "release_date": "2025-04-01", "overview": "Roommates bluff their way through town.", "director": "Anudeep", "cast": "Naveen"}
    dup_b = dict(dup_a)
    catalog = {"fresh_ott": [dup_a], "mood_rails": {"comedy": [dup_b]}, "classics_2000s": [], "social_trending": [], "monthly": {}}

    ge.apply_gemini_enrichment(catalog, cache_path=str(cache_file))
    assert calls == 1
    assert dup_a["why"] == "Sharp dialogue and brisk timing."
    assert dup_b["why"] == "Sharp dialogue and brisk timing."
    assert cache_file.exists()

    dup_c = dict(dup_a)
    dup_c.pop("why", None)
    catalog2 = {"fresh_ott": [dup_c], "mood_rails": {}, "classics_2000s": [], "social_trending": [], "monthly": {}}
    ge.apply_gemini_enrichment(catalog2, cache_path=str(cache_file))
    assert calls == 1
    assert dup_c["why"] == "Sharp dialogue and brisk timing."


def test_missing_overview_regional_cold_item_safe(monkeypatch, tmp_path) -> None:
    def fake_post(url, **kwargs):
        return _mock_response([
            {"id": 301, "language": "te", "is_dub": True, "moods": ["drama"], "why": "Grounded village drama."}
        ])

    monkeypatch.setenv("GEMINI_API_KEY", "TEST_KEY")
    monkeypatch.setattr(ge.requests, "post", fake_post)
    item = {"id": 301, "title": "Cold Local Film", "original_language": "te", "release_date": "2026-11-01"}
    catalog = {"fresh_ott": [item], "mood_rails": {}, "classics_2000s": [], "social_trending": [], "monthly": {}}
    _, status = ge.apply_gemini_enrichment(catalog, cache_path=str(tmp_path / ".gc.json"))
    assert "enriched" in status
    # Without overview/director/cast evidence, do not assert is_dub=True blindly.
    assert item["is_dub"] is None


def test_diversify_strips_leading_articles() -> None:
    movies = [
        {"id": 1, "title": "The Dark Knight"},
        {"id": 2, "title": "The Departed"},
        {"id": 3, "title": "The Batman"},
        {"id": 4, "title": "Inception"},
    ]
    out = ge._diversify(movies, max_per_franchise=2)
    assert [m["id"] for m in out] == [1, 2, 3, 4]


def test_classify_catalog_propagates_why_across_duplicates() -> None:
    a = {"id": 401, "title": "Mirror Pick", "original_language": "te", "genre_ids": [53], "overview": "A thriller with twists.", "why": "Tight suspense with zero filler.", "platforms": ["Netflix"]}
    b = {"id": 401, "title": "Mirror Pick", "original_language": "te", "genre_ids": [53], "overview": "A thriller with twists.", "platforms": ["Netflix"]}
    catalog = {"fresh_ott": [a], "mood_rails": {"thriller": [b]}, "monthly": {}}
    tc.classify_catalog(catalog)
    assert b.get("why") == "Tight suspense with zero filler."
