/* HomeTheatreAI · Phone-as-mic voice relay configuration (v3.3.2)
 *
 * The TV's microphone hardware can be dead (broken remote mic, no far-field
 * array). This config powers the phone companion: the phone's working mic
 * sends speech transcripts to the TV over a Supabase Realtime *broadcast*
 * channel — ephemeral, push-to-talk only, nothing is ever stored.
 *
 * SETUP (one-time, ~2 minutes):
 *   1. Create a free project at https://supabase.com
 *   2. Project Settings → API → copy the "Project URL" and the "anon public"
 *      key (the anon key is safe to embed client-side; we use no tables and
 *      no RLS — broadcast only, gated by a 4-digit pairing code. Never paste
 *      the server-side secret key here).
 *   3. Paste both values below and redeploy. The TV's "Phone" button and the
 *      phone companion page both read this file.
 *
 * If this file keeps its placeholders, the hub simply hides the Phone button
 * (zero regression for TVs whose mic works).
 */
window.HT_VOICE_CONFIG = {
  // e.g. "https://abcdefghij.supabase.co"   (no trailing slash)
  supabaseUrl: "",
  // e.g. "eyJhbGciOi..." (anon public key only — never the server-side secret)
  supabaseKey: "",
  // Optional: full URL of the companion page if you host it elsewhere.
  // Defaults to remote.html next to index.html.
  remoteUrl: "",
  // Optional "call the TV" hotline (AgentPhone). Set the phone number and a
  // FIXED 4-digit pairing code; the Supabase edge function
  // (supabase/functions/agentphone-webhook) relays spoken queries onto the
  // same channel. With fixedCode set, the TV subscribes at page load and the
  // hotline works even when the pairing overlay was never opened. The code
  // must match HT_PAIRING_CODE in the edge function's secrets.
  hotlineNumber: "",
  fixedCode: ""
};

// Optional multi-profile Neon API sync (leave blank for 100% offline/local mode).
// NEVER put DATABASE_URL or Postgres credentials in browser JavaScript.
// Route requests through a server/Neon Function endpoint that connects to Lakebase Postgres.
window.HT_NEON_CONFIG = {
  projectId: "winter-scene-97280118",
  apiBaseUrl: "",
  apiToken: ""
};
