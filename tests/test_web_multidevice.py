"""Playwright multi-device viewport & layout verification for Home Theatre AI Next.js web app."""

import os
import pytest

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    sync_playwright = None


BASE_URL = os.environ.get("HT_WEB_URL", "http://127.0.0.1:3000")

VIEWPORTS = [
    ("mobile_390", 390, 844, ""),
    ("tablet_768", 768, 1024, ""),
    ("foldable_960", 960, 840, ""),
    ("tablet_4_3", 1024, 768, ""),
    ("tv_720p", 1280, 720, "?tv=1"),
    ("tv_1080p", 1920, 1080, "?tv=1"),
    ("laptop_1440", 1440, 900, ""),
    ("ultrawide_2560", 2560, 1080, ""),
]


@pytest.mark.skipif(sync_playwright is None, reason="Playwright not installed")
@pytest.mark.parametrize("name,width,height,query", VIEWPORTS)
def test_multidevice_viewport_invariants(name, width, height, query):
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(viewport={"width": width, "height": height})
        page.goto(f"{BASE_URL}/{query}", wait_until="networkidle")

        # Unlock primary profile if on profile gate
        gate_btn = page.locator("button:has-text('Anjani')")
        if gate_btn.count() > 0:
            gate_btn.first.click()
            page.wait_for_timeout(300)

        # 1. Zero horizontal overflow
        overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
        assert overflow <= 2, f"{name}: horizontal overflow detected ({overflow}px)"

        # 2. Zero backdrop-filter blur (10-foot 60fps discipline)
        blur_count = page.evaluate(
            """() => {
                let hits = 0;
                for (const el of document.querySelectorAll('*')) {
                    const bf = getComputedStyle(el).backdropFilter || '';
                    if (bf && bf !== 'none') hits++;
                }
                return hits;
            }"""
        )
        assert blur_count == 0, f"{name}: found {blur_count} elements with backdrop-filter"

        # 3. Mobile bottom nav strictly visible below 768px and hidden >=768px
        bottom_nav_visible = page.locator("#ht-bottom-nav").is_visible()
        if width < 768:
            assert bottom_nav_visible, f"{name}: #ht-bottom-nav must be visible on mobile"
        else:
            assert not bottom_nav_visible, f"{name}: #ht-bottom-nav must be hidden on >=768px"

        # 4. Verify TV vs non-TV voice mode attribute
        voice_mode = page.locator("[data-voice-mode]").first.get_attribute("data-voice-mode")
        if query == "?tv=1":
            assert voice_mode == "phone_remote", f"{name}: TV must use phone_remote voice mode"
        else:
            assert voice_mode == "built_in_mic", f"{name}: non-TV must use built_in_mic voice mode"

        browser.close()


@pytest.mark.skipif(sync_playwright is None, reason="Playwright not installed")
def test_remote_page_mobile_layout():
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(viewport={"width": 390, "height": 844})
        page.goto(f"{BASE_URL}/remote/?code=1234", wait_until="networkidle")

        mic_box = page.locator("#remote-mic-btn").bounding_box()
        assert mic_box is not None
        assert mic_box["width"] >= 88 and mic_box["height"] >= 88

        overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
        assert overflow <= 2

        browser.close()
