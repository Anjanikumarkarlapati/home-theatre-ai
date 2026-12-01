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
import secrets
import sys
import time
import urllib.request

BASE = "https://api.agentphone.to/v1"


def call(method: str, path: str, api_key: str, body: dict | None = None) -> dict:
    """Single HTTP call to api.agentphone.to. Key never leaves this domain."""
    req = urllib.request.Request(BASE + path, method=method)
    req.add_header("Authorization", "Bearer " + api_key)
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, data=data, timeout=30) as resp:
        raw = resp.read().decode("utf-8")
    return json.loads(raw) if raw.strip() else {}


def say(msg: str) -> None:
    print(msg)


def main() -> int:
    ap = argparse.ArgumentParser(description="AgentPhone hotline setup for HomeTheatreAI")
    ap.add_argument("--api-key", default=os.environ.get("AGENTPHONE_API_KEY", ""),
                    help="sk_live_... key (or AGENTPHONE_API_KEY env). Never logged.")
    ap.add_argument("--execute", action="store_true",
                    help="Actually mutate the AgentPhone account (default: dry run)")
    ap.add_argument("--buy-number", action="store_true",
                    help="Also buy a US/CA number for the agent (paid action)")
    ap.add_argument("--country", default="US", help="Number country (US or CA)")
    ap.add_argument("--area-code", default="", help="3-digit area code (US/CA)")
    ap.add_argument("--relay-url", default="",
                    help="Supabase edge function URL (.../functions/v1/agentphone-webhook)")
    ap.add_argument("--relay-secret", default="",
                    help="Value of the AGENTPHONE_WEBHOOK_SECRET Supabase secret; "
                         "a fresh one is generated if omitted")
    args = ap.parse_args()

    api_key = args.api_key.strip()
    if not api_key:
        say("ERROR: no API key. export AGENTPHONE_API_KEY=sk_live_... or pass --api-key.")
        return 2
    if not api_key.startswith("sk_"):
        say("WARNING: key does not look like sk_live_... — aborting to avoid misuse.")
        return 2

    mode = "EXECUTE" if args.execute else "DRY-RUN (plan only; pass --execute to mutate)"
    say(f"AgentPhone hotline setup — {mode}")

    # --- 0. Orient: account snapshot (read-only, safe in dry-run) ---
    usage = call("GET", "/usage", api_key)
    say(f"Plan: {usage.get('plan')} | numbers: {usage.get('numbers')}")

    relay_url = args.relay_url.strip().rstrip("/")
    relay_secret = args.relay_secret.strip() or secrets.token_hex(16)
    if relay_url:
        webhook_url = relay_url + "?secret=" + relay_secret
    else:
        webhook_url = ""
        say("NOTE: no --relay-url given; the agent will be created without a webhook.\n"
            "      Deploy supabase/functions/agentphone-webhook first, then re-run\n"
            "      with --relay-url https://<ref>.supabase.co/functions/v1/agentphone-webhook")

    plan = [
        f"1. POST /agents        → 'Home Theatre TV Search' (voiceMode=webhook)",
        ("2. POST /numbers      → buy " + args.country + (" " + args.area_code if args.area_code else "")
         + " and attach (PAID — irreversible-ish: releasing gives the number back to the pool)")
        if args.buy_number else "2. POST /numbers      → skipped (no --buy-number)",
        f"3. POST /webhooks      → {webhook_url or '(no relay url provided)'}",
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
        ans = input(f"Buy a {args.country} number for agent {agent_id}? This may cost money. Type BUY to confirm: ")
        if ans.strip().upper() != "BUY":
            say("Number purchase skipped by user.")
        else:
            body = {"country": args.country, "agentId": agent_id}
            if args.area_code:
                body["areaCode"] = args.area_code
            number = call("POST", "/numbers", api_key, body)
            say(f"Bought number {number.get('phoneNumber')} ({number.get('id')})")

    if webhook_url:
        wh = call("POST", "/webhooks", api_key, {"url": webhook_url, "contextLimit": 5})
        say(f"Webhook set: {wh.get('url')} (secret saved on the AgentPhone side)")
        time.sleep(2)
        test = call("POST", "/webhooks/test", api_key)
        say(f"Webhook test: {json.dumps(test)[:200]}")

    say("\nNext steps (Supabase side):")
    say(f"  supabase secrets set AGENTPHONE_WEBHOOK_SECRET={relay_secret} HT_PAIRING_CODE=<same 4 digits as voice-config.js fixedCode>")
    say("  supabase functions deploy agentphone-webhook --no-verify-jwt")
    if number:
        say(f"  put hotlineNumber \"{number.get('phoneNumber')}\" in voice-config.js and redeploy")
    say("Done. The API key was used only against api.agentphone.to and never printed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
