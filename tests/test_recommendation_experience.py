"""Playwright proof for the 2026-12-15 recommendation experience upgrade.

Covers: Pick 3 onboarding prompt + skip persistence, per-card For You evidence
anchors, Continue Watching shelf lifecycle, and taste-ordered discovery rails.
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

BRIDGE_INIT_SCRIPT = """
window.HTAndroidBridge = {
  launchOtt: function () { window.__htLaunched = (window.__htLaunched || 0) + 1; },
  playClickSound: function () {},
  hasVoiceSearch: function () { return false; },
  startVoiceSearch: function () {}
};
"""


@pytest.fixture(scope="module")
def browser():
    with playwright_sync.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def _open(browser: Any, width: int, height: int, *, tv: bool, mobile: bool, bridge: bool = False):
    ua = TV_UA if tv else (MOBILE_UA if mobile else DESKTOP_UA)
    ctx = browser.new_context(viewport={"width": width, "height": height}, user_agent=ua)
    ctx.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
    page = ctx.new_page()
    if bridge:
        page.add_init_script(BRIDGE_INIT_SCRIPT)
    page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    page.wait_for_timeout(200)
    return ctx, page


def _section_order(page: Any) -> list[str]:
    return page.evaluate(
        """() => Array.from(document.querySelectorAll('#ht-rails-container > .ht-rail-section'))
            .map((s) => s.id.replace(/^section-/, ''))"""
    )


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_onboarding_prompt_routes_to_pick_three_and_anchors_every_pick(
    browser: Any, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open(browser, width, height, tv=tv, mobile=mobile)
    try:
        onboard = page.locator("#ht-taste-onboard")
        assert onboard.is_visible(), "cold-start onboarding prompt must show with no signals"
        # No overlay auto-opens: TV focus stays where the viewer left it.
        assert page.evaluate("() => document.getElementById('ht-likes-overlay').hidden")
        assert page.evaluate("() => document.getElementById('ht-modal-backdrop').hidden")

        page.locator("#ht-taste-start").click()
        page.wait_for_function("() => !document.getElementById('ht-likes-overlay').hidden")
        assert "Pick 3 you like" in page.locator("#ht-likes-title").inner_text()

        rows = page.locator("#ht-likes-list .ht-like-row")
        assert rows.count() >= 10
        liked_ids: list[str] = []
        liked_titles: list[str] = []
        for index in range(3):
            row = rows.nth(index)
            liked_ids.append(row.get_attribute("data-like-id") or "")
            liked_titles.append(row.locator(".ht-like-title").inner_text().strip())
            row.click()
        assert "3 selected" in page.locator("#ht-likes-count").inner_text()

        page.locator("#ht-likes-save").click()
        page.wait_for_function("() => document.getElementById('ht-likes-overlay').hidden")
        page.wait_for_timeout(250)

        # Onboarding retires once the viewer has taste signals.
        assert page.evaluate("() => document.getElementById('ht-taste-onboard').hidden")
        assert "3" in page.locator("#ht-taste-start").inner_text()

        # For You rail is populated, excludes liked titles, and every card cites a reason.
        assert page.locator("#rail-for_you .ht-card").count() > 0
        for movie_id in liked_ids:
            assert page.evaluate(
                """(id) => !document.querySelector(`#rail-for_you .ht-card[data-movie-id="${id}"]`)""",
                movie_id,
            )
        reasons = [r.strip() for r in page.locator("#rail-for_you .ht-why-line").all_inner_texts()]
        assert len(reasons) == page.locator("#rail-for_you .ht-card").count()
        assert all(reasons), f"every For You card must explain itself: {reasons[:5]}"
        assert reasons[0].startswith("Because you liked "), reasons[0]
        later = reasons[1:]
        anchored = [r for r in later if r.startswith("Like ") or r.startswith("More like ")]
        assert anchored, f"later For You cards should cite an anchor title: {later[:6]}"
        assert any(any(title and title in r for title in liked_titles) for r in anchored), (
            f"anchor title not among liked titles {liked_titles}: {anchored[:4]}"
        )
    finally:
        ctx.close()


def test_onboarding_skip_remembers_choice(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 800, tv=False, mobile=False)
    try:
        assert page.locator("#ht-taste-onboard").is_visible()
        page.locator("#ht-taste-skip").click()
        page.wait_for_timeout(150)
        assert page.evaluate("() => document.getElementById('ht-taste-onboard').hidden")
        assert page.evaluate("() => localStorage.getItem('ht_taste_onboard_v1')") == "1"
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
        page.wait_for_timeout(200)
        assert page.evaluate("() => document.getElementById('ht-taste-onboard').hidden")
    finally:
        ctx.close()


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_continue_watching_tracks_launch_and_clears_on_watched(
    browser: Any, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open(browser, width, height, tv=tv, mobile=mobile, bridge=True)
    try:
        assert page.evaluate("() => document.getElementById('section-continue_watching').hidden")
        card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
        card.scroll_into_view_if_needed()
        movie_id = card.get_attribute("data-movie-id") or ""
        title = card.locator("h3").inner_text().strip()
        assert movie_id and title
        card.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(150)

        play = page.locator("#ht-modal-primary .ht-ott-launch").first
        platform = play.get_attribute("data-platform") or ""
        assert platform
        play.click()
        page.wait_for_timeout(200)
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(350)

        assert page.evaluate("() => Boolean(localStorage.getItem('ht_in_progress_v1'))")
        section = page.locator("#section-continue_watching")
        assert section.is_visible(), "Continue Watching must appear after an OTT launch"
        assert page.evaluate(
            """() => {
                const cw = document.getElementById('section-continue_watching');
                const ja = document.getElementById('section-new_arrivals');
                return Boolean(cw.compareDocumentPosition(ja) & Node.DOCUMENT_POSITION_FOLLOWING);
            }"""
        ), "Continue Watching must lead Just Added"
        sub = page.locator("#ht-continue-sub").inner_text()
        assert platform in sub, sub
        cw_card = page.locator(f"#rail-continue_watching .ht-card[data-movie-id='{movie_id}']").first
        assert cw_card.count() == 1
        assert title in cw_card.inner_text()

        # Non-ALL mood views hide the shelf; returning to ALL restores it.
        page.locator('button[data-mood-filter="comedy"]').click()
        page.wait_for_timeout(200)
        assert page.evaluate("() => document.getElementById('section-continue_watching').hidden")
        page.locator('button[data-mood-filter="ALL"]').click()
        page.wait_for_timeout(200)
        assert section.is_visible()

        # Mark Watched from the shelf clears it.
        cw_card.scroll_into_view_if_needed()
        cw_card.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.locator("#ht-modal-primary button:has-text('Mark Watched')").click()
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(350)
        assert page.evaluate("() => document.getElementById('section-continue_watching').hidden")
        assert page.evaluate(
            """(id) => !document.querySelector(`#rail-continue_watching .ht-card[data-movie-id="${id}"]`)""",
            movie_id,
        )
    finally:
        ctx.close()


def test_taste_orders_discovery_rails_and_keeps_library_last(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 800, tv=False, mobile=False)
    try:
        pinned = ["continue_watching", "new_arrivals", "fresh_ott", "nov_spotlight", "social_trending"]
        initial = _section_order(page)
        assert initial[-1] == "my_library"
        assert initial[: len(pinned)] == pinned
        non_pinned_initial = [s for s in initial if s not in pinned and s != "my_library"]
        assert "mood_horror" in non_pinned_initial
        before_index = non_pinned_initial.index("mood_horror")

        # Rate a horror title 5 stars; the horror rail should rise among discovery rails.
        card = page.locator("#section-mood_horror .ht-card:not([hidden])").first
        card.scroll_into_view_if_needed()
        card.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(150)
        page.locator("#ht-rate-stars .ht-rate-star[data-value='5']").click()
        page.wait_for_timeout(200)
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(300)

        ordered = _section_order(page)
        assert ordered[-1] == "my_library"
        assert ordered[: len(pinned)] == pinned
        non_pinned_after = [s for s in ordered if s not in pinned and s != "my_library"]
        after_index = non_pinned_after.index("mood_horror")
        assert after_index < before_index, (
            f"horror rail should move up after a 5-star horror rating: before={non_pinned_initial}, after={non_pinned_after}"
        )
    finally:
        ctx.close()
