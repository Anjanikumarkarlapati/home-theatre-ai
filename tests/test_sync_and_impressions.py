"""TDD tests for Task 6: single-profile Supabase pgvector schema, RLS, SyncAdapter, and ImpressionLogger."""

from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import generate_feed as gf

MIGRATION = ROOT / "supabase" / "migrations" / "20261219_single_profile_recsys.sql"


def test_sql_migration_declares_six_rls_tables_without_open_writes() -> None:
    assert MIGRATION.exists(), "Migration SQL missing"
    sql = MIGRATION.read_text(encoding="utf-8")
    tables = (
        "profiles",
        "user_events",
        "impressions",
        "profile_model_state",
        "catalog_embeddings",
        "custom_items",
    )
    for t in tables:
        assert re.search(rf"CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.{t}\b", sql, re.IGNORECASE), t
        assert re.search(rf"ALTER\s+TABLE\s+public\.{t}\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY", sql, re.IGNORECASE), t
    assert "halfvec(768)" in sql
    assert "USING (true)" not in sql.replace("SELECT", "") or not re.search(r"FOR\s+(INSERT|UPDATE|DELETE|ALL)[^;]*USING\s*\(\s*true\s*\)", sql, re.IGNORECASE)
    sql_code = "\n".join(line for line in sql.splitlines() if not line.strip().startswith("--"))
    assert not re.search(r"USING\s+hnsw", sql_code, re.IGNORECASE)
    assert "'primary'" in sql


def test_sync_adapter_offline_queue_and_impression_dedupe(tmp_path: Path) -> None:
    pw = pytest.importorskip("playwright.sync_api")
    movies = [
        {
            "id": 2001,
            "title": "Alpha",
            "genres": ["Thriller"],
            "moods": ["thriller"],
            "original_language": "te",
            "lang_code": "te",
            "vote_average": 7.5,
            "vote_count": 100,
            "release_date": "2025-05-01",
            "platforms": ["Netflix"],
        }
    ]
    cat = {
        "year": 2026,
        "current_month": 12,
        "hero": movies[0],
        "fresh_ott": movies,
        "social_trending": movies,
        "classics_2000s": [],
        "edge_of_seat": movies,
        "new_arrivals": movies,
        "genre_expansion": [],
        "mood_rails": {"thriller": movies},
        "monthly": {"12": movies},
    }
    html_path = tmp_path / "index.html"
    html_path.write_text(gf.render_html(cat), encoding="utf-8")
    errors: list[str] = []
    with pw.sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(html_path.as_uri(), wait_until="domcontentloaded")
        out = page.evaluate("""async () => {
            localStorage.clear();
            const q1 = SyncAdapter.enqueue({ client_event_id: "ev-1", type: "rate", itemId: 2001, value: 5 });
            const q2 = SyncAdapter.enqueue({ client_event_id: "ev-1", type: "rate", itemId: 2001, value: 5 });
            const flushed = await SyncAdapter.flush();
            ImpressionLogger.log("taste_home", 0, 2001, 2.4, "stage0-v1", false);
            ImpressionLogger.log("taste_home", 0, 2001, 2.4, "stage0-v1", false);
            ImpressionLogger.markClicked("taste_home", 2001);
            const imps = ImpressionLogger.getAll();
            return {
                queueLen: SyncAdapter.getQueue().length,
                q1, q2,
                flushed,
                impCount: imps.length,
                impClicked: imps[0] ? imps[0].clicked : false,
                profileId: imps[0] ? imps[0].profile_id : "",
            };
        }""")
        browser.close()
    assert errors == []
    assert out["queueLen"] == 1
    assert out["flushed"]["status"] == "offline_unconfigured"
    assert out["impCount"] == 1
    assert out["impClicked"] is True
    assert out["profileId"] == "primary"
