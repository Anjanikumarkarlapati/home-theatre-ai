"""Playwright checks for the compact, device-scoped Pick Likes list."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest

playwright_sync = pytest.importorskip("playwright.sync_api")

REPO_ROOT = Path(__file__).resolve().parent.parent
INDEX_HTML = REPO_ROOT / "index.html"

TV_UA = (
    "Mozilla/5.0 (Linux; Android 11; HomeTheatreTV) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
DESKTOP_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)

VIEWPORTS = [
    pytest.param(1280, 720, True, False, id="tv-1280x720"),
    pytest.param(1280, 800, False, False, id="desktop-1280x800"),
    pytest.param(390, 844, False, True, id="mobile-390x844"),
]


@pytest.fixture(scope="module")
def browser():
    with playwright_sync.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def _open(browser: Any, width: int, height: int, *, tv: bool, mobile: bool):
    ua = TV_UA if tv else (MOBILE_UA if mobile else DESKTOP_UA)
    ctx = browser.new_context(viewport={"width": width, "height": height}, user_agent=ua)
    ctx.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
    page = ctx.new_page()
    page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    page.wait_for_timeout(200)
    return ctx, page


def _open_mobile_filters_drawer(page: Any):
    """Open the filters drawer on mobile viewports."""
    is_mobile = page.evaluate("() => window.innerWidth <= 1024")
    if is_mobile:
        page.locator("#ht-tab-filters").click()
        page.wait_for_function(
            "() => document.documentElement.classList.contains('ht-nav-open')"
        )
        page.wait_for_timeout(200)


def _open_mobile_mood_drawer(page: Any):
    """Open the mood drawer on mobile viewports."""
    is_mobile = page.evaluate("() => window.innerWidth <= 1024")
    if is_mobile:
        page.locator("#ht-tab-moods").click()
        page.wait_for_function(
            "() => document.documentElement.classList.contains('ht-nav-open')"
        )
        page.wait_for_timeout(200)


def _click_mobile(page: Any, selector: str, drawer_type: str):
    """Click a selector, opening the appropriate drawer on mobile if needed."""
    is_mobile = page.evaluate("() => window.innerWidth <= 1024")
    if is_mobile:
        if drawer_type == "filters":
            _open_mobile_filters_drawer(page)
        elif drawer_type == "mood":
            _open_mobile_mood_drawer(page)
    page.locator(selector).click()


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_likes_are_compact_and_drive_for_you(
    browser: Any, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open(browser, width, height, tv=tv, mobile=mobile)
    try:
        _click_mobile(page, "#ht-pick-likes", "filters")
        page.wait_for_function("() => !document.getElementById('ht-likes-overlay').hidden")

        rows = page.locator("#ht-likes-list .ht-like-row")
        assert rows.count() >= 10
        liked_ids = []
        for index in range(2):
            row = rows.nth(index)
            liked_ids.append(row.get_attribute("data-like-id") or "")
            row.click()
        assert "2 selected" in page.locator("#ht-likes-count").inner_text()

        page.locator("#ht-likes-save").click()
        page.wait_for_function("() => document.getElementById('ht-likes-overlay').hidden")
        page.wait_for_timeout(300)

        stored = page.evaluate(
            """() => {
                const key = Object.keys(localStorage).find((k) => k.startsWith('ht_likes_v2_'));
                return { key, value: key ? localStorage.getItem(key) : '', device: localStorage.getItem('ht_device_v1') };
            }"""
        )
        assert stored["key"], "likes were not persisted"
        assert stored["key"].split("_")[3] in ("tv", "desktop", "mobile")
        assert stored["device"] and len(stored["device"]) == 6
        # Compact: base36 ids, no JSON, no title objects, tiny for two likes.
        assert re.fullmatch(r"[0-9a-z.]+", stored["value"]), stored["value"]
        assert len(stored["value"]) <= 20

        _click_mobile(page, 'button[data-mood-filter="library"]', "mood")
        page.wait_for_function("() => !document.getElementById('section-my_library').hidden")
        page.wait_for_timeout(300)
        sub = page.locator("#ht-foryou-sub").inner_text()
        assert sub.startswith("Because you liked "), sub
        assert page.locator("#rail-for_you .ht-card").count() > 0

        # Liked titles are signals, not recommendations.
        for movie_id in liked_ids:
            assert page.evaluate(
                """(id) => !document.querySelector(`#rail-for_you .ht-card[data-movie-id="${id}"]`)""",
                movie_id,
            )

        # Reopening keeps the selection.
        _click_mobile(page, "#ht-pick-likes", "filters")
        page.wait_for_function("() => !document.getElementById('ht-likes-overlay').hidden")
        selected = page.evaluate(
            """() => document.querySelectorAll('#ht-likes-list .ht-like-row[aria-pressed="true"]').length"""
        )
        assert selected == 2
    finally:
        ctx.close()


def test_likes_overlay_closes_on_escape_and_clears(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 720, tv=True, mobile=False)
    try:
        page.locator("#ht-pick-likes").click()
        page.wait_for_function("() => !document.getElementById('ht-likes-overlay').hidden")
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-likes-overlay').hidden")

        page.locator("#ht-pick-likes").click()
        page.wait_for_function("() => !document.getElementById('ht-likes-overlay').hidden")
        page.locator("#ht-likes-list .ht-like-row").first.click()
        page.locator("#ht-likes-save").click()
        page.wait_for_function("() => document.getElementById('ht-likes-overlay').hidden")

        page.locator("#ht-pick-likes").click()
        page.wait_for_function("() => !document.getElementById('ht-likes-overlay').hidden")
        page.locator("#ht-likes-list .ht-like-row[aria-pressed='true']").first.click()
        page.locator("#ht-likes-save").click()
        page.wait_for_timeout(250)

        value = page.evaluate(
            """() => {
                const key = Object.keys(localStorage).find((k) => k.startsWith('ht_likes_v2_'));
                return key ? localStorage.getItem(key) : null;
            }"""
        )
        assert value in ("", None)
        assert page.evaluate("() => document.getElementById('ht-foryou-head').hidden")
    finally:
        ctx.close()
