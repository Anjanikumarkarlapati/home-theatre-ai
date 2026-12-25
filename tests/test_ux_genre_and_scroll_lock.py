"""Playwright E2E tests for scroll-lock positions, in-page View All, language accuracy, and Genre Showcase."""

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
def html_uri() -> str:
    if not INDEX_HTML.exists():
        pytest.fail(f"Expected rebuilt index.html at {INDEX_HTML}")
    return INDEX_HTML.as_uri()


@pytest.fixture(scope="module")
def browser():
    with playwright_sync.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def _open_page(
    browser: Any,
    uri: str,
    width: int,
    height: int,
    *,
    tv: bool = False,
    mobile: bool = False,
):
    ua = TV_UA if tv else (MOBILE_UA if mobile else DESKTOP_UA)
    ctx = browser.new_context(viewport={"width": width, "height": height}, user_agent=ua)
    ctx.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
    page = ctx.new_page()
    page.goto(uri, wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    page.wait_for_timeout(180)
    return ctx, page


def _measure_layout_lock(page: Any) -> dict[str, float]:
    return page.evaluate(
        """() => {
            const header = document.querySelector('.ht-header');
            const hero = document.querySelector('.ht-hero');
            const section = Array.from(document.querySelectorAll('#ht-rails-container .ht-rail-section'))
                .find((s) => !s.hidden && s.offsetParent !== null);
            const rail = section ? section.querySelector('.ht-rail') : null;
            return {
                headerHeight: header ? header.getBoundingClientRect().height : -1,
                heroHeight: hero ? hero.getBoundingClientRect().height : -1,
                sectionDocTop: section ? (section.getBoundingClientRect().top + window.scrollY) : -1,
                railScrollLeft: rail ? rail.scrollLeft : -1,
            };
        }"""
    )


def _assert_zero_shift(baseline: dict[str, float], current: dict[str, float], phase: str) -> None:
    for key in ("headerHeight", "heroHeight", "sectionDocTop", "railScrollLeft"):
        assert baseline[key] >= 0 and current[key] >= 0, f"{phase}: missing element for {key}"
        diff = abs(current[key] - baseline[key])
        assert diff <= 0.5, f"{phase}: {key} shifted by {diff:.2f}px (baseline={baseline[key]}, got={current[key]})"


# ---------------------------------------------------------------------------
# 1. Fixed Up/Down positions (0px shift across ArrowDown/Up, wheel + hover)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_fixed_positions_across_ud_and_wheel_hover(
    browser: Any, html_uri: str, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open_page(browser, html_uri, width, height, tv=tv, mobile=mobile)
    try:
        # Focus the very first visible rail card without scrolling horizontally
        page.evaluate(
            """() => {
                const rail = document.querySelector('#ht-rails-container .ht-rail-section:not([hidden]) .ht-rail');
                if (rail) rail.scrollLeft = 0;
                const card = rail ? rail.querySelector('.ht-card:not([hidden])') : null;
                if (card) card.focus({ preventScroll: true });
            }"""
        )
        page.wait_for_timeout(120)

        baseline = _measure_layout_lock(page)

        for _ in range(5):
            page.keyboard.press("ArrowDown")
            page.wait_for_timeout(160)
        page.wait_for_timeout(550)
        after_down = _measure_layout_lock(page)
        _assert_zero_shift(baseline, after_down, f"{width}x{height} after ArrowDown x5")

        for _ in range(5):
            page.keyboard.press("ArrowUp")
            page.wait_for_timeout(160)
        page.wait_for_timeout(550)
        after_up = _measure_layout_lock(page)
        _assert_zero_shift(baseline, after_up, f"{width}x{height} after ArrowUp x5")

        # Mouse wheel scroll + hover over a visible card
        page.mouse.wheel(0, 420)
        page.wait_for_timeout(250)
        visible_card = page.locator("#ht-rails-container .ht-card:not([hidden]):visible").first
        visible_card.hover(force=True)
        page.wait_for_timeout(150)
        page.mouse.wheel(0, -420)
        page.wait_for_timeout(250)
        after_wheel = _measure_layout_lock(page)
        _assert_zero_shift(baseline, after_wheel, f"{width}x{height} after wheel + hover")
    finally:
        ctx.close()


# ---------------------------------------------------------------------------
# 2. In-page View All & Watch Trailer (0 target="_blank", 1 tab only)
# ---------------------------------------------------------------------------


def test_index_html_has_zero_target_blank_anchors() -> None:
    raw = INDEX_HTML.read_text(encoding="utf-8")
    matches = re.findall(r'<a\b[^>]*target\s*=\s*["\']?_blank["\']?', raw, flags=re.IGNORECASE)
    assert len(matches) == 0, f"Found target=_blank anchors in index.html: {matches[:5]}"


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_in_page_view_all_and_modal(
    browser: Any, html_uri: str, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open_page(browser, html_uri, width, height, tv=tv, mobile=mobile)
    try:
        blank_count = page.evaluate("() => document.querySelectorAll('a[target=\"_blank\"]').length")
        assert blank_count == 0

        # Click View All on the first visible rail
        va_btn = page.locator("#ht-rails-container .ht-rail-section:not([hidden]) .ht-viewall-card:visible").first
        va_btn.scroll_into_view_if_needed()
        va_btn.click()
        page.wait_for_function("() => !document.getElementById('ht-viewall-overlay').hidden")
        assert len(ctx.pages) == 1

        # Clicking a movie card inside View All opens #ht-modal in-page
        va_card = page.locator("#ht-viewall-grid .ht-card:not([hidden])").first
        va_card.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        assert page.locator("#ht-modal").is_visible()
        assert len(ctx.pages) == 1

        # Close modal
        page.locator("#ht-modal-primary button:has-text('Close')").click()
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")

        # Clicking Watch Trailer inside View All (when visible on TV/desktop) opens #ht-modal in-page
        trailer_btn = page.locator("#ht-viewall-grid .ht-quick-play:not(.ht-ott-launch):visible")
        if trailer_btn.count() > 0:
            trailer_btn.first.scroll_into_view_if_needed()
            trailer_btn.first.click()
            page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
            assert page.locator("#ht-modal").is_visible()
            assert len(ctx.pages) == 1
            page.locator("#ht-modal-primary button:has-text('Close')").click()
            page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
    finally:
        ctx.close()


# ---------------------------------------------------------------------------
# 3. Language switch accuracy (te -> hi -> en -> ALL) & Horror/Family gate
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_language_switch_accuracy_and_horror_family_gate(
    browser: Any, html_uri: str, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open_page(browser, html_uri, width, height, tv=tv, mobile=mobile)
    try:
        lang_expectations = [
            ("te", "Telugu Cinema", "Telugu", "Telugu-original confidence"),
            ("hi", "Hindi Cinema", "Hindi", "Hindi-original confidence"),
            ("en", "English Cinema", "English", "English-original confidence"),
            ("ALL", "Telugu, Hindi & English", "All-Language", None),
        ]

        for lang_code, tagline_part, rail_part, modal_lang_lbl in lang_expectations:
            page.select_option("#ht-movie-lang", lang_code)
            page.wait_for_timeout(150)

            tagline = page.locator("#ht-header-tagline").inner_text()
            assert tagline_part in tagline, f"Expected {tagline_part!r} in tagline {tagline!r}"

            fresh_h2 = page.locator("#section-fresh_ott h2").inner_text()
            assert rail_part in fresh_h2 or (lang_code == "te" and "Telugu" in fresh_h2), (
                f"Expected {rail_part!r} in #section-fresh_ott h2: {fresh_h2!r}"
            )

            monthly_h2 = page.locator("#ht-monthly-explorer h2").inner_text()
            assert rail_part in monthly_h2 or (lang_code == "te" and "Telugu" in monthly_h2), (
                f"Expected {rail_part!r} in #ht-monthly-explorer h2: {monthly_h2!r}"
            )

            # Every visible card in rails must match the selected language
            visible_langs = page.evaluate(
                """() => {
                    return Array.from(document.querySelectorAll('#ht-rails-container .ht-card:not([hidden])'))
                        .filter((c) => !c.closest('[hidden]') && !c.closest('#section-telugu_dubbed, #section-underrated_gems'))
                        .map((c) => ({
                            lang: c.getAttribute('data-lang') || '',
                            dub: c.getAttribute('data-dub') || '0',
                            title: c.getAttribute('data-title') || ''
                        }));
                }"""
            )
            assert len(visible_langs) > 0, f"No visible cards for language {lang_code}"
            if lang_code == "hi":
                assert all(c["lang"] == "hi" for c in visible_langs), (
                    f"Non-Hindi cards visible in hi mode: {[c for c in visible_langs if c['lang'] != 'hi'][:5]}"
                )
            elif lang_code == "en":
                assert all(c["lang"] == "en" for c in visible_langs), (
                    f"Non-English cards visible in en mode: {[c for c in visible_langs if c['lang'] != 'en'][:5]}"
                )
            elif lang_code == "te":
                assert all(c["lang"] == "te" and c["dub"] != "1" for c in visible_langs), (
                    f"Non-Telugu or dub cards visible in te mode: "
                    f"{[c for c in visible_langs if c['lang'] != 'te' or c['dub'] == '1'][:5]}"
                )
            else:
                assert all(c["lang"] in ("te", "hi", "en") for c in visible_langs), (
                    f"ALL mode leaked a non-catalog language: "
                    f"{[c for c in visible_langs if c['lang'] not in ('te', 'hi', 'en')][:5]}"
                )

            # Horror titles must never appear in Family recommendations
            family_titles = page.evaluate(
                """() => Array.from(document.querySelectorAll('#section-mood_family .ht-card:not([hidden])'))
                    .map((c) => (c.getAttribute('data-title') || '').toLowerCase())"""
            )
            for banned in ("get out", "tumbbad", "virupaksha"):
                assert all(banned not in t for t in family_titles), (
                    f"Horror title {banned!r} leaked into Family rail under lang={lang_code}"
                )

            # Open first visible card modal and verify #ht-ai-lang-label
            if modal_lang_lbl is not None:
                first_card = page.locator("#ht-rails-container .ht-rail-section:not([hidden]) .ht-card:not([hidden])").first
                first_card.click()
                page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
                ai_lbl = page.locator("#ht-ai-lang-label").inner_text()
                assert ai_lbl == modal_lang_lbl, f"Expected {modal_lang_lbl!r}, got {ai_lbl!r}"
                page.locator("#ht-modal-primary button:has-text('Close')").click()
                page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")

        # Also verify Horror titles are excluded in Family (Focus) profile mode
        if mobile:
            page.locator("#ht-tab-filters").click()
            page.wait_for_function("() => document.documentElement.classList.contains('ht-nav-open')")
        page.locator(".ht-profile-btn[data-profile-mode='family_telugu']").click()
        page.wait_for_timeout(150)
        for lang_code in ("te", "hi", "en", "ALL"):
            page.select_option("#ht-movie-lang", lang_code)
            page.wait_for_timeout(120)
            fam_visible = page.evaluate(
                """() => Array.from(document.querySelectorAll('#ht-rails-container .ht-card:not([hidden])'))
                    .filter((c) => !c.closest('[hidden]'))
                    .map((c) => ({
                        title: (c.getAttribute('data-title-search') || '').toLowerCase(),
                        moods: (c.getAttribute('data-moods') || '').toLowerCase()
                    }))"""
            )
            for banned in ("get out", "tumbbad", "virupaksha"):
                assert all(banned not in row["title"] for row in fam_visible), (
                    f"Horror title {banned!r} visible in Family profile under lang={lang_code}"
                )
            leaked = [row["title"] for row in fam_visible if "horror" in row["moods"]]
            assert not leaked, f"Horror-tagged cards visible in Family profile: {leaked[:5]}"
    finally:
        ctx.close()


# ---------------------------------------------------------------------------
# 4. Full-page Genre Showcase (> 50 movies per genre/lang) + Reset
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_full_page_genre_showcase_and_reset(
    browser: Any, html_uri: str, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open_page(browser, html_uri, width, height, tv=tv, mobile=mobile)
    try:
        for lang_code in ("te", "hi", "en"):
            page.select_option("#ht-movie-lang", lang_code)
            page.wait_for_timeout(100)

            for genre in ("Comedy", "Thriller", "Action"):
                pill = page.locator(f"#ht-genre-bar .ht-genre-pill[data-genre-filter='{genre}']")
                pill.click()
                page.wait_for_function(
                    "() => !document.getElementById('ht-genre-showcase').hidden"
                    " && document.getElementById('ht-rails-container').hidden"
                )
                page.wait_for_function(
                    "() => document.querySelectorAll('#ht-genre-grid .ht-card').length > 50"
                )
                cards_info = page.evaluate(
                    """() => Array.from(document.querySelectorAll('#ht-genre-grid .ht-card')).map((c) => ({
                        lang: c.getAttribute('data-lang') || '',
                        dub: c.getAttribute('data-dub') || '0',
                    }))"""
                )
                assert len(cards_info) > 50, (
                    f"Expected > 50 cards for {genre} ({lang_code}) on {width}x{height}, got {len(cards_info)}"
                )
                if lang_code in ("hi", "en"):
                    assert all(c["lang"] == lang_code for c in cards_info)
                elif lang_code == "te":
                    assert all(c["lang"] == "te" and c["dub"] != "1" for c in cards_info)

        # Reset via #ht-showcase-reset restores the main rails cleanly
        page.locator("#ht-showcase-reset").click()
        page.wait_for_function(
            "() => document.getElementById('ht-genre-showcase').hidden"
            " && !document.getElementById('ht-rails-container').hidden"
        )
        assert page.locator("#ht-rails-container .ht-rail-section:not([hidden])").count() > 0
    finally:
        ctx.close()
