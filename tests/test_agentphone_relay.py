"""AgentPhone "call the TV" hotline relay (static contract tests).

Design (confirmed with the user): an AgentPhone number receives household
calls; AgentPhone streams STT and POSTs the transcript to a Supabase Edge
Function; the function relays it onto the same `ht-voice-<code>` broadcast
channel the TV hub listens on. These tests pin that contract without any
network or credentials. The user's API key is NEVER needed here and must
never appear in any repo file.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FN = ROOT / "supabase" / "functions" / "agentphone-webhook" / "index.ts"
SETUP = ROOT / "tools" / "setup_agentphone.py"
GENERATOR = ROOT / "generate_feed.py"
CONFIG = ROOT / "voice-config.js"


def test_edge_function_contract():
    src = FN.read_text(encoding="utf-8")
    for marker in [
        "agentphone-webhook",           # deployable function name/documented flow
        "AGENTPHONE_WEBHOOK_SECRET",    # shared-secret gate
        'channel === "voice"',          # voice: transcript → spoken confirmation
        'channel === "sms"',            # sms: body → relay
        'data?.transcript',             # AgentPhone STT field
        "ht-voice-",                    # same channel family the hub listens on
        'event: "voice_query"',         # same broadcast event the Next.js hub handles
        'type: "voice_query"',          # typed voice_query payload
        "Date.now()",                   # ts freshness stamp (hub drops >15 min)
        '"text"',                       # voice webhooks must reply {"text": ...}
    ]:
        assert marker in src, f"edge function missing: {marker}"
    # No hardcoded secrets/keys in the function.
    assert "sk_live" not in src


def test_setup_script_safety():
    src = SETUP.read_text(encoding="utf-8")
    # The key is only ever sent to the AgentPhone base URL.
    assert src.count("https://api.agentphone.to") == 1, "single, dedicated base URL"
    base_line = src.split("BASE = ", 1)[1].split("\n", 1)[0]
    assert base_line.strip() == '"https://api.agentphone.to/v1"', f"unexpected BASE URL: {base_line!r}"
    # Mutations are opt-in.
    assert '--execute' in src and "DRY-RUN" in src
    # Number purchase requires explicit confirmation.
    assert "--buy-number" in src and "Type BUY to confirm" in src
    # The key is never printed.
    assert src.count("api_key") >= 1 and 'print(api_key)' not in src and f"f\"{{api_key}}" not in src


def test_hotline_wiring():
    # Config exposes the two hotline knobs.
    cfg = CONFIG.read_text(encoding="utf-8")
    assert "hotlineNumber" in cfg
    assert "fixedCode" in cfg
    assert "HT_PAIRING_CODE" in cfg  # documented cross-config contract
    # Hub template displays the hotline and supports the fixed code.
    gen = GENERATOR.read_text(encoding="utf-8")
    for marker in [
        "ht-pair-hotline",
        "ht-pair-hotline-number",
        "VOICE_CFG.hotlineNumber",
        "VOICE_CFG.fixedCode",
        "pairSubscribe(pairCode)",  # fixed-code auto-subscribe at page load
        "pairShuffleEl.hidden = true",
    ]:
        assert marker in gen, f"generate_feed.py template missing: {marker}"
