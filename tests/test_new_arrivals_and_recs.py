"""Playwright proof for the daily "Just Added" rail and the upgraded taste picks.

Loads the built ``index.html`` from disk (file://) at TV, desktop, and mobile
viewports. No network: every assertion is about the static hub contract.
"""

from __future__ import annotations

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
def html_uri() -> str:
    if not INDEX_HTML.exists():
        pytest.fail(f"Expected built index.html at {INDEX_HTML}")
    return INDEX_HTML.as_uri()


@pytest.fixture(scope="module")
def browser():
    with playwright_sync.sync_playwright() as p:
        device = p.chromium.launch()
        yield device
        device.close()


def _open(browser: Any, uri: str, width: int, height: int, *, tv: bool, mobile: bool):
    ua = TV_UA if tv else (MOBILE_UA if mobile else DESKTOP_UA)
    ctx = browser.new_context(viewport={"width": width, "height": height}, user_agent=ua)
    ctx.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
    page = ctx.new_page()
    page.goto(uri, wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    page.wait_for_timeout(200)
    return ctx, page


def _visible_new_cards(page: Any) -> list[dict[str, str]]:
    return page.evaluate(
        """() => Array.from(document.querySelectorAll('#section-new_arrivals .ht-card'))
            .filter((c) => c.offsetParent !== null)
            .map((c) => ({
                lang: c.getAttribute('data-lang') || '',
                isNew: c.getAttribute('data-is-new') || '0',
                title: c.getAttribute('data-title-search') || ''
            }))"""
    )


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_just_added_rail_renders_with_new_badges(
    browser: Any, html_uri: str, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open(browser, html_uri, width, height, tv=tv, mobile=mobile)
    try:
        section = page.locator("#section-new_arrivals")
        assert section.count() == 1, "daily Just Added section is missing"
        assert section.is_visible(), "Just Added section is hidden at default filters"

        # The shelf is a shelf, not a mood: it must not appear in the All view.
        assert page.evaluate("() => document.getElementById('section-my_library').hidden")

        title = page.locator("#section-new_arrivals h2").inner_text()
        assert "Just Added" in title

        cards = _visible_new_cards(page)
        assert cards, f"no visible cards in Just Added at {width}x{height}"
        assert any(card["isNew"] == "1" for card in cards), "no NEW-badged card in the daily rail"

        # The badge is a real element, not just a data attribute.
        badge_count = page.evaluate(
            "() => document.querySelectorAll('#section-new_arrivals .ht-new-badge').length"
        )
        assert badge_count >= 1
    finally:
        ctx.close()


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_just_added_card_opens_modal_in_same_page(
    browser: Any, html_uri: str, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open(browser, html_uri, width, height, tv=tv, mobile=mobile)
    try:
        card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
        card.scroll_into_view_if_needed()
        card.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        assert page.locator("#ht-modal").is_visible()
        assert len(ctx.pages) == 1, "card must not open a new tab"

        page.locator("#ht-modal-primary button:has-text('Close')").click()
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
    finally:
        ctx.close()


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
@pytest.mark.parametrize("lang_code", ["te", "hi", "en"])
def test_just_added_respects_language_filter(
    browser: Any, html_uri: str, width: int, height: int, tv: bool, mobile: bool, lang_code: str
) -> None:
    ctx, page = _open(browser, html_uri, width, height, tv=tv, mobile=mobile)
    try:
        page.select_option("#ht-movie-lang", lang_code)
        page.wait_for_timeout(200)
        cards = _visible_new_cards(page)
        assert all(card["lang"] == lang_code for card in cards), (
            f"language leak in Just Added under {lang_code}: "
            f"{[c for c in cards if c['lang'] != lang_code][:4]}"
        )
        if lang_code == "te":
            assert all(card["lang"] == "te" for card in cards)
    finally:
        ctx.close()


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_daily_refresh_stamp_and_no_horizontal_overflow(
    browser: Any, html_uri: str, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open(browser, html_uri, width, height, tv=tv, mobile=mobile)
    try:
        stamp = page.locator(".ht-updated").first.inner_text()
        assert "Refreshed" in stamp
        assert "00:00 IST" in stamp

        overflow = page.evaluate(
            """() => {
                const doc = document.scrollingElement || document.documentElement;
                return {scrollWidth: doc.scrollWidth, innerWidth: window.innerWidth};
            }"""
        )
        assert overflow["scrollWidth"] <= overflow["innerWidth"] + 2, (
            f"page overflows horizontally at {width}x{height}: {overflow}"
        )
    finally:
        ctx.close()
