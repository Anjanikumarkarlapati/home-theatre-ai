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
//   AGENTPHONE_WEBHOOK_SECRET  shared secret; send via x-webhook-secret header
//                              (preferred) or ?secret=<value> query param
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
const MAX_BODY_BYTES = 65_536;
const MAX_QUERY_LEN = 120;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;

function voiceReply(text: string): Response {
  return new Response(JSON.stringify({ text }), { status: 200, headers: JSON_HEADERS });
}

function smsReply(): Response {
  return new Response("OK", { status: 200 });
}

async function constantTimeSecretEqual(got: string, expected: string): Promise<boolean> {
  if (!expected || !got) return false;
  const enc = new TextEncoder();
  const [gotHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(got)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  const a = new Uint8Array(gotHash);
  const b = new Uint8Array(expectedHash);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function readBoundedText(req: Request, maxBytes: number): Promise<string | null> {
  const contentLength = req.headers.get("content-length");
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch (_) { /* ignore */ }
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

Deno.serve(async (req: Request) => {
  // --- Gate 0: POST only ---
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: { ...JSON_HEADERS, Allow: "POST" },
    });
  }

  // --- Gate 1: constant-time shared-secret check (header preferred, ?secret= supported) ---
  const url = new URL(req.url);
  const got = (req.headers.get("x-webhook-secret") ?? url.searchParams.get("secret") ?? "").trim();
  const expected = (Deno.env.get("AGENTPHONE_WEBHOOK_SECRET") ?? "").trim();
  if (!(await constantTimeSecretEqual(got, expected))) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: JSON_HEADERS,
    });
  }

  // --- Gate 1b: bounded body read + strict JSON object shape check ---
  let rawBody: string | null = null;
  try {
    rawBody = await readBoundedText(req, MAX_BODY_BYTES);
  } catch (_) {
    return voiceReply("Sorry, I could not process that. Try again.");
  }
  if (rawBody === null) {
    return new Response(JSON.stringify({ error: "payload_too_large" }), {
      status: 413,
      headers: JSON_HEADERS,
    });
  }

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(rawBody);
  } catch (_) {
    return voiceReply("Sorry, I could not process that. Try again.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return voiceReply("Sorry, I could not process that. Try again.");
  }
  const payload = parsed as { channel?: unknown; event?: unknown; data?: { transcript?: unknown; body?: unknown } };
  const channel = typeof payload.channel === "string" ? payload.channel : "";
  const event = typeof payload.event === "string" ? payload.event.slice(0, 64) : "";

  let query = "";
  if (channel === "voice") {
    // Inbound speech transcript (streaming STT). Non-speech events (greeting
    // turns, call.started/ended with empty transcript) get a no-op reply.
    query = typeof payload?.data?.transcript === "string" ? payload.data.transcript : "";
  } else if (channel === "sms") {
    query = typeof payload?.data?.body === "string" ? payload.data.body : "";
  } else {
    // Unknown channel: ack without speech.
    return new Response(JSON.stringify({ ok: true, event }), {
      status: 200,
      headers: JSON_HEADERS,
    });
  }

  // --- Gate 2: sanity — control-char strip + empty/oversized queries never reach the TV ---
  query = query.replace(CONTROL_CHARS_RE, " ").replace(/\s+/g, " ").trim().slice(0, MAX_QUERY_LEN).trim();
  if (!query) {
    if (channel === "voice") {
      return voiceReply("I didn't catch that. Please say the movie name again.");
    }
    return smsReply();
  }

  // --- Relay onto the TV channel ---
  const code = String(Deno.env.get("HT_PAIRING_CODE") ?? "").trim();
  const supabaseUrl = String(Deno.env.get("SUPABASE_URL") ?? "").trim();
  const serviceKey = String(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
  if (!/^\d{4}$/.test(code) || !supabaseUrl.startsWith("https://") || !serviceKey) {
    return voiceReply("The TV relay is not configured yet.");
  }
  const supabase = createClient(
    supabaseUrl,
    serviceKey,
    { realtime: { params: { eventsPerSecond: 8 } } },
  );
  const ch = supabase.channel(`ht-voice-${code}`, {
    config: { broadcast: { self: false }, presence: { key: "agentphone" } },
  });

  try {
    const subscribed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 2500);
      ch.subscribe((status: string) => {
        if (status === "SUBSCRIBED") {
          clearTimeout(timer);
          resolve(true);
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          clearTimeout(timer);
          resolve(false);
        }
      });
    });

    if (!subscribed) {
      return voiceReply("I could not reach the TV right now. Try again shortly.");
    }

    await ch.send({
      type: "broadcast",
      event: "voice_query",
      payload: { type: "voice_query", query, ts: Date.now(), source: "agentphone" },
    });
  } catch (_) {
    return voiceReply("I could not reach the TV right now. Try again shortly.");
  } finally {
    try { await supabase.removeChannel(ch); } catch (_) { /* ignore */ }
  }

  if (channel === "voice") {
    return voiceReply(`Searching ${query} on the TV.`);
  }
  return smsReply();
});
