"""Live Chromium Playwright E2E verification for CineQ v4.0 across Phone, Desktop & Smart TV."""

from __future__ import annotations

import functools
import http.server
import mimetypes
import socketserver
import threading
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

OUT_DIR = Path(__file__).resolve().parents[1] / "web" / "out"
BASE_PATH = "/home-theatre-ai"


class _BasePathHandler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path: str) -> str:
        clean = path.split("?", 1)[0].split("#", 1)[0]
        if clean == BASE_PATH or clean == f"{BASE_PATH}/":
            clean = "/index.html"
        elif clean.startswith(f"{BASE_PATH}/"):
            clean = clean[len(BASE_PATH) :]
        else:
            return str(OUT_DIR / "__missing_basepath_prefix__")
        self.path = clean
        return super().translate_path(clean)

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return


def _start_static_server(directory: Path):
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("image/svg+xml", ".svg")
    handler = functools.partial(_BasePathHandler, directory=str(directory))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, port


def _unlock_temp_profile(page, name: str) -> None:
    page.locator("#ht-gate-add-btn").click()
    page.locator("#ht-new-profile-name").fill(name)
    page.locator("#ht-gate-add-form button[type='submit']").click()
    page.wait_for_selector("#ht-gate-onboard-form, #ht-hero", timeout=10_000)
    if page.locator("#ht-gate-onboard-form").is_visible():
        page.locator("#ht-gate-onboard-form button:has-text('Skip for now')").click()
    page.wait_for_selector("#ht-hero", timeout=10_000)


@pytest.mark.skipif(not OUT_DIR.exists(), reason="Requires built web/out static export")
def test_cineq_mobile_desktop_and_tv_contracts():
    httpd, port = _start_static_server(OUT_DIR)
    base_url = f"http://127.0.0.1:{port}{BASE_PATH}"
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            for label, width, height, query in [
                ("phone-390x844", 390, 844, ""),
                ("desktop-1280x800", 1280, 800, ""),
                ("tv-1280x720", 1280, 720, "?tv=1"),
            ]:
                context = browser.new_context(viewport={"width": width, "height": height})
                page = context.new_page()
                console_errors: list[str] = []
                page.on(
                    "console",
                    lambda msg: console_errors.append(msg.text)
                    if msg.type == "error" and "Failed to load resource" not in msg.text
                    else None,
                )
                page.goto(f"{base_url}/{query}", wait_until="networkidle", timeout=30_000)
                _unlock_temp_profile(page, name=f"CineQ_{label}")
                page.wait_for_selector("#ht-ott-selector-btn", timeout=15_000)

                # Zero horizontal overflow across every viewport
                overflow = page.evaluate(
                    "document.documentElement.scrollWidth > window.innerWidth + 1"
                )
                assert not overflow, f"{label}: horizontal overflow detected"

                # Single OTT Platforms button + highlighted Surprise Me
                assert page.locator("#ht-ott-selector-btn").is_visible()
                assert page.locator("#ht-surprise-me-btn").is_visible()

                # Zero Not Interested buttons on Home cards
                assert page.locator("button[title='Not interested']").count() == 0

                # Open OTT Platform picker modal (code-split via next/dynamic)
                page.locator("#ht-ott-selector-btn").click()
                page.wait_for_selector("#ht-ott-picker-backdrop", state="visible", timeout=5_000)
                assert page.locator("#ht-ott-picker-backdrop").is_visible()
                page.keyboard.press("Escape")

                # TV must render zero backdrop-filter blurs and stay in ht-tv-mode
                if label == "tv-1280x720":
                    assert page.locator("html.ht-tv-mode").count() == 1
                    blurs = page.evaluate(
                        """() => Array.from(document.querySelectorAll('*'))
                            .filter(el => {
                                const cs = getComputedStyle(el);
                                return cs.backdropFilter && cs.backdropFilter !== 'none';
                            }).length"""
                    )
                    assert blurs == 0, f"{label}: expected 0 backdrop-filter blurs, found {blurs}"

                assert not console_errors, f"{label} console errors: {console_errors}"
                context.close()
            browser.close()
    finally:
        httpd.shutdown()
        httpd.server_close()
