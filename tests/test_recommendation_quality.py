"""Playwright checks for the recommendation quality pass.

Covers the two complaints the research surfaced: watched titles resurfacing and
no way to say "not interested".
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


@pytest.fixture(scope="module")
def browser():
    with playwright_sync.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def _open(browser: Any):
    ctx = browser.new_context(viewport={"width": 1280, "height": 720}, user_agent=TV_UA)
    page = ctx.new_page()
    page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    page.wait_for_timeout(200)
    return ctx, page


def _mark_first_card_watched(page: Any) -> str:
    card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
    card.scroll_into_view_if_needed()
    movie_id = card.get_attribute("data-movie-id") or ""
    card.click()
    page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
    page.locator("#ht-modal-primary button:has-text('Mark Watched')").click()
    page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
    return movie_id


def test_for_you_excludes_watched_and_remembers_ignore(browser: Any) -> None:
    ctx, page = _open(browser)
    try:
        watched_id = _mark_first_card_watched(page)
        assert watched_id

        # Open My Library to reveal the personalised rail.
        page.locator('button[data-mood-filter="library"]').click()
        page.wait_for_function("() => !document.getElementById('section-my_library').hidden")
        page.wait_for_timeout(150)

        sub = page.locator("#ht-foryou-sub").inner_text()
        assert sub.startswith("Because you watched "), sub
        assert sub.endswith("New picks, no repeats.")

        # The watched title must never be recommended back.
        assert page.evaluate(
            """(id) => !document.querySelector(`#rail-for_you .ht-card[data-movie-id="${id}"]`)""",
            watched_id,
        )

        # The rail must have picks to test.
        picks = page.locator("#rail-for_you .ht-card")
        assert picks.count() > 0

        ignored_id = picks.first.get_attribute("data-movie-id") or ""
        assert ignored_id
        picks.first.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.locator("#ht-modal-primary button:has-text('Not for me')").click()
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")

        stored = page.evaluate("() => JSON.parse(localStorage.getItem('ht_ai_ignored_v1') || '[]')")
        assert int(ignored_id) in [int(v) for v in stored]

        # Ignored means gone from every rail, not just For You.
        assert page.evaluate(
            """(id) => document.querySelectorAll(
                `.ht-card[data-movie-id="${id}"]:not([hidden])`
              ).length === 0""",
            ignored_id,
        )

        # Reset Hidden restores the pool.
        page.locator("#reset-ignored").click()
        page.wait_for_timeout(100)
        assert page.evaluate("() => localStorage.getItem('ht_ai_ignored_v1')") in ("[]", None)
    finally:
        ctx.close()
