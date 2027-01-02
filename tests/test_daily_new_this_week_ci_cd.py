"""Tests for the Daily 12:00 AM IST 'New This Week · Telugu & Dubbed' pipeline & CI/CD."""

from __future__ import annotations

import json
import re
from pathlib import Path

from ott_freshness import ist_today
from tools.export_web_catalog import export_web_catalog
from tools.verify_daily_new_this_week import verify_daily_new_this_week

REPO_ROOT = Path(__file__).resolve().parents[1]
DAILY_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "daily-new-this-week.yml"
DEPLOY_PAGES_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "deploy-pages.yml"
ROOT_VERCEL_JSON = REPO_ROOT / "vercel.json"
WEB_VERCEL_JSON = REPO_ROOT / "web" / "vercel.json"


def test_daily_12am_ist_workflow_schedule_and_security_contract() -> None:
    text = DAILY_WORKFLOW.read_text(encoding="utf-8")

    # Exact 12:00 AM IST (18:30 UTC) + idempotent 12:30 AM IST catch-up (19:00 UTC)
    assert 'cron: "30 18 * * *"' in text
    assert 'cron: "0 19 * * *"' in text
    assert "workflow_dispatch:" in text

    # Top-level least-privilege permissions & zero unpinned actions
    assert re.search(r"(?m)^permissions:\s*\n\s+contents:\s*read\b", text)
    assert "persist-credentials: false" in text
    assert "tools/export_web_catalog.py --use-ist-today" in text
    assert "tools/verify_daily_new_this_week.py --require-today-ist" in text

    # Ensure no direct untrusted interpolation inside run: steps
    assert "${{ inputs." not in text.split("run:")[-1]
    for uses_match in re.finditer(r"uses:\s*([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)@([^\s#]+)", text):
        ref = uses_match.group(2)
        assert re.fullmatch(r"[0-9a-f]{40}", ref), f"Action must be SHA-pinned: {uses_match.group(0)}"

    # Ensure GitHub Pages deploys automatically after the 12:00 AM IST daily commit
    deploy_text = DEPLOY_PAGES_WORKFLOW.read_text(encoding="utf-8")
    assert "Daily 12 AM IST New This Week (Telugu & Dubbed)" in deploy_text


def test_vercel_headers_enforce_meta_revalidation_and_stay_synced() -> None:
    root_raw = ROOT_VERCEL_JSON.read_text(encoding="utf-8")
    web_raw = WEB_VERCEL_JSON.read_text(encoding="utf-8")
    assert root_raw == web_raw, "vercel.json and web/vercel.json must remain byte-for-byte identical"

    cfg = json.loads(root_raw)
    sources = {entry["source"]: {h["key"]: h["value"] for h in entry["headers"]} for entry in cfg["headers"]}
    assert "/data/meta.json" in sources
    assert "max-age=0" in sources["/data/meta.json"]["Cache-Control"]
    assert "must-revalidate" in sources["/data/meta.json"]["Cache-Control"]
    assert r"/data/(.*)\.json" in sources


def test_verify_daily_new_this_week_passes_valid_fixture_and_catches_stale_or_bad_data(tmp_path: Path) -> None:
    today = ist_today().isoformat()
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True)
    seen_path = tmp_path / "ott_seen_dates.json"

    te_movie = {
        "id": 1001,
        "title": "Midnight Telugu Thriller",
        "year": "2026",
        "release_date": today,
        "is_released": True,
        "lang_code": "te",
        "original_language": "te",
        "is_dub": False,
        "platforms": ["Prime Video"],
        "actions": [
            {
                "platform": "Prime Video",
                "launch_url": "https://www.primevideo.com/detail/midnight-thriller",
                "is_direct": True,
            }
        ],
        "categories": ["telugu"],
        "genres": ["Thriller"],
    }
    dub_movie = {
        "id": 1002,
        "title": "Malayalam Hit (Telugu Dub)",
        "year": "2026",
        "release_date": today,
        "is_released": True,
        "lang_code": "ml",
        "original_language": "ml",
        "is_dub": True,
        "dub_lang": "te",
        "platforms": ["Aha"],
        "actions": [
            {
                "platform": "Aha",
                "launch_url": "https://www.aha.video/movie/malayalam-hit",
                "is_direct": True,
            }
        ],
        "categories": ["telugu_dubbed"],
        "genres": ["Drama"],
    }
    catalog = [te_movie, dub_movie]
    meta = {
        "build_day": today,
        "total_movies": 1320,
        "counts_by_lang": {"te": 420, "hi": 450, "en": 450},
        "new_this_week": [1001, 1002],
        "released_today": [1001, 1002],
        "new_this_week_fallback": False,
        "new_this_week_window": {
            "today": today,
            "week_start": today,
            "window_days": 7,
            "ott_verified_count": 2,
            "today_count": 2,
            "dubbed_count": 1,
            "fallback_used": False,
        },
    }

    (data_dir / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
    (data_dir / "catalog.json").write_text(json.dumps(catalog), encoding="utf-8")
    (data_dir / "catalog-te.json").write_text(json.dumps([te_movie]), encoding="utf-8")
    (data_dir / "catalog-dubs.json").write_text(json.dumps([dub_movie]), encoding="utf-8")
    seen_path.write_text(
        json.dumps({"items": {"1001": {"first_seen": today, "last_seen": today}}}),
        encoding="utf-8",
    )

    ok_report = verify_daily_new_this_week(
        data_dir=data_dir,
        seen_path=seen_path,
        require_today_ist=True,
        min_total_movies=2,
        min_telugu_movies=1,
    )
    assert ok_report["ok"] is True, ok_report["errors"]
    assert ok_report["errors"] == []

    # 1. Stale build_day must fail when require_today_ist=True
    stale_meta = dict(meta, build_day="2025-01-01")
    (data_dir / "meta.json").write_text(json.dumps(stale_meta), encoding="utf-8")
    stale_report = verify_daily_new_this_week(
        data_dir=data_dir,
        seen_path=seen_path,
        require_today_ist=True,
        min_total_movies=2,
        min_telugu_movies=1,
    )
    assert stale_report["ok"] is False
    assert any("Stale meta.build_day" in err for err in stale_report["errors"])

    # 2. Non-Telugu leak & unsafe URL must fail
    bad_movie = dict(
        te_movie,
        id=1003,
        lang_code="en",
        original_language="en",
        is_dub=False,
        actions=[{"platform": "Prime Video", "launch_url": "http://127.0.0.1/bad", "is_direct": True}],
    )
    (data_dir / "meta.json").write_text(
        json.dumps(dict(meta, new_this_week=[1001, 1003])),
        encoding="utf-8",
    )
    (data_dir / "catalog.json").write_text(json.dumps([te_movie, dub_movie, bad_movie]), encoding="utf-8")
    (data_dir / "catalog-te.json").write_text(json.dumps([te_movie, bad_movie]), encoding="utf-8")
    leak_report = verify_daily_new_this_week(
        data_dir=data_dir,
        seen_path=seen_path,
        require_today_ist=True,
        min_total_movies=2,
        min_telugu_movies=1,
    )
    assert leak_report["ok"] is False
    assert any("Non-Telugu/non-dubbed" in err for err in leak_report["errors"])
    assert any("Unsafe action launch_url" in err for err in leak_report["errors"])


def test_export_web_catalog_use_ist_today_advances_build_day_and_stamps_refresh(tmp_path: Path) -> None:
    out_dir = tmp_path / "out"
    today = ist_today().isoformat()
    summary = export_web_catalog(
        index_html_path=REPO_ROOT / "index.html",
        out_dir=out_dir,
        use_ist_today=True,
    )
    assert summary["build_day"] >= today
    meta_path = out_dir / "meta.json"
    assert meta_path.exists()
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    assert meta["build_day"] >= today
    assert meta["new_this_week_window"]["today"] >= today
    assert meta.get("daily_refresh_at")
    assert meta.get("daily_refresh_ist", "").endswith("+05:30")
    assert (out_dir / "catalog-te.json").exists()
    assert (out_dir / "catalog-dubs.json").exists()


def test_weekly_update_avoids_midnight_cron_collision_brittle_greps_and_ignore_drift() -> None:
    weekly_text = (REPO_ROOT / ".github" / "workflows" / "weekly-update.yml").read_text(encoding="utf-8")
    daily_text = DAILY_WORKFLOW.read_text(encoding="utf-8")

    # Daily 12 AM IST workflow exclusively owns 30 18 * * *
    assert 'cron: "30 18 * * *"' in daily_text
    assert 'cron: "30 18 * * *"' not in weekly_text

    # No brittle rotating movie title greps in CI gates
    assert "Definitely, Maybe" not in weekly_text
    assert "The Girl Next Door" not in weekly_text

    # Explicit pipeline test allowlist instead of 40+ --ignore= exclusions
    assert weekly_text.count("--ignore=") < 5
