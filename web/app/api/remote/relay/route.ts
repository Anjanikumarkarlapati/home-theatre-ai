/**
 * Cross-Device Phone-to-TV Remote Command Relay Endpoint.
 *
 * Allows a paired phone on `/remote/?code=XXXXXX` to send voice search queries
 * or verified HTTPS social links to a TV browser across different devices/networks
 * without requiring Supabase realtime credentials.
 */

import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import { enforceDistributedRateLimit } from "@/lib/server/distributedStore";
import { readBoundedJsonBody } from "@/lib/server/googleSessionBridge";
import {
  drainRemoteRelayCommands,
  enqueueRemoteRelayCommand,
  type RemoteRelayCommand,
} from "@/lib/server/realtimeHub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CODE_RE = /^[A-Z0-9]{4,6}$/;
const ALLOWED_SHARE_HOST_RE =
  /^(www\.|m\.|mobile\.|old\.|music\.|vm\.|vt\.)?(instagram\.com|instagr\.am|threads\.net|threads\.com|facebook\.com|fb\.watch|fb\.com|x\.com|twitter\.com|youtube\.com|youtube-nocookie\.com|youtu\.be|tiktok\.com|reddit\.com|redd\.it)$/i;

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  Vary: "Origin",
} as const;

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

export async function POST(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = await enforceDistributedRateLimit(request.headers, "remote_relay_post", 40, 60_000);
  const rlOpts = { rateLimit: { limit: rate.limit, remaining: rate.remaining } };
  if (!rate.allowed) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Rate limit reached. Please retry shortly." },
        { status: 429, headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) } }
      ),
      rlOpts
    );
  }

  const bounded = await readBoundedJsonBody(request, 4096);
  if (!bounded.ok || !bounded.data || typeof bounded.data !== "object" || Array.isArray(bounded.data)) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: bounded.ok ? "Invalid JSON body." : bounded.error },
        { status: bounded.ok ? 400 : bounded.status, headers: SECURITY_HEADERS }
      ),
      rlOpts
    );
  }

  const body = bounded.data as Record<string, unknown>;
  const code = String(body.code ?? "").trim().toUpperCase();
  if (!CODE_RE.test(code)) {
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: "Invalid pairing code." }, { status: 400, headers: SECURITY_HEADERS }),
      rlOpts
    );
  }

  const type = body.type === "share_link" ? "share_link" : "voice_query";
  const query = String(body.query ?? "").trim().slice(0, 600);
  if (!query) {
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: "Command query is required." }, { status: 400, headers: SECURITY_HEADERS }),
      rlOpts
    );
  }

  let shareUrl: string | undefined;
  if (type === "share_link") {
    const rawUrl = String(body.share_url ?? query).trim().slice(0, 500);
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "https:" || !ALLOWED_SHARE_HOST_RE.test(parsed.hostname)) {
        return applyCorsHeaders(
          request,
          NextResponse.json(
            { error: "Only HTTPS supported social links can be relayed." },
            { status: 400, headers: SECURITY_HEADERS }
          ),
          rlOpts
        );
      }
      shareUrl = rawUrl;
    } catch {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "Invalid share_url." }, { status: 400, headers: SECURITY_HEADERS }),
        rlOpts
      );
    }
  }

  const commandId =
    String(body.command_id ?? "").trim().slice(0, 64) ||
    `cmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const cmd: RemoteRelayCommand = {
    command_id: commandId,
    code,
    type,
    query,
    ...(shareUrl ? { share_url: shareUrl } : {}),
    ts: Date.now(),
    source: body.source === "agentphone" ? "agentphone" : "remote",
  };

  await enqueueRemoteRelayCommand(cmd);

  return applyCorsHeaders(
    request,
    NextResponse.json({ ok: true, command_id: cmd.command_id, ts: cmd.ts }, { status: 200, headers: SECURITY_HEADERS }),
    rlOpts
  );
}

export async function GET(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = await enforceDistributedRateLimit(request.headers, "remote_relay_get", 120, 60_000);
  const rlOpts = { rateLimit: { limit: rate.limit, remaining: rate.remaining } };
  if (!rate.allowed) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Rate limit reached. Please retry shortly." },
        { status: 429, headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) } }
      ),
      rlOpts
    );
  }

  const url = new URL(request.url);
  const code = (url.searchParams.get("code") || "").trim().toUpperCase();
  if (!CODE_RE.test(code)) {
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: "Invalid pairing code." }, { status: 400, headers: SECURITY_HEADERS }),
      rlOpts
    );
  }
  const sinceRaw = Number(url.searchParams.get("since") || 0);
  const sinceTs = Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : 0;

  const commands = await drainRemoteRelayCommands(code, sinceTs);
  return applyCorsHeaders(
    request,
    NextResponse.json({ code, commands, server_ts: Date.now() }, { status: 200, headers: SECURITY_HEADERS }),
    rlOpts
  );
}
