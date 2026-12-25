"""Playwright proof: platform pills, brand logos and allowlisted OTT redirects."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

playwright_sync = pytest.importorskip("playwright.sync_api")

REPO_ROOT = Path(__file__).resolve().parent.parent
INDEX_HTML = REPO_ROOT / "index.html"

DESKTOP_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)


@pytest.fixture(scope="module")
def browser():
    with playwright_sync.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def _open(browser):
    ctx = browser.new_context(viewport={"width": 1280, "height": 800}, user_agent=DESKTOP_UA)
    ctx.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
    # Mock only external http(s) traffic so the redirect flow runs without
    # hitting real OTT sites; the file:// hub itself is untouched.
    ctx.route(re.compile(r"^https?://"), lambda route: route.fulfill(status=200, content_type="text/html", body=""))
    page = ctx.new_page()
    page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    _act_desktop(page)
    page.wait_for_timeout(250)
    return ctx, page


def _act_desktop(page):
    """Flip the hub's input-modality tracker to pointer mode (ht-input-pointer).

    The hub boots in D-pad mode, which hides every card's pointer CTA row
    (html.ht-input-dpad .ht-card .ht-card-cta-row { display: none }) until the
    first real mousemove lands (generate_feed.py). A desktop session fires
    that immediately, so the desktop proof must too — without it no card's
    Details button is ever visible or clickable."""
    page.mouse.move(640, 400)


def _catalog(page):
    return page.evaluate(
        "() => JSON.parse(document.getElementById('ht-catalog-data').textContent || '{}')"
    )


def test_pills_carry_brand_logos_and_never_filter_to_an_empty_grid(browser):
    ctx, page = _open(browser)
    try:
        pills = page.eval_on_selector_all(
            "[data-filter-plat]:not([data-filter-plat='ALL'])",
            "els => els.map(el => ({"
            "plat: el.getAttribute('data-filter-plat'),"
            "hasLogo: !!el.querySelector('.ht-ott-ico svg'),"
            "w: el.getBoundingClientRect().width}))",
        )
        assert pills, "platform pills must render"
        for p in pills:
            assert p["hasLogo"], f"{p['plat']} pill lost its brand logo"
            assert p["w"] > 0
        for p in pills:
            page.click(f"[data-filter-plat='{p['plat']}']")
            page.wait_for_timeout(200)
            visible = page.locator(".ht-card:not([hidden])").count()
            assert visible >= 1, f"{p['plat']} pill filtered to an empty grid"
        # Configured-but-absent platform (ETV Win) offers no dead pill.
        catalog = _catalog(page)
        carries_etv = any("ETV Win" in (m.get("platforms") or []) for m in catalog.values())
        plats = [p["plat"] for p in pills]
        if not carries_etv:
            assert "ETV Win" not in plats
    finally:
        ctx.close()


def test_launch_button_redirects_to_the_allowlisted_platform_host(browser):
    ctx, page = _open(browser)
    try:
        catalog = _catalog(page)
        expected = {"Netflix": "netflix.com", "JioHotstar": "hotstar.com", "ZEE5": "zee5.com"}
        for plat, host_frag in expected.items():
            page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
            page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
            _act_desktop(page)
            page.wait_for_timeout(250)
            candidates = [
                m for m in catalog.values()
                if any(a.get("platform") == plat for a in (m.get("actions") or []))
            ]
            target = None
            for cand in candidates:
                if page.locator(f"[data-open-movie='{cand['id']}']").first.is_visible():
                    target = cand
                    break
            assert target, f"no clickable card carries a {plat} launch action"
            page.locator(f"[data-open-movie='{target['id']}']").first.click()
            page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
            btn = page.locator(f"#ht-modal-backdrop [data-platform='{plat}']").first
            btn.click()
            page.wait_for_url(re.compile(rf"https?://[^/]*{re.escape(host_frag)}"), timeout=8000)
            assert host_frag in page.url, f"{plat} redirected to {page.url}"
    finally:
        ctx.close()
