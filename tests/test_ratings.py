"""Playwright checks for the TV-first 1–5 rating control."""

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
    page.wait_for_timeout(250)
    return ctx, page


def _open_mobile_mood_drawer(page: Any):
    """Open the mood drawer on mobile viewports."""
    is_mobile = page.evaluate("() => window.innerWidth <= 1024")
    if is_mobile:
        page.locator("#ht-tab-moods").click()
        page.wait_for_function(
            "() => document.documentElement.classList.contains('ht-nav-open')"
        )
        page.wait_for_timeout(200)


def _open_first_card(page: Any) -> tuple[str, str]:
    card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
    card.scroll_into_view_if_needed()
    movie_id = card.get_attribute("data-movie-id") or ""
    title = card.locator("h3").inner_text()
    card.click()
    page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
    page.wait_for_timeout(200)
    return movie_id, title


def _stored_rating(page: Any) -> tuple[str, str]:
    return page.evaluate(
        """() => {
            const key = Object.keys(localStorage).find((k) => k.startsWith('ht_ratings_v2_'));
            return [key || '', key ? localStorage.getItem(key) : ''];
        }"""
    )


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_rating_is_one_stop_bounded_and_compact(
    browser: Any, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open(browser, width, height, tv=tv, mobile=mobile)
    try:
        movie_id, title = _open_first_card(page)
        control = page.locator("#ht-rate-control")
        assert page.locator("#ht-rate-stars .ht-rate-star").count() == 5
        assert control.get_attribute("aria-valuenow") == "0"
        assert "Not rated" in page.locator("#ht-rate-value").inner_text()

        page.locator("#ht-rate-stars .ht-rate-star[data-value='4']").click()
        page.wait_for_timeout(250)
        assert control.get_attribute("aria-valuenow") == "4"
        assert "4/5" in page.locator("#ht-rate-value").inner_text()
        assert page.locator("#ht-rate-stars .ht-rate-star.is-on").count() == 4

        key, value = _stored_rating(page)
        assert key.split("_")[3] in ("tv", "desktop", "mobile")
        assert re.fullmatch(r"[0-9a-z]+:4", value), value
        assert len(value) <= 12

        # One focus stop: arrows change the value and stop at the bounds.
        control.focus()
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(150)
        assert control.get_attribute("aria-valuenow") == "5"
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(100)
        assert control.get_attribute("aria-valuenow") == "5"
        for _ in range(6):
            page.keyboard.press("ArrowLeft")
            page.wait_for_timeout(90)
        assert control.get_attribute("aria-valuenow") == "0"
        assert "Not rated" in page.locator("#ht-rate-value").inner_text()
        key, value = _stored_rating(page)
        assert value in ("", None)

        # Rate 3, close and reopen the same title: the value persists.
        page.locator("#ht-rate-stars .ht-rate-star[data-value='3']").click()
        page.wait_for_timeout(200)
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
        page.locator(f'#section-new_arrivals .ht-card[data-movie-id="{movie_id}"]').first.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(200)
        assert control.get_attribute("aria-valuenow") == "3"

        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
        _open_mobile_mood_drawer(page)
        page.locator('button[data-mood-filter="library"]').click()
        page.wait_for_function("() => !document.getElementById('section-my_library').hidden")
        page.wait_for_timeout(350)

        sub = page.locator("#ht-foryou-sub").inner_text()
        assert sub.startswith("Because you rated "), sub
        assert title in sub
        assert page.locator("#rail-for_you .ht-card").count() > 0
        assert page.evaluate(
            """(id) => !document.querySelector(`#rail-for_you .ht-card[data-movie-id="${id}"]`)""",
            movie_id,
        )
    finally:
        ctx.close()
