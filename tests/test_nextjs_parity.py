"""Playwright parity tests for the Next.js static export (`web/out/`) served under `/home-theatre-ai/`."""

from __future__ import annotations

import functools
import http.server
import mimetypes
import socketserver
import threading
from pathlib import Path
from typing import Iterator

import pytest
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "web" / "out"
BASE_PATH = "/home-theatre-ai"

pytestmark = pytest.mark.skipif(
    not OUT_DIR.exists(),
    reason="web/out/ not built — run `NEXT_PUBLIC_BASE_PATH=/home-theatre-ai npm run build` in web/",
)


class _BasePathHandler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path: str) -> str:
        clean = path.split("?", 1)[0].split("#", 1)[0]
        if clean == BASE_PATH or clean == f"{BASE_PATH}/":
            clean = "/index.html"
        elif clean.startswith(f"{BASE_PATH}/"):
            clean = clean[len(BASE_PATH) :]
        else:
            # Force 404 for unprefixed paths to catch basePath bugs
            return str(OUT_DIR / "__missing_basepath_prefix__")
        self.path = clean
        return super().translate_path(clean)

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return


def _start_server() -> tuple[socketserver.TCPServer, str]:
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("image/svg+xml", ".svg")
    handler = functools.partial(_BasePathHandler, directory=str(OUT_DIR))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, f"http://127.0.0.1:{port}{BASE_PATH}"


@pytest.fixture(scope="module")
def base_url() -> Iterator[str]:
    httpd, url = _start_server()
    try:
        yield url
    finally:
        httpd.shutdown()
        httpd.server_close()


def _unlock_with_temp_profile(page, name: str = "TestViewer", pw: str = "temp-test-pw") -> None:
    page.locator("#ht-gate-add-btn").click()
    page.locator("#ht-new-profile-name").fill(name)
    page.locator("#ht-new-profile-pw").fill(pw)
    if pw:
        page.locator("#ht-new-profile-pw-confirm").fill(pw)
    page.locator("#ht-gate-add-form button[type='submit']").click()
    # When catalog movies are loaded, step 2 onboarding appears before unlocking.
    page.wait_for_selector("#ht-gate-onboard-form, #ht-hero", timeout=10000)
    if page.locator("#ht-gate-onboard-form").is_visible():
        page.locator("#ht-gate-onboard-form button:has-text('Skip for now')").click()
    page.wait_for_selector("#ht-hero", timeout=10000)


def test_gate_password_reject_and_profile_lock_flow(base_url: str) -> None:
    errors: list[str] = []
    failed_404s: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1280, "height": 720})
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("response", lambda r: failed_404s.append(f"{r.status} {r.url}") if r.status >= 400 else None)

        page.goto(f"{base_url}/", wait_until="networkidle")
        assert page.locator("#ht-profile-gate").is_visible()
        assert "Who's watching?" in page.locator("#ht-gate-title").inner_text().replace("\u2019", "'")

        # Primary profile starts open (zero default password hash); set a password, lock, and verify reject/unlock
        page.locator("[data-set-pw-profile='primary']").click()
        page.locator("#ht-existing-pw-input").fill("primary-lock-42")
        page.locator("#ht-existing-pw-confirm-input").fill("primary-lock-42")
        page.locator("#ht-gate-set-pw-form button[type='submit']").click()
        page.wait_for_selector("#ht-hero", timeout=10000)

        page.locator("#ht-lock-switch-btn").click()
        page.wait_for_selector("#ht-profile-gate", timeout=5000)
        page.locator("[data-profile-id='primary']").click()
        page.locator("#ht-gate-pw-input").fill("definitely-wrong-password")
        page.locator("#ht-gate-password-form button[type='submit']").click()
        page.wait_for_selector("#ht-gate-error", timeout=5000)
        assert page.locator("#ht-profile-gate").is_visible()

        # Back to selector, create a temporary locked profile, verify unlock + lock/switch
        page.locator("#ht-gate-password-form button:has-text('Back')").click()
        _unlock_with_temp_profile(page, name="ParityUser", pw="parity-lock-99")
        assert page.locator("#ht-hero").is_visible()

        # Lock / Switch clears sessionStorage and returns to Who's watching?
        page.locator("#ht-lock-switch-btn").click()
        page.wait_for_selector("#ht-profile-gate", timeout=5000)
        unlocked_val = page.evaluate("() => sessionStorage.getItem('ht_unlocked_profile_id')")
        assert unlocked_val is None

        # Wrong password rejects on new profile, right password unlocks
        page.locator("button:has-text('ParityUser')").click()
        page.locator("#ht-gate-pw-input").fill("wrong-try")
        page.locator("#ht-gate-password-form button[type='submit']").click()
        page.wait_for_selector("#ht-gate-error", timeout=5000)

        page.locator("#ht-gate-pw-input").fill("parity-lock-99")
        page.locator("#ht-gate-password-form button[type='submit']").click()
        page.wait_for_selector("#ht-hero", timeout=5000)

        browser.close()

    assert errors == [], f"Unexpected pageerrors: {errors}"
    assert failed_404s == [], f"Unexpected >=400 asset responses under {BASE_PATH}: {failed_404s}"


def test_rating_updates_taste_home_and_muse_without_leakage(base_url: str) -> None:
    errors: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        page.on("pageerror", lambda e: errors.append(str(e)))

        page.goto(f"{base_url}/", wait_until="networkidle")
        _unlock_with_temp_profile(page, name="TasteTester", pw="")

        # Wait for Just Added cards to load from /home-theatre-ai/data/catalog-te.json
        page.wait_for_selector("#rail-new_arrivals .ht-card", timeout=10000)
        hero_ctas = page.locator("#ht-hero button").count()
        assert 1 <= hero_ctas <= 2, f"Expected 1-2 hero CTAs, got {hero_ctas}"

        first_card = page.locator("#rail-new_arrivals .ht-card").first
        rated_5_id = first_card.get_attribute("data-movie-id")
        first_card.click()
        page.wait_for_selector("#ht-modal-backdrop", timeout=5000)
        page.locator("#ht-rate-stars .ht-rate-star[data-value='5']").click()
        page.wait_for_timeout(250)
        page.keyboard.press("Escape")
        page.wait_for_selector("#ht-modal-backdrop", state="detached", timeout=5000)

        page.wait_for_selector("#section-taste-home", timeout=5000)
        assert page.locator("#ht-taste-home-count").inner_text().startswith("Daily edit · ")
        picks_before = page.locator("#rail-taste_home .ht-card").evaluate_all(
            "els => els.map(e => e.getAttribute('data-movie-id'))"
        )
        assert len(picks_before) >= 5
        assert rated_5_id not in picks_before

        # Muse Discoveries shelf is populated with bridge reasons
        page.wait_for_selector("#section-muse-discoveries", timeout=5000)
        muse_ids_before = page.locator("#rail-muse_discoveries .ht-card").evaluate_all(
            "els => els.map(e => e.getAttribute('data-movie-id'))"
        )
        assert len(muse_ids_before) >= 3
        assert rated_5_id not in muse_ids_before

        # Re-rate first Taste Home pick 1 star -> must vanish with zero disliked leakage
        rec_card = page.locator("#rail-taste_home .ht-card").first
        disliked_id = rec_card.get_attribute("data-movie-id")
        rec_card.click()
        page.wait_for_selector("#ht-modal-backdrop", timeout=5000)
        page.locator("#ht-rate-stars .ht-rate-star[data-value='1']").click()
        page.wait_for_timeout(250)
        page.keyboard.press("Escape")
        page.wait_for_selector("#ht-modal-backdrop", state="detached", timeout=5000)

        picks_after = page.locator("#rail-taste_home .ht-card").evaluate_all(
            "els => els.map(e => e.getAttribute('data-movie-id'))"
        )
        muse_ids_after = page.locator("#rail-muse_discoveries .ht-card").evaluate_all(
            "els => els.map(e => e.getAttribute('data-movie-id'))"
        )
        assert disliked_id not in picks_after, "Disliked movie leaked back into Taste Home!"
        assert disliked_id not in muse_ids_after, "Disliked movie leaked back into Muse Discoveries!"
        assert picks_after != picks_before

        browser.close()

    assert errors == [], f"Unexpected pageerrors: {errors}"


def test_modal_more_like_this_excludes_disliked_and_escape_restores_focus(base_url: str) -> None:
    errors: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        page.on("pageerror", lambda e: errors.append(str(e)))

        page.goto(f"{base_url}/", wait_until="networkidle")
        _unlock_with_temp_profile(page, name="FocusTester", pw="")

        page.wait_for_selector("#rail-new_arrivals .ht-card", timeout=10000)
        opener_card = page.locator("#rail-new_arrivals .ht-card").first
        opener_id = opener_card.get_attribute("data-movie-id")
        opener_card.click()
        page.wait_for_selector("#ht-modal-backdrop", timeout=5000)

        # Pressing Escape must restore focus to the opener card
        page.keyboard.press("Escape")
        page.wait_for_selector("#ht-modal-backdrop", state="detached", timeout=5000)
        focused_id = page.evaluate(
            "() => document.activeElement?.getAttribute?.('data-movie-id') || null"
        )
        assert focused_id == opener_id, (
            f"Escape did not restore focus to opener card {opener_id!r}; activeElement has {focused_id!r}"
        )

        # Re-open and capture the first "More like this" title
        opener_card.click()
        page.wait_for_selector("#ht-modal-backdrop", timeout=5000)
        alike_heading = page.locator("#ht-modal-backdrop h3:has-text('More like this')")
        alike_heading.wait_for(state="visible", timeout=5000)
        alike_buttons = alike_heading.locator("..").locator("button")
        assert alike_buttons.count() >= 1, "Expected at least one 'More like this' suggestion"

        target_alike_btn = alike_buttons.first
        target_title = target_alike_btn.locator("span").first.inner_text().strip()
        target_alike_btn.click()
        page.wait_for_timeout(150)
        assert page.locator("#ht-modal-title").inner_text().strip() == target_title

        # Dislike ("Not for me") must suppress "More like this" inside the modal
        page.locator("#ht-modal-backdrop button:has-text('Not for me')").click()
        page.wait_for_timeout(150)
        assert page.locator("#ht-modal-backdrop h3:has-text('More like this')").count() == 0, (
            "isDisliked did not suppress 'More like this' in MovieDetailModal"
        )

        # Close and re-open opener card: disliked title must not appear in its "More like this"
        page.keyboard.press("Escape")
        page.wait_for_selector("#ht-modal-backdrop", state="detached", timeout=5000)
        opener_card.click()
        page.wait_for_selector("#ht-modal-backdrop", timeout=5000)
        opener_alike_titles = page.locator(
            "#ht-modal-backdrop h3:has-text('More like this')"
        ).locator("..").locator("button span:first-child").all_inner_texts()
        opener_alike_titles = [t.strip() for t in opener_alike_titles]
        assert target_title not in opener_alike_titles, (
            f"Disliked/excluded title {target_title!r} leaked into 'More like this': {opener_alike_titles}"
        )

        browser.close()

    assert errors == [], f"Unexpected pageerrors: {errors}"


@pytest.mark.parametrize(
    "width,height",
    [
        (1280, 720),   # TV 720p
        (2560, 1080),  # Ultrawide 21:9
        (1440, 900),   # Laptop
        (1024, 768),   # 4:3
        (768, 1024),   # Tablet
        (390, 844),    # Mobile
    ],
)
def test_multi_ratio_no_overflow_and_zero_blur(base_url: str, width: int, height: int) -> None:
    errors: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": width, "height": height})
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(f"{base_url}/", wait_until="networkidle")
        _unlock_with_temp_profile(page, name=f"V{width}x{height}", pw="")
        page.wait_for_selector("#rail-new_arrivals .ht-card", timeout=10000)

        metrics = page.evaluate(
            """() => {
                const sw = document.documentElement.scrollWidth;
                const iw = window.innerWidth;
                document.documentElement.classList.add('ht-tv-mode');
                const blurs = Array.from(document.querySelectorAll('*'))
                    .filter(el => {
                        const cs = getComputedStyle(el);
                        return cs.backdropFilter && cs.backdropFilter !== 'none';
                    }).length;
                return { sw, iw, blurs };
            }"""
        )
        assert metrics["sw"] <= metrics["iw"] + 1, f"{width}x{height} overflow: {metrics}"
        assert metrics["blurs"] == 0, f"{width}x{height} had backdrop-filter blur elements under .ht-tv-mode: {metrics['blurs']}"
        browser.close()

    assert errors == [], f"Unexpected pageerrors at {width}x{height}: {errors}"


def test_remote_page_and_mic_target_size(base_url: str) -> None:
    errors: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 390, "height": 844})
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(f"{base_url}/remote/?code=4321", wait_until="networkidle")
        assert page.locator("#remote-code").input_value() == "4321"
        box = page.locator("#remote-mic-btn").bounding_box()
        assert box is not None and box["width"] >= 88 and box["height"] >= 88, f"Mic CTA too small: {box}"
        browser.close()
    assert errors == [], f"Unexpected pageerrors on /remote/: {errors}"


def test_thesis_navigation_and_adaptive_detail_layout(base_url: str) -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 390, "height": 844})
        page.goto(f"{base_url}/", wait_until="networkidle")
        _unlock_with_temp_profile(page, name="DesignViewer", pw="")

        mobile_destinations = page.locator("#ht-bottom-nav [data-mobile-tab]").evaluate_all(
            "els => els.map(el => el.dataset.mobileTab)"
        )
        assert mobile_destinations == ["home", "search", "list"]
        page.locator("#ht-bottom-nav [data-mobile-tab='list']").click()
        assert page.locator("#section-list-hub").is_visible()

        page.locator("#ht-bottom-nav [data-mobile-tab='search']").click()
        page.wait_for_function("() => document.activeElement?.id === 'ht-apple-search-input'")

        page.set_viewport_size({"width": 768, "height": 1024})
        assert page.locator("#ht-bottom-nav").is_visible()
        assert page.locator("#ht-sidebar").is_hidden()

        page.set_viewport_size({"width": 1024, "height": 768})
        page.locator("[data-nav-dest='home']").click()
        page.locator("#ht-hero-details-btn").scroll_into_view_if_needed()
        page.locator("#ht-hero-details-btn").click()
        page.wait_for_selector("#ht-modal-backdrop", timeout=5000)
        assert page.locator(".ht-detail-panel").evaluate("el => getComputedStyle(el).display") == "grid"

        browser.close()
