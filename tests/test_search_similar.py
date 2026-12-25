"""Playwright checks for search-seeded 'More like this' recommendations."""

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


def _open_search(page: Any):
    """Open the search overlay. On mobile, open the nav drawer first."""
    is_mobile = page.evaluate("() => window.innerWidth <= 1024")
    if is_mobile:
        # Click nav toggle to open drawer
        page.locator("#ht-nav-toggle").click()
        page.wait_for_function(
            "() => document.documentElement.classList.contains('ht-nav-open')"
        )
        page.wait_for_timeout(200)
    page.locator("#ht-search-trigger").click()
    page.wait_for_function("() => !document.getElementById('ht-search-overlay').hidden")
    page.wait_for_timeout(200)


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_search_title_recommends_alike(
    browser: Any, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open(browser, width, height, tv=tv, mobile=mobile)
    try:
        card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
        card.scroll_into_view_if_needed()
        title = card.locator("h3").inner_text().strip()
        seed_id = card.get_attribute("data-movie-id") or ""

        _open_search(page)
        page.locator("#ht-global-search").fill(title)
        page.wait_for_function("() => !document.getElementById('ht-search-similar-wrap').hidden")
        page.wait_for_timeout(250)

        heading = page.locator("#ht-search-similar-title").inner_text()
        assert heading == "More like " + title, heading

        similar = page.locator("#ht-search-similar .ht-card")
        assert similar.count() >= 4
        assert page.evaluate(
            """(id) => !document.querySelector(`#ht-search-similar .ht-card[data-movie-id="${id}"]`)""",
            seed_id,
        )
        assert all(reason.strip() for reason in page.locator("#ht-search-similar .ht-why-line").all_inner_texts())

        similar.first.scroll_into_view_if_needed()
        similar.first.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        assert page.locator("#ht-modal").is_visible()
        page.locator("#ht-modal-primary button:has-text('Close')").click()
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")

        # A mood query has no single seed, so the row hides again.
        page.locator("#ht-global-search").fill("thriller")
        page.wait_for_timeout(450)
        assert page.evaluate("() => document.getElementById('ht-search-similar-wrap').hidden")
    finally:
        ctx.close()


def test_search_similar_stays_in_the_selected_language(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 720, tv=True, mobile=False)
    try:
        for lang in ("te", "hi", "en"):
            page.select_option("#ht-movie-lang", lang)
            page.wait_for_timeout(300)
            card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
            card.scroll_into_view_if_needed()
            title = card.locator("h3").inner_text().strip()
            seed_id = card.get_attribute("data-movie-id") or ""

            _open_search(page)
            page.locator("#ht-global-search").fill(title)
            page.wait_for_function("() => !document.getElementById('ht-search-similar-wrap').hidden")
            page.wait_for_timeout(250)

            langs = page.evaluate(
                """() => [...new Set(
                    [...document.querySelectorAll('#ht-search-similar .ht-card')]
                        .map((c) => c.getAttribute('data-lang'))
                )]"""
            )
            assert langs == [lang], f"{lang} mode leaked similar picks: {langs}"
            assert page.evaluate(
                """(id) => !document.querySelector(`#ht-search-similar .ht-card[data-movie-id="${id}"]`)""",
                seed_id,
            )
            page.locator("#ht-search-close").click()
            page.wait_for_timeout(200)
    finally:
        ctx.close()


def test_search_similar_all_languages_spans_te_hi_en(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 720, tv=True, mobile=False)
    try:
        page.select_option("#ht-movie-lang", "ALL")
        page.wait_for_timeout(300)
        card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
        title = card.locator("h3").inner_text().strip()

        _open_search(page)
        page.locator("#ht-global-search").fill(title)
        page.wait_for_function("() => !document.getElementById('ht-search-similar-wrap').hidden")
        page.wait_for_timeout(250)

        langs = page.evaluate(
            """() => [...new Set(
                [...document.querySelectorAll('#ht-search-similar .ht-card')]
                    .map((c) => c.getAttribute('data-lang'))
            )]"""
        )
        assert {"te", "hi", "en"} <= set(langs), f"All Languages similar row was {langs}"
        assert page.locator("#ht-search-similar .ht-card").count() == 8
    finally:
        ctx.close()
