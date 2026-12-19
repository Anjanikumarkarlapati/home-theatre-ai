"""Contract tests for the reusable Agent Reach source layer (offline only)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

import agent_reach_sources as ars


def test_channel_catalog_is_unique_and_social_is_a_subset() -> None:
    names = [spec.name for spec in ars.CHANNELS]
    assert len(names) == len(set(names))
    assert set(ars.SOCIAL_CHANNELS) <= set(names)
    assert "web" in names and "github" in names
    for spec in ars.CHANNELS:
        assert spec.actions, f"{spec.name} has no actions"


def test_build_command_validates_channel_and_action() -> None:
    with pytest.raises(ValueError):
        ars.build_command("nope", "read", binary="agent-reach")
    with pytest.raises(ValueError):
        ars.build_command("youtube", "nope", binary="agent-reach")
    argv = ars.build_command("youtube", "search", "telugu ott", binary="agent-reach")
    assert argv == ["agent-reach", "youtube", "search", "telugu ott"]


def test_normalize_items_handles_envelope_and_bare_list() -> None:
    payload = {"ok": True, "items": [{"title": "A", "url": "u", "text": "body", "extra": 1}]}
    items = ars.normalize_items(payload)
    assert items[0]["title"] == "A"
    assert items[0]["text"] == "body"
    assert items[0]["raw"]["extra"] == 1

    bare = ars.normalize_items([{"title": "B"}, "junk"])
    assert len(bare) == 1 and bare[0]["title"] == "B"
    assert bare[0]["url"] == ""


def test_run_channel_reports_need_setup_without_binary(monkeypatch) -> None:
    monkeypatch.setattr(ars, "resolve_binary", lambda *a, **k: None)
    result = ars.run_channel("reddit", "search", "telugu")
    assert result.ok is False
    assert result.error_code == "NEED_SETUP"
    assert "agent-reach" in (result.hint or "")


def _fake_proc(stdout: str, returncode: int = 0, stderr: str = ""):
    class Proc:
        pass

    proc = Proc()
    proc.stdout = stdout
    proc.returncode = returncode
    proc.stderr = stderr
    return proc


def test_run_channel_parses_normal_payload(monkeypatch) -> None:
    payload = {"ok": True, "items": [{"title": "Evaru", "url": "https://x", "text": "buzz"}]}
    monkeypatch.setattr(ars, "resolve_binary", lambda *a, **k: "agent-reach")
    monkeypatch.setattr(ars.subprocess, "run", lambda *a, **k: _fake_proc(json.dumps(payload)))
    result = ars.run_channel("reddit", "search", "evaru")
    assert result.ok is True
    assert result.items[0]["title"] == "Evaru"


def test_run_channel_maps_upstream_errors(monkeypatch) -> None:
    monkeypatch.setattr(ars, "resolve_binary", lambda *a, **k: "agent-reach")
    payload = {"ok": False, "error": {"code": "RATE_LIMITED", "hint": "wait 30s"}}
    monkeypatch.setattr(ars.subprocess, "run", lambda *a, **k: _fake_proc(json.dumps(payload)))
    result = ars.run_channel("twitter", "search", "test")
    assert result.ok is False
    assert result.error_code == "RATE_LIMITED"
    assert "30" in (result.hint or "")


def test_run_channel_maps_bad_json_to_upstream_broken(monkeypatch) -> None:
    monkeypatch.setattr(ars, "resolve_binary", lambda *a, **k: "agent-reach")
    monkeypatch.setattr(ars.subprocess, "run", lambda *a, **k: _fake_proc("not json at all"))
    result = ars.run_channel("web", "search", "x")
    assert result.ok is False
    assert result.error_code == "UPSTREAM_BROKEN"


def test_extract_mentions_is_word_bounded_and_deterministic() -> None:
    items = [
        {"title": "Evaru is a great thriller", "text": ""},
        {"title": "", "text": "people keep saying evaru is underrated"},
        {"title": "Evaru", "text": "again"},
        {"title": "NotRelated", "text": "evaru"},
    ]
    hits = ars.extract_mentions(items, ["Evaru", "HIT"])
    assert hits["Evaru"] == 4
    assert "HIT" not in hits  # too short to be a safe needle


def test_merge_mentions_and_snapshot(tmp_path: Path, monkeypatch) -> None:
    assert ars.merge_mentions({"A": 1}, None, {"A": 2, "B": 3}) == {"A": 3, "B": 3}
    assert ars.merge_mentions({"A": "x"}, {"A": 1}) == {"A": 1}

    snapshot = tmp_path / "snap.json"
    snapshot.write_text(json.dumps({"mentions": {"Evaru": 4}}), encoding="utf-8")
    monkeypatch.setenv("HT_AGENT_REACH_SNAPSHOT", str(snapshot))
    assert ars.load_snapshot() == {"Evaru": 4}

    snapshot.write_text("not json", encoding="utf-8")
    assert ars.load_snapshot() == {}


def test_status_report_is_offline_and_complete() -> None:
    report = ars.status_report()
    assert "installed" in report
    assert len(report["channels"]) == len(ars.CHANNELS)


def test_modern_watchlist_and_item_filter_enforce_2000_floor() -> None:
    assert ars.MIN_RELEASE_YEAR == 2000
    assert ars.CURATED_MODERN_WATCHLIST
    assert all(entry["year"] >= 2000 for entry in ars.CURATED_MODERN_WATCHLIST)
    for lang in ("te", "hi", "en"):
        titles = ars.watchlist_titles(lang=lang)
        assert len(titles) >= 15
    assert "Laapataa Ladies" in ars.watchlist_titles(lang="hi")
    assert "Lucky Baskhar" in ars.watchlist_titles(lang="te")
    assert "Dune: Part Two" in ars.watchlist_titles(lang="en")

    items = [
        {"title": "Modern TE", "raw": {"release_date": "2024-10-31"}},
        {"title": "Old TE", "raw": {"release_date": "1991-08-18"}},
        {"title": "Old HI", "raw": {"year": 1995}},
        {"title": "Old EN", "raw": {"release_year": "1999"}},
        {"title": "Reddit thread without release year", "raw": {}},
    ]
    kept = ars.filter_modern_items(items)
    assert [i["title"] for i in kept] == ["Modern TE", "Reddit thread without release year"]
    strict_kept = ars.filter_modern_items(items, strict=True)
    assert [i["title"] for i in strict_kept] == ["Modern TE"]
