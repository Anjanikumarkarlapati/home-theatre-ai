"""TDD Playwright tests for Task 7: + Quick-Add/Rate/Import modal & single-profile taste drawer."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import generate_feed as gf


@pytest.fixture(scope="module")
def plus_page(tmp_path_factory):
    movies = [
        {
            "id": 579974,
            "title": "RRR",
            "release_date": "2022-03-25",
            "vote_average": 7.8,
            "vote_count": 1700,
            "genres": ["Action", "Drama"],
            "genre_ids": [28, 18],
            "moods": ["adventure"],
            "original_language": "te",
            "lang_code": "te",
            "platforms": ["Netflix"],
            "director": "S. S. Rajamouli",
            "cast": "NTR Jr., Ram Charan",
        },
        {
            "id": 157336,
            "title": "Interstellar",
            "release_date": "2014-11-05",
            "vote_average": 8.4,
            "vote_count": 42000,
            "genres": ["Sci-Fi", "Drama"],
            "genre_ids": [878, 18],
            "moods": ["adventure"],
            "original_language": "en",
            "lang_code": "en",
            "platforms": ["Amazon Prime Video"],
            "director": "Christopher Nolan",
            "cast": "Matthew McConaughey",
        },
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
        "mood_rails": {"adventure": movies},
        "monthly": {"12": movies},
    }
    out = tmp_path_factory.mktemp("plus_ui") / "index.html"
    out.write_text(gf.render_html(cat), encoding="utf-8")
    return out


@pytest.mark.parametrize("viewport", [{"width": 390, "height": 844}, {"width": 1280, "height": 800}])
def test_plus_fab_modal_rating_import_and_no_switcher(plus_page: Path, viewport: dict) -> None:
    pw = pytest.importorskip("playwright.sync_api")
    errors: list[str] = []
    with pw.sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport=viewport)
        page.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(plus_page.as_uri(), wait_until="domcontentloaded")

        fab = page.locator("#ht-plus-fab")
        assert fab.is_visible()
        box = fab.bounding_box()
        assert box and box["width"] >= 44 and box["height"] >= 44

        fab.click()
        modal = page.locator("#ht-plus-modal")
        assert modal.is_visible()
        modal_text = modal.inner_text().lower()
        assert "profiles" in modal_text

        page.fill("#ht-plus-search", "RRR")
        page.locator("[data-plus-rate='579974-5']").first.click()

        page.locator("[data-plus-tab='import']").click()
        page.fill(
            "#ht-plus-csv",
            "Const,Your Rating,Date Rated,Title,Year\ntt0816692,10,2026-05-01,Interstellar,2014",
        )
        page.locator("#ht-plus-import-csv-btn").click()

        page.locator("[data-plus-tab='profile']").click()
        prof_text = page.locator("#ht-plus-profile-panel").inner_text()
        assert "Anjani" in prof_text
        assert "Movies Liked" in prof_text
        assert "All Ratings" in prof_text
        assert "Recommendations" in prof_text
        assert "Movies Disliked" in prof_text
        assert "Add-on: Store Your Information" in prof_text
        assert "2" in prof_text  # 2 ratings saved
        assert "500" in prof_text  # Stage 1 GBDT gate progress denominator

        # Test Add-on info save for Anjani
        page.fill("#ht-profile-bio-input", "Loves Telugu epics and sci-fi")
        page.locator("#ht-profile-save-info-btn").click()
        page.fill("#ht-addon-label-input", "Fav Director")
        page.fill("#ht-addon-value-input", "Rajamouli")
        page.locator("#ht-addon-save-btn").click()
        assert "Fav Director: Rajamouli" in page.locator("#ht-plus-profile-panel").inner_text()

        # Test "+" Add Profile flow (creates Ravi while keeping Anjani first)
        page.locator("#ht-modal-add-profile-btn").click()
        page.fill("#ht-new-profile-name", "Ravi")
        page.locator("#ht-save-new-profile-btn").click()
        profiles_order = page.evaluate("() => ProfileStore.listProfiles().map(p => p.name)")
        assert profiles_order[0] == "Anjani"
        assert "Ravi" in profiles_order
        assert page.evaluate("() => ProfileStore.getState().ratings.size") == 0

        # Switch back to Anjani and verify her 2 ratings + add-on persist
        page.locator("[data-modal-switch-profile='primary']").click()
        assert page.evaluate("() => ProfileStore.getState().ratings.size") == 2

        overflow = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 1")
        assert overflow is False

        page.keyboard.press("Escape")
        assert not modal.is_visible()

        page.reload(wait_until="domcontentloaded")
        persisted = page.evaluate("() => ProfileStore.getState().ratings.size")
        assert persisted == 2
        assert page.evaluate("() => ProfileStore.listProfiles()[0].name") == "Anjani"
        browser.close()
    assert errors == []
