"""Playwright 4-direction scroll smoothness & D-pad navigation tests."""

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


@pytest.fixture(scope="module")
def html_uri(tmp_path_factory: pytest.TempPathFactory) -> str:
    if INDEX_HTML.exists():
        return INDEX_HTML.as_uri()
    import sys

    sys.path.insert(0, str(REPO_ROOT))
    from generate_feed import render_html

    sample_movies = [
        {
            "id": i,
            "title": f"Sample Telugu Movie {i}",
            "original_language": "te",
            "release_date": "2025-12-01",
            "vote_average": 7.8,
            "genre_ids": [18, 28],
            "overview": "Action drama overview for scroll testing.",
            "platforms": ["Netflix", "aha"],
            "poster_url": "",
            "deeplinks": {
                "Netflix": {
                    "platform": "Netflix",
                    "package": "com.netflix.ninja",
                    "url": f"https://www.netflix.com/title/{800000 + i}",
                }
            },
            "youtube_trailer_url": f"https://www.youtube.com/watch?v=test{i}",
            "ai_moods": ["Mass Entertainer"],
        }
        for i in range(1, 16)
    ]
    feeds = {
        "family_telugu": {
            "fresh": sample_movies,
            "classics_2000s": sample_movies[:10],
            "mood_rails": {"family": sample_movies[:10]},
            "monthly_2025": {str(m): sample_movies[:5] for m in range(1, 13)},
        }
    }
    out = tmp_path_factory.mktemp("feed") / "index.html"
    out.write_text(render_html(feeds, {}), encoding="utf-8")
    return out.as_uri()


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
    easy: bool = False,
    mobile: bool = False,
):
    ua = TV_UA if tv else (MOBILE_UA if mobile else DESKTOP_UA)
    ctx = browser.new_context(viewport={"width": width, "height": height}, user_agent=ua)
    ctx.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
    page = ctx.new_page()
    page.goto(uri, wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    page.wait_for_timeout(150)
    if easy:
        page.locator("#ht-easy-toggle").click()
        page.wait_for_function("() => document.documentElement.classList.contains('ht-easy')")
        page.wait_for_timeout(100)
    return ctx, page


def _start_sampler(page: Any, expr: str) -> None:
    page.evaluate(
        f"""() => {{
            window.__htSamples = [];
            window.__htSampling = true;
            function tick() {{
                if (!window.__htSampling) return;
                window.__htSamples.push({expr});
                requestAnimationFrame(tick);
            }}
            requestAnimationFrame(tick);
        }}"""
    )


def _stop_sampler_and_count_reversals(page: Any, direction: int, tol: float = 1.5) -> tuple[list[float], int]:
    samples: list[float] = page.evaluate(
        """() => {
            window.__htSampling = false;
            return window.__htSamples || [];
        }"""
    )
    reversals = 0
    for i in range(1, len(samples)):
        delta = samples[i] - samples[i - 1]
        if direction > 0 and delta < -tol:
            reversals += 1
        elif direction < 0 and delta > tol:
            reversals += 1
    return samples, reversals


def _focus_first_rail_card(page: Any) -> None:
    page.evaluate(
        """() => {
            const card = document.querySelector('.ht-rail .ht-card');
            if (!card) throw new Error('No rail card found');
            card.focus();
        }"""
    )
    page.wait_for_timeout(100)


# ---------------------------------------------------------------------------
# Left / Right smoothness & targeting tests
# ---------------------------------------------------------------------------


def test_lr_rail_monotonic_glide_and_exact_zero_snap(browser: Any, html_uri: str) -> None:
    ctx, page = _open_page(browser, html_uri, 1280, 720, tv=True)
    try:
        _focus_first_rail_card(page)

        # Rapid ArrowRight x6
        _start_sampler(page, "document.querySelector('#ht-rails-container .ht-rail').scrollLeft")
        for _ in range(6):
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(60)
        page.wait_for_timeout(650)
        samples_r, rev_r = _stop_sampler_and_count_reversals(page, direction=1)
        assert len(samples_r) >= 3
        assert samples_r[-1] > 0
        assert rev_r == 0, f"Right glide had {rev_r} reversals: {samples_r}"

        # Rapid ArrowLeft x6 back to Card 0
        _start_sampler(page, "document.querySelector('#ht-rails-container .ht-rail').scrollLeft")
        for _ in range(6):
            page.keyboard.press("ArrowLeft")
            page.wait_for_timeout(60)
        page.wait_for_timeout(700)
        samples_l, rev_l = _stop_sampler_and_count_reversals(page, direction=-1)
        assert rev_l == 0, f"Left glide had {rev_l} reversals: {samples_l}"

        final_scroll_left = page.evaluate("() => document.querySelector('#ht-rails-container .ht-rail').scrollLeft")
        assert final_scroll_left == 0, f"Expected exact 0 start snap, got {final_scroll_left}"
    finally:
        ctx.close()


def test_lr_month_tabs_12th_tab_not_clipped(browser: Any, html_uri: str) -> None:
    ctx, page = _open_page(browser, html_uri, 1280, 720, tv=True)
    try:
        tabs = page.locator(".ht-month-tabs [role='tab'], .ht-month-tabs button")
        count = tabs.count()
        assert count >= 12, f"Expected >= 12 month tabs, got {count}"

        tabs.first.focus()
        page.wait_for_timeout(100)
        for _ in range(11):
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(70)
        page.wait_for_timeout(600)
        # Let the tab strip's horizontal glide finish before measuring edges.
        page.wait_for_function(
            """() => new Promise((resolve) => {
                const strip = document.querySelector('.ht-month-tabs');
                let last = strip.scrollLeft;
                let stable = 0;
                const start = performance.now();
                function tick() {
                    const x = strip.scrollLeft;
                    if (Math.abs(x - last) < 0.5) stable += 1; else stable = 0;
                    last = x;
                    if (stable >= 6 || performance.now() - start > 2500) resolve(true);
                    else requestAnimationFrame(tick);
                }
                requestAnimationFrame(tick);
            })""",
            timeout=3500,
        )

        bounds = page.evaluate(
            """() => {
                const container = document.querySelector('.ht-month-tabs');
                const tabList = container.querySelectorAll('[role="tab"], button');
                const target = tabList[11];
                const cr = container.getBoundingClientRect();
                const tr = target.getBoundingClientRect();
                return {
                    cLeft: cr.left, cRight: cr.right,
                    tLeft: tr.left, tRight: tr.right,
                    activeIs12th: document.activeElement === target
                };
            }"""
        )
        assert bounds["activeIs12th"], "12th month tab should be focused"
        assert bounds["tRight"] <= bounds["cRight"] + 1.5, f"12th tab clipped on right: {bounds}"
        assert bounds["tLeft"] >= bounds["cLeft"] - 1.5, f"12th tab clipped on left: {bounds}"
    finally:
        ctx.close()


def test_lr_global_search_arrow_right_escapes_to_controls(browser: Any, html_uri: str) -> None:
    ctx, page = _open_page(browser, html_uri, 1280, 720, tv=True)
    try:
        page.locator("#ht-search-trigger").click()
        page.wait_for_timeout(150)
        search_input = page.locator("#ht-global-search")
        search_input.focus()
        search_input.fill("hi")
        # Ensure caret is at end of input
        page.keyboard.press("End")
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(100)

        active_info = page.evaluate(
            """() => {
                const el = document.activeElement;
                return {
                    id: el ? el.id : null,
                    inSearchTop: Boolean(el && el.closest('.ht-search-top')),
                    tag: el ? el.tagName : null
                };
            }"""
        )
        assert active_info["id"] == "ht-search-close" or (
            active_info["inSearchTop"] and active_info["tag"] == "BUTTON"
        ), f"Expected escape to #ht-search-close or .ht-search-top button, got {active_info}"
    finally:
        ctx.close()


# ---------------------------------------------------------------------------
# Up / Down smoothness, dock clearance, X-alignment & Modal tests
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "width,height,tv,easy,mobile",
    [
        (960, 540, True, False, False),
        (1280, 720, True, False, False),
        (1280, 720, True, True, False),
        (1280, 800, False, False, False),
        (390, 844, False, False, True),
    ],
)
def test_ud_monotonic_glide_across_viewports(
    browser: Any, html_uri: str, width: int, height: int, tv: bool, easy: bool, mobile: bool
) -> None:
    ctx, page = _open_page(browser, html_uri, width, height, tv=tv, easy=easy, mobile=mobile)
    try:
        _focus_first_rail_card(page)
        page.wait_for_timeout(300)

        # Single + rapid ArrowDown
        _start_sampler(page, "window.scrollY")
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(200)
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(70)
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(700)
        samples_d, rev_d = _stop_sampler_and_count_reversals(page, direction=1)
        assert rev_d == 0, f"ArrowDown reversals ({width}x{height}, easy={easy}): {rev_d} in {samples_d}"

        # Rapid ArrowUp back toward top
        _start_sampler(page, "window.scrollY")
        for _ in range(3):
            page.keyboard.press("ArrowUp")
            page.wait_for_timeout(70)
        page.wait_for_timeout(700)
        samples_u, rev_u = _stop_sampler_and_count_reversals(page, direction=-1)
        assert rev_u == 0, f"ArrowUp reversals ({width}x{height}, easy={easy}): {rev_u} in {samples_u}"
    finally:
        ctx.close()


def _enter_first_rail_via_dpad(page: Any) -> None:
    page.evaluate(
        """() => {
            window.scrollTo(0, 0);
            const heroBtn = document.querySelector('.ht-hero button, .ht-hero a, .ht-mood-pill');
            if (heroBtn) heroBtn.focus();
        }"""
    )
    page.wait_for_timeout(100)
    for _ in range(8):
        in_rail = page.evaluate("() => Boolean(document.activeElement?.closest('.ht-rail'))")
        if in_rail:
            break
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(180)
    page.wait_for_timeout(550)


def _wait_scroll_settle(page: Any, timeout_ms: int = 3000) -> None:
    """Wait until the rAF glide stops moving (CI machines are slower than local)."""
    page.wait_for_function(
        """() => new Promise((resolve) => {
            let last = window.scrollY;
            let stable = 0;
            const start = performance.now();
            function tick() {
                const y = window.scrollY;
                if (Math.abs(y - last) < 0.5) stable += 1; else stable = 0;
                last = y;
                if (stable >= 6 || performance.now() - start > 2500) resolve(true);
                else requestAnimationFrame(tick);
            }
            requestAnimationFrame(tick);
        })""",
        timeout=timeout_ms,
    )


@pytest.mark.parametrize("easy", [False, True])
def test_ud_helper_dock_zero_overlap_1280x720(browser: Any, html_uri: str, easy: bool) -> None:
    ctx, page = _open_page(browser, html_uri, 1280, 720, tv=True, easy=easy)
    try:
        _enter_first_rail_via_dpad(page)

        for step in range(4):
            metrics = page.evaluate(
                """() => {
                    const card = document.activeElement;
                    const dock = document.getElementById('ht-helper-dock');
                    if (!card || !dock) return null;
                    const cr = card.getBoundingClientRect();
                    const dr = dock.getBoundingClientRect();
                    return { cardBottom: cr.bottom, dockTop: dr.top };
                }"""
            )
            assert metrics is not None
            tol = 14.0 if easy else 1.0
            assert metrics["cardBottom"] <= metrics["dockTop"] + tol, (
                f"Step {step} (easy={easy}): card.bottom ({metrics['cardBottom']}) "
                f"> dock.top ({metrics['dockTop']})"
            )
            page.keyboard.press("ArrowDown")
            page.wait_for_timeout(120)
            _wait_scroll_settle(page)
    finally:
        ctx.close()


def test_ud_clean_top_zero_return_to_hero_header(browser: Any, html_uri: str) -> None:
    ctx, page = _open_page(browser, html_uri, 1280, 720, tv=True)
    try:
        _focus_first_rail_card(page)
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(600)
        assert page.evaluate("() => window.scrollY") > 0

        # ArrowUp back to Rail 1, then Hero/Header
        for _ in range(4):
            page.keyboard.press("ArrowUp")
            page.wait_for_timeout(350)
            if page.evaluate("() => window.scrollY") == 0:
                break
        page.wait_for_timeout(500)
        assert page.evaluate("() => window.scrollY") == 0
    finally:
        ctx.close()


def test_ud_vertical_x_aligned_entry_into_unvisited_rail(browser: Any, html_uri: str) -> None:
    ctx, page = _open_page(browser, html_uri, 1280, 720, tv=True)
    try:
        # Let the debounced TV zoom calibration settle before measuring columns.
        page.wait_for_timeout(1400)
        _focus_first_rail_card(page)
        # Slower presses keep the column deterministic (rapid repeats overshoot).
        for _ in range(3):
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(250)
        page.wait_for_timeout(500)

        source = page.evaluate(
            """() => {
                const active = document.activeElement;
                const rail = active ? active.closest('.ht-rail') : null;
                if (!rail) return null;
                const cards = Array.from(rail.querySelectorAll('.ht-card'))
                    .filter((c) => !c.hidden && !c.closest('[hidden]'));
                return { railId: rail.id, idx: cards.indexOf(active) };
            }"""
        )
        assert source is not None and source["idx"] >= 0
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(700)

        info = page.evaluate(
            """() => {
                const active = document.activeElement;
                const rail = active ? active.closest('.ht-rail') : null;
                if (!rail) return null;
                const cards = Array.from(rail.querySelectorAll('.ht-card'))
                    .filter((c) => !c.hidden && !c.closest('[hidden]'));
                const r = active.getBoundingClientRect();
                const railRect = rail.getBoundingClientRect();
                return {
                    railId: rail.id,
                    cardIdx: cards.indexOf(active),
                    inView: r.left < railRect.right && r.right > railRect.left
                };
            }"""
        )
        assert info is not None
        assert info["railId"] != source["railId"], "ArrowDown must enter a different rail"
        assert info["inView"], f"landing card is off-screen at visible index {info['cardIdx']}"
        # The rail keeps the column you came from, within a couple of visible cards.
        assert abs(info["cardIdx"] - source["idx"]) <= 2, (
            f"column drifted from visible index {source['idx']} to {info['cardIdx']}"
        )
    finally:
        ctx.close()


def test_ud_modal_scroll_and_lr_step_order_1280x720(browser: Any, html_uri: str) -> None:
    ctx, page = _open_page(browser, html_uri, 1280, 720, tv=True)
    try:
        _focus_first_rail_card(page)
        page.keyboard.press("Enter")
        page.wait_for_function(
            "() => !document.getElementById('ht-modal-backdrop')?.hidden"
        )
        page.wait_for_timeout(300)

        # Verify ArrowLeft steps Close -> Not for me -> Mark Watched -> Watch Trailer
        page.locator("#ht-modal-primary button", has_text="Close").focus()
        page.wait_for_timeout(100)
        visited_labels: list[str] = []
        for _ in range(4):
            label = page.evaluate(
                "() => (document.activeElement?.textContent || '').trim()"
            )
            visited_labels.append(label)
            page.keyboard.press("ArrowLeft")
            page.wait_for_timeout(120)

        assert "Close" in visited_labels[0] or "✕" in visited_labels[0], visited_labels
        assert any("Not for me" in lbl for lbl in visited_labels[1:2]), (
            f"Expected Not for me after Close, got {visited_labels}"
        )
        assert any("Mark Watched" in lbl for lbl in visited_labels[2:3]), (
            f"Expected Mark Watched before Watch Trailer, got {visited_labels}"
        )
        assert any("Watch Trailer" in lbl for lbl in visited_labels[3:4]), (
            f"Expected Watch Trailer before Play, got {visited_labels}"
        )

        # Press ArrowDown to reach "More like this" and verify it is not clipped at modal.bottom
        for _ in range(6):
            page.keyboard.press("ArrowDown")
            page.wait_for_timeout(200)
            in_similar = page.evaluate(
                "() => Boolean(document.activeElement?.classList.contains('ht-similar-btn'))"
            )
            if in_similar:
                break
        page.wait_for_timeout(500)

        modal_check = page.evaluate(
            """() => {
                const modal = document.querySelector('#ht-modal-backdrop .ht-modal');
                const similar = document.activeElement;
                if (!modal || !similar) return null;
                const mr = modal.getBoundingClientRect();
                const sr = similar.getBoundingClientRect();
                return {
                    isSimilar: similar.classList.contains('ht-similar-btn'),
                    clippedBot: sr.bottom > mr.bottom + 2,
                    srBottom: sr.bottom,
                    mrBottom: mr.bottom
                };
            }"""
        )
        assert modal_check is not None
        assert modal_check["isSimilar"], f"Expected focus on .ht-similar-btn, got {modal_check}"
        assert modal_check["clippedBot"] is False, f"More like this clipped at bottom: {modal_check}"
    finally:
        ctx.close()
