#!/usr/bin/env python3
"""HomeTheatreAI · AgentPhone hotline setup (guided, safe by default).

Wires the "call the TV" voice path: creates the AgentPhone agent, (optionally)
buys a phone number, and points the project webhook at the Supabase Edge
Function relay (supabase/functions/agentphone-webhook/index.ts).

Safety rules enforced here:
- The API key is sent ONLY to the AgentPhone API (the single BASE constant
  below) and is never printed
  or logged.
- NOTHING mutates your AgentPhone account (and no number is bought) unless
  you pass --execute. Without it, the script prints the exact plan.
- Buying a number is a real (possibly paid) action: with --execute you must
  also confirm interactively at the prompt.

Usage:
  export AGENTPHONE_API_KEY=sk_live_...
  python tools/setup_agentphone.py                       # plan only (dry run)
  python tools/setup_agentphone.py --execute             # agent + webhook (no number)
  python tools/setup_agentphone.py --execute --buy-number # agent + webhook + buy US number
Optional:
  --country US --area-code 415     # number preferences
  --relay-url https://<ref>.supabase.co/functions/v1/agentphone-webhook
  --relay-secret <same value as supabase secret AGENTPHONE_WEBHOOK_SECRET>
After running, configure on the Supabase side:
  supabase secrets set AGENTPHONE_WEBHOOK_SECRET=<secret> HT_PAIRING_CODE=<4-digit code>
  and set the matching fixedCode + hotlineNumber in voice-config.js.
"""

import argparse
import json
import os
import re
import secrets
import sys
import time
import urllib.parse
import urllib.request

BASE = "https://api.agentphone.to/v1"
_MAX_RESPONSE_BYTES = 1_048_576
_ALLOWED_COUNTRIES = frozenset({"US", "CA"})


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Refuse HTTP redirects so the Bearer token never leaves BASE's host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise RuntimeError(f"Refusing unexpected redirect (HTTP {code}) from AgentPhone API")


_OPENER = urllib.request.build_opener(_NoRedirectHandler())


def _validate_relay_url(raw: str) -> str:
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("--relay-url must be a valid https:// URL without embedded credentials.")
    if parsed.query or parsed.fragment:
        raise ValueError("--relay-url must not include query parameters or fragments.")
    return urllib.parse.urlunparse((parsed.scheme, parsed.netloc, parsed.path.rstrip("/"), "", "", ""))


def _redact_url_secret(raw_url: str) -> str:
    if not raw_url:
        return ""
    return re.sub(r"([?&]secret=)[^&]+", r"\1<redacted>", str(raw_url))


def call(method: str, path: str, api_key: str, body: dict | None = None) -> dict:
    """Single HTTP call to AgentPhone API. Key never leaves BASE and redirects are blocked."""
    if not path.startswith("/") or path.startswith("//") or ".." in path:
        raise ValueError(f"Unsafe API path: {path!r}")
    req = urllib.request.Request(BASE + path, method=method)
    req.add_header("Authorization", "Bearer " + api_key)
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        req.add_header("Content-Type", "application/json")
    with _OPENER.open(req, data=data, timeout=30) as resp:
        raw = resp.read(_MAX_RESPONSE_BYTES + 1)
    if len(raw) > _MAX_RESPONSE_BYTES:
        raise RuntimeError("AgentPhone API response exceeded 1 MiB safety limit")
    text = raw.decode("utf-8")
    return json.loads(text) if text.strip() else {}


def say(msg: str) -> None:
    print(msg)


def main() -> int:
    ap = argparse.ArgumentParser(description="AgentPhone hotline setup for HomeTheatreAI")
    ap.add_argument("--api-key", default=os.environ.get("AGENTPHONE_API_KEY", ""),
                    help="AgentPhone secret key (prefer AGENTPHONE_API_KEY env to keep out of shell history). Never logged.")
    ap.add_argument("--execute", action="store_true",
                    help="Actually mutate the AgentPhone account (default: dry run)")
    ap.add_argument("--buy-number", action="store_true",
                    help="Also buy a US/CA number for the agent (paid action)")
    ap.add_argument("--country", default="US", help="Number country (US or CA)")
    ap.add_argument("--area-code", default="", help="3-digit area code (US/CA)")
    ap.add_argument("--relay-url", default="",
                    help="Supabase edge function URL (.../functions/v1/agentphone-webhook)")
    ap.add_argument("--relay-secret", default=os.environ.get("AGENTPHONE_WEBHOOK_SECRET", ""),
                    help="Value of AGENTPHONE_WEBHOOK_SECRET (prefer env var); "
                         "a fresh one is generated if omitted")
    args = ap.parse_args()

    api_key = args.api_key.strip()
    if not api_key:
        say("ERROR: no API key. export AGENTPHONE_API_KEY=... or pass --api-key.")
        return 2
    if not api_key.startswith("sk_"):
        say("WARNING: key does not look like an sk_ secret key — aborting to avoid misuse.")
        return 2

    country = args.country.strip().upper()
    if country not in _ALLOWED_COUNTRIES:
        say("ERROR: --country must be US or CA.")
        return 2
    area_code = args.area_code.strip()
    if area_code and not re.fullmatch(r"\d{3}", area_code):
        say("ERROR: --area-code must be exactly 3 digits.")
        return 2

    supplied_secret = args.relay_secret.strip()
    relay_secret = supplied_secret or secrets.token_hex(16)
    generated_secret = not bool(supplied_secret)
    relay_url_raw = args.relay_url.strip()
    webhook_url = ""
    webhook_url_display = "(no relay url provided)"
    if relay_url_raw:
        try:
            relay_url = _validate_relay_url(relay_url_raw)
        except ValueError as exc:
            say(f"ERROR: {exc}")
            return 2
        webhook_url = relay_url + "?" + urllib.parse.urlencode({"secret": relay_secret})
        webhook_url_display = relay_url + "?secret=<redacted>"
    else:
        say("NOTE: no --relay-url given; the agent will be created without a webhook.\n"
            "      Deploy supabase/functions/agentphone-webhook first, then re-run\n"
            "      with --relay-url https://<ref>.supabase.co/functions/v1/agentphone-webhook")

    mode = "EXECUTE" if args.execute else "DRY-RUN (plan only; pass --execute to mutate)"
    say(f"AgentPhone hotline setup — {mode}")

    # --- 0. Orient: account snapshot (read-only, safe in dry-run) ---
    usage = call("GET", "/usage", api_key)
    say(f"Plan: {usage.get('plan')} | numbers: {usage.get('numbers')}")

    plan = [
        "1. POST /agents        → 'Home Theatre TV Search' (voiceMode=webhook)",
        ("2. POST /numbers      → buy " + country + (" " + area_code if area_code else "")
         + " and attach (PAID — irreversible-ish: releasing gives the number back to the pool)")
        if args.buy_number else "2. POST /numbers      → skipped (no --buy-number)",
        f"3. POST /webhooks      → {webhook_url_display}",
        "4. POST /webhooks/test → verify delivery",
    ]
    for step in plan:
        say("   " + step)
    if not args.execute:
        say("\nDry run complete. Re-run with --execute to apply.")
        return 0

    # --- Execute ---
    agent = call("POST", "/agents", api_key, {
        "name": "Home Theatre TV Search",
        "description": "Relays spoken movie searches from the household to the TV hub",
        "voiceMode": "webhook",
        "beginMessage": "Hi! Say the name of a movie or a mood, and it will appear on the TV.",
    })
    agent_id = agent.get("id", "")
    say(f"Created agent {agent_id}")

    number = None
    if args.buy_number:
        ans = input(f"Buy a {country} number for agent {agent_id}? This may cost money. Type BUY to confirm: ")
        if ans.strip().upper() != "BUY":
            say("Number purchase skipped by user.")
        else:
            body = {"country": country, "agentId": agent_id}
            if area_code:
                body["areaCode"] = area_code
            number = call("POST", "/numbers", api_key, body)
            say(f"Bought number {number.get('phoneNumber')} ({number.get('id')})")

    if webhook_url:
        wh = call("POST", "/webhooks", api_key, {"url": webhook_url, "contextLimit": 5})
        say(f"Webhook set: {_redact_url_secret(wh.get('url', ''))} (secret saved on the AgentPhone side)")
        time.sleep(2)
        test = call("POST", "/webhooks/test", api_key)
        say(f"Webhook test: {_redact_url_secret(json.dumps(test))[:200]}")

    say("\nNext steps (Supabase side):")
    if generated_secret and webhook_url:
        say(f"  Generated webhook secret (store immediately in Supabase secrets, not echoed elsewhere): {relay_secret}")
        say("  supabase secrets set AGENTPHONE_WEBHOOK_SECRET=<generated value above> HT_PAIRING_CODE=<same 4 digits as voice-config.js fixedCode>")
    else:
        say("  supabase secrets set AGENTPHONE_WEBHOOK_SECRET=<your configured secret> HT_PAIRING_CODE=<same 4 digits as voice-config.js fixedCode>")
    say("  supabase functions deploy agentphone-webhook --no-verify-jwt")
    if number:
        say(f"  put hotlineNumber \"{number.get('phoneNumber')}\" in voice-config.js and redeploy")
    say("Done. The API key was used only against the AgentPhone API endpoint and never printed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
