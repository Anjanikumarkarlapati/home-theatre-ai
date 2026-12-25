"""TDD Playwright tests for Task 3: uncapped single-profile ProfileStore, migration, JSON/CSV import."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import generate_feed as gf


def _minimal_catalog() -> dict:
    movies = [
        {
            "id": 100001 + i,
            "title": "RRR" if i == 0 else ("The Dark Knight" if i == 1 else f"Movie {i}"),
            "release_date": f"{2022 if i == 0 else (2008 if i == 1 else 2024)}-03-25",
            "vote_average": 7.5,
            "vote_count": 200,
            "popularity": 10.0,
            "genre_ids": [28, 18],
            "original_language": "te" if i % 2 == 0 else "en",
            "lang_code": "te" if i % 2 == 0 else "en",
            "platforms": ["Netflix"],
            "moods": ["thriller"],
            "mood_scores": {"thriller": 0.8},
            "edge_score": 80,
            "telugu_conf": 90 if i % 2 == 0 else 0,
            "overview": "Test overview.",
            "director": "Dir A",
            "cast": "Actor A",
        }
        for i in range(130)
    ]
    return {
        "year": 2026,
        "current_month": 12,
        "hero": movies[0],
        "fresh_ott": movies[:20],
        "social_trending": movies[:10],
        "classics_2000s": [],
        "edge_of_seat": movies[:10],
        "new_arrivals": movies[:10],
        "genre_expansion": [],
        "mood_rails": {"thriller": movies[:20]},
        "monthly": {"12": movies},
    }


@pytest.fixture(scope="module")
def built_page(tmp_path_factory):
    out = tmp_path_factory.mktemp("ps") / "index.html"
    cat = _minimal_catalog()
    html = gf.render_html(cat)
    out.write_text(html, encoding="utf-8")
    return out


def test_migration_preserves_125_ratings_and_90_likes_across_devices(built_page: Path) -> None:
    pw = pytest.importorskip("playwright.sync_api")
    with pw.sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
        page.goto(built_page.as_uri(), wait_until="domcontentloaded")
        result = page.evaluate("""() => {
            localStorage.clear();
            const r1 = {};
            for (let i = 0; i < 80; i++) r1[100001 + i] = (i % 5) + 1;
            const r2 = {};
            for (let i = 50; i < 125; i++) r2[100001 + i] = 5;
            const encR = (m) => Object.keys(m).map(id => Number(id).toString(36) + ':' + m[id]).join('.');
            const encL = (arr) => arr.map(id => Number(id).toString(36)).join('.');
            localStorage.setItem('ht_ratings_v2_tv_devA', encR(r1));
            localStorage.setItem('ht_ratings_v2_mobile_devB', encR(r2));
            localStorage.setItem('ht_likes_v2_tv_devA', encL(Array.from({length: 60}, (_, i) => 100001 + i)));
            localStorage.setItem('ht_likes_v2_mobile_devB', encL(Array.from({length: 60}, (_, i) => 100031 + i)));
            localStorage.setItem('ht_rating_ts_v1', '{bad json');
            ProfileStore.migrateLegacy();
            const st = ProfileStore.getState();
            const evCount1 = st.events.length;
            ProfileStore.migrateLegacy();
            const st2 = ProfileStore.getState();
            return {
                profileId: st.profileId,
                ratingsCount: st.ratings.size,
                newestRating: st.ratings.get(100125) ? st.ratings.get(100125).stars : null,
                likesCount: st.likes.size,
                evCount1,
                evCount2: st2.events.length,
            };
        }""")
        browser.close()
    assert result["profileId"] == "primary"
    assert result["ratingsCount"] == 125
    assert result["newestRating"] == 5
    assert result["likesCount"] == 90
    assert result["evCount1"] == result["evCount2"]


def test_export_import_json_and_csv_roundtrip(built_page: Path) -> None:
    pw = pytest.importorskip("playwright.sync_api")
    with pw.sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
        page.goto(built_page.as_uri(), wait_until="domcontentloaded")
        result = page.evaluate("""() => {
            localStorage.clear();
            ProfileStore.recordEvent('rate', 100001, 5, {source: 'test'});
            ProfileStore.recordEvent('watchlist_add', 100002, 1, {});
            const exported = ProfileStore.exportJson();
            localStorage.clear();
            const imp = ProfileStore.importJson(exported);
            const imdbCsv = 'Const,Your Rating,Date Rated,Title,Year\\ntt8178634,10,2026-01-10,RRR,2022\\ntt0468569,9,2025-05-01,The Dark Knight,2008\\ntt9999999,8,2025-05-01,Nonexistent Movie,2020';
            const csvRes = ProfileStore.importCsv(imdbCsv, 'imdb');
            const st = ProfileStore.getState();
            return {
                imp,
                csvRes,
                r1: st.ratings.get(100001) ? st.ratings.get(100001).stars : null,
                r2: st.ratings.get(100002) ? st.ratings.get(100002).stars : null,
                hasWatchlist: st.watchlist.has(100002),
            };
        }""")
        browser.close()
    assert result["imp"]["errors"] == 0
    assert result["imp"]["added"] >= 2
    assert result["csvRes"]["matched"] == 2
    assert result["csvRes"]["unmatched"] == 1
    assert result["r1"] == 5
    assert result["r2"] == 5  # IMDb 9/10 -> 5 stars (rounded clamp 1..5)
    assert result["hasWatchlist"] is True
