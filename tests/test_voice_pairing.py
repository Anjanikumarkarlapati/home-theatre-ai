"""Phone-as-mic pairing (v3.3.2) — static contract tests.

The TV's microphone hardware can be dead on some panels; the fix is the phone
companion (`remote.html`) relaying speech transcripts over an ephemeral
Supabase Realtime broadcast channel into the hub's `htOnVoiceResult` path.
These tests pin the contract across the generated hub, the companion page and
the config file — no network access needed.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "index.html"
REMOTE = ROOT / "remote.html"
CONFIG = ROOT / "voice-config.js"
GENERATOR = ROOT / "generate_feed.py"


def test_companion_page_exists():
    assert REMOTE.is_file(), "remote.html must ship at repo root for GitHub Pages"


def test_companion_page_contract():
    html = REMOTE.read_text(encoding="utf-8")
    for marker in [
        "ht-voice-",                      # channel name prefix
        "#code=",                         # QR/hash prefill
        "webkitSpeechRecognition",        # phone-side mic (SpeechRecognition guard)
        "Push-to-talk",                   # never always-listening
        "presence",                       # presence → TV status dot
        "voice-config.js",                # shared config
        'aria-describedby="status"',       # code input linked to live status
        'id="disconnect-btn"',            # disconnect button inside input card
        "removeChannel",                  # disconnect tears down channel
    ]:
        assert marker in html, f"remote.html missing: {marker}"
    assert "e.key === \" \" || e.key === \"Spacebar\" || e.key === \"Enter\"" in html


def test_voice_config_file():
    js = CONFIG.read_text(encoding="utf-8")
    assert "window.HT_VOICE_CONFIG" in js
    assert "supabaseUrl" in js and "supabaseKey" in js
    # Safe-embedding guard: the service_role key must never be referenced.
    assert "service_role" not in js


def test_generator_template_contract():
    src = GENERATOR.read_text(encoding="utf-8")
    for marker in [
        'ht-pair-overlay',                # pairing dialog markup + CSS
        'ht-phone-btn',                   # Phone buttons (mood bar + search overlay)
        "voice-config.js",                # config loaded by the hub
        "htVoiceUnavailable",             # shell hook when the RecognizerIntent dies
        "loadScriptOnce",                 # lazy-load supabase-js + qrcode
        'event: "msg"',                   # broadcast receiver
        "15 * 60 * 1000",                 # stale-message guard (>15 min dropped)
        "removeChannel",                  # Shuffle must not leak old channels
    ]:
        assert marker in src, f"generate_feed.py template missing: {marker}"


def test_rendered_hub_contract():
    assert INDEX.is_file(), "index.html must be rendered (run: HT_RENDER_ONLY=1 python generate_feed.py)"
    html = INDEX.read_text(encoding="utf-8")
    for marker in [
        'id="ht-pair-overlay"',
        'id="ht-pair-qr"',
        'id="ht-pair-shuffle"',
        'id="ht-pair-close"',
        'id="ht-phone-btn"',
        'id="ht-phone-btn-overlay"',
        'src="voice-config.js"',
        "window.htOnVoiceResult",
        "window.htVoiceUnavailable",
        "ht-voice-",
    ]:
        assert marker in html, f"rendered index.html missing: {marker}"
    # Regression guard: pre-existing voice path must remain intact.
    assert "startVoiceSearch" in html
    assert "hasVoiceSearch" in html
