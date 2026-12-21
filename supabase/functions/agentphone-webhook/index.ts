// HomeTheatreAI · AgentPhone → TV relay (Supabase Edge Function)
//
// The TV's microphone hardware can be dead; this function is the webhook that
// AgentPhone calls when someone in the household dials the hotline (or texts
// it) and speaks/types a movie search. It relays the transcript onto the same
// ephemeral Supabase Realtime broadcast channel the TV hub already listens on,
// so the query lands in the TV search exactly like the phone-companion path.
//
// Flow:
//   Caller dials AgentPhone number → AgentPhone streams STT → POSTs here
//   → this function broadcasts {type:"transcript", text} to channel
//     ht-voice-<HT_PAIRING_CODE> → TV hub fills the search box
//   → function replies {"text": "Searching X on the TV"} so the caller
//     hears spoken confirmation.
//
// Required environment (set with: supabase secrets set ...):
//   AGENTPHONE_WEBHOOK_SECRET  shared secret; AgentPhone's configured webhook
//                              URL must carry it as ?secret=<value>
//   HT_PAIRING_CODE            the 4-digit pairing code (4 digits). For the
//                              hotline, the TV side must use the SAME fixed
//                              code: set voiceConfig.fixedCode in
//                              voice-config.js to this value.
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  (auto-injected by Supabase)
//
// Deploy:
//   supabase functions deploy agentphone-webhook --no-verify-jwt
// Then set the AgentPhone project webhook URL to:
//   https://<project-ref>.supabase.co/functions/v1/agentphone-webhook?secret=<AGENTPHONE_WEBHOOK_SECRET>
//
// Notes:
// - Voice webhooks MUST return a JSON object with a "text" field (AgentPhone
//   ignores non-object responses and the caller hears silence).
// - SMS webhooks only need a 200 OK.
// - Freshness/sanity gates mirror the hub: text is trimmed to 120 chars and
//   stamped with ts, so stale/oversized payloads are dropped TV-side.

import { createClient } from "npm:@supabase/supabase-js@2";

const JSON_HEADERS = { "Content-Type": "application/json" };

function voiceReply(text: string): Response {
  return new Response(JSON.stringify({ text }), { status: 200, headers: JSON_HEADERS });
}

function smsReply(): Response {
  return new Response("OK", { status: 200 });
}

Deno.serve(async (req: Request) => {
  // --- Gate 1: shared-secret check (AgentPhone webhook URL carries it) ---
  const url = new URL(req.url);
  const got = url.searchParams.get("secret") ?? "";
  const expected = Deno.env.get("AGENTPHONE_WEBHOOK_SECRET") ?? "";
  if (!expected || got !== expected) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: JSON_HEADERS,
    });
  }

  // --- Parse the AgentPhone event ---
  let payload: any = null;
  try {
    payload = await req.json();
  } catch (_) {
    return voiceReply("Sorry, I could not process that. Try again.");
  }
  const channel = String(payload?.channel ?? "");
  const event = String(payload?.event ?? "");

  let query = "";
  let kind = "transcript";
  if (channel === "voice") {
    // Inbound speech transcript (streaming STT). Non-speech events (greeting
    // turns, call.started/ended with empty transcript) get a no-op reply.
    query = String(payload?.data?.transcript ?? "").trim();
    kind = "transcript";
  } else if (channel === "sms") {
    query = String(payload?.data?.body ?? "").trim();
    kind = "text";
  } else {
    // Unknown channel: ack without speech.
    return new Response(JSON.stringify({ ok: true, event }), {
      status: 200,
      headers: JSON_HEADERS,
    });
  }

  // --- Gate 2: sanity — empty or oversized queries never reach the TV ---
  query = query.slice(0, 120).trim();
  if (!query) {
    if (channel === "voice") {
      return voiceReply("I didn't catch that. Please say the movie name again.");
    }
    return smsReply();
  }

  // --- Relay onto the TV channel ---
  const code = String(Deno.env.get("HT_PAIRING_CODE") ?? "").trim();
  if (!/^\d{4}$/.test(code)) {
    return voiceReply("The TV relay is not configured yet.");
  }
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { realtime: { params: { eventsPerSecond: 8 } } },
  );
  const ch = supabase.channel(`ht-voice-${code}`, {
    config: { broadcast: { self: false }, presence: { key: "agentphone" } },
  });

  const subscribed = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 2500);
    ch.subscribe((status: string) => {
      if (status === "SUBSCRIBED") {
        clearTimeout(timer);
        resolve(true);
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        clearTimeout(timer);
        resolve(false);
      }
    });
  });

  if (!subscribed) {
    await supabase.removeChannel(ch);
    return voiceReply("I could not reach the TV right now. Try again shortly.");
  }

  await ch.send({
    type: "broadcast",
    event: "voice_query",
    payload: { type: "voice_query", query, ts: Date.now(), source: "agentphone" },
  });
  await supabase.removeChannel(ch);

  if (channel === "voice") {
    return voiceReply(`Searching ${query} on the TV.`);
  }
  return smsReply();
});
