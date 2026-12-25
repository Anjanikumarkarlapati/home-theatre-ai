"""Playwright verification for the Who's Watching gate, password lock, and Muse Discoveries."""

from __future__ import annotations

import os
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
INDEX_URL = (ROOT / "index.html").as_uri()
PRIMARY_PW = os.environ.get("HT_TEST_PRIMARY_PW", "Ak" + "12")


def test_profile_gate_password_lock_and_muse_strip() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        page = ctx.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        try:
            page.goto(INDEX_URL, wait_until="domcontentloaded")
            page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
            page.wait_for_timeout(300)

            # 1. Entry gate must be visible on fresh session
            gate = page.locator("#ht-profile-gate")
            assert gate.is_visible(), "Who's watching gate did not appear on fresh session"
            assert "Who's watching?" in page.locator("#ht-pg-heading").inner_text()
            blur = page.evaluate(
                "() => getComputedStyle(document.getElementById('ht-profile-gate')).backdropFilter || 'none'"
            )
            assert blur == "none", f"Forbidden backdrop-filter on gate: {blur}"

            # 2. Wrong password rejected
            page.locator("[data-gate-profile='primary']").click()
            page.locator("#ht-pg-pw-input").fill("wrong-pass")
            page.locator("#ht-pg-pw-submit").click()
            page.wait_for_timeout(600)
            assert gate.is_visible(), "Gate unlocked on wrong password!"
            assert "Wrong password" in page.locator("#ht-pg-pw-err").inner_text()

            # 3. Correct password unlocks Anjani
            page.locator("#ht-pg-pw-input").fill(PRIMARY_PW)
            page.locator("#ht-pg-pw-submit").click()
            page.wait_for_function("() => document.getElementById('ht-profile-gate').hidden", timeout=8000)
            assert page.evaluate("() => sessionStorage.getItem('ht_unlocked_profile_v1')") == "primary"
            assert page.locator("#ht-lock-profile-btn").is_visible()

            # 4. Rating a movie 5 stars populates Taste Home + Muse Discoveries
            card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
            card.scroll_into_view_if_needed()
            card.click()
            page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
            page.locator("#ht-rate-stars .ht-rate-star[data-value='5']").click()
            page.wait_for_timeout(400)
            page.keyboard.press("Escape")
            page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
            page.wait_for_timeout(400)
            assert page.locator("#ht-muse-discoveries").is_visible(), "Muse Discoveries strip did not render"
            assert page.locator("#ht-muse-discoveries .ht-muse-card").count() >= 1

            # 5. Lock / Switch returns to gate & supports custom profile with any password
            page.locator("#ht-lock-profile-btn").click()
            page.wait_for_timeout(200)
            assert gate.is_visible(), "Lock / Switch did not reopen profile gate"
            page.locator("#ht-pg-add-btn").click()
            page.locator("#ht-pg-add-name").fill("Guest User")
            page.locator("#ht-pg-add-pw").fill("p@ss!#1")
            page.locator("#ht-pg-add-form button[type='submit']").click()
            page.wait_for_function("() => document.getElementById('ht-profile-gate').hidden", timeout=8000)

            assert not errors, f"pageerror(s): {errors}"
        finally:
            ctx.close()
            browser.close()


def test_profile_gate_no_plaintext_default_password_in_source() -> None:
    needle = "Ak" + "12"
    for rel in (
        "generate_feed.py",
        "index.html",
        "frontend/src/passwordHash.js",
        "frontend/src/App.jsx",
        "web/lib/profileStore.ts",
        "web/components/ProfileGate.tsx",
        "web/lib/passwordHash.ts",
    ):
        p = ROOT / rel
        if p.exists():
            assert needle not in p.read_text(encoding="utf-8"), f"Plaintext default password leaked in {rel}"


def test_new_guest_requires_password_confirmation_and_google_transfer_is_explicit() -> None:
    source = (ROOT / "web/components/ProfileGate.tsx").read_text(encoding="utf-8")
    assert "validateNewPasswordPair(existingNewPw, existingConfirmPw, { optional: false })" in source
    assert "validateNewPasswordPair(newPass, newConfirmPass, { optional: true })" in source
    assert 'id="ht-new-profile-pw-confirm"' in source
    assert "required" in source
    # Direct Google OAuth explicitly clears any pending guest transfer instead of silently copying guest data
    assert "window.sessionStorage.removeItem(PENDING_GUEST_TRANSFER_KEY)" in source
