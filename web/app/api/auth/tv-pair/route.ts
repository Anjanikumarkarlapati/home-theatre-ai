import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import {
  distributedConsumeJson,
  distributedGetJson,
  distributedIncrementWindow,
  distributedPutJson,
} from "@/lib/server/distributedStore";
import {
  getClientIp,
  getEphemeralRateLimitBlock,
  setEphemeralRateLimitBlock,
} from "@/lib/server/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PAIR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const PAIR_TTL_MS = 5 * 60 * 1000;
const PAIR_TTL_SEC = 300;
const START_LIMIT_PER_MIN = 20;
const POLL_LIMIT_PER_MIN = 60;

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "Pragma": "no-cache",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
} as const;

interface TvPairRecord {
  pollSecretHash: string;
  status: "pending" | "approved";
  createdAt: number;
  approvedAt?: number;
  auth_provider?: "google" | "local";
  username?: string;
  profile_id?: string;
  user?: {
    id: string;
    email: string;
    name: string;
    image: string | null;
  };
  bridge_token?: string;
}

function generatePairCode(): string {
  const bytes = crypto.randomBytes(6);
  let code = "";
  for (let i = 0; i < 6; i += 1) {
    code += PAIR_ALPHABET[bytes[i]! & 31];
  }
  return code;
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function safeHashEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== 64 || b.length !== 64) return false;
  if (!/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

function rateLimitedResponse(
  request: NextRequest,
  resetAtMs: number,
  limit: number
): NextResponse {
  const retryAfterSec = Math.max(1, Math.ceil((resetAtMs - Date.now()) / 1000));
  return applyCorsHeaders(
    request,
    NextResponse.json(
      { error: "Rate limit reached. Please retry shortly." },
      {
        status: 429,
        headers: {
          ...SECURITY_HEADERS,
          "Retry-After": String(retryAfterSec),
        },
      }
    ),
    { rateLimit: { limit, remaining: 0 } }
  );
}

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

export async function POST(request: NextRequest) {
  if (!isAllowedOrigin(request, { requireOrigin: true })) {
    return rejectDisallowedOrigin(request);
  }

  const rlKey = `tvpair:start:${getClientIp(request.headers)}`;
  const blockedUntil = getEphemeralRateLimitBlock(rlKey);
  if (blockedUntil !== null) {
    return rateLimitedResponse(request, blockedUntil, START_LIMIT_PER_MIN);
  }
  const rl = await distributedIncrementWindow(rlKey, 60_000);
  if (rl.count > START_LIMIT_PER_MIN) {
    setEphemeralRateLimitBlock(rlKey, rl.resetAtMs);
    return rateLimitedResponse(request, rl.resetAtMs, START_LIMIT_PER_MIN);
  }
  const rlMeta = {
    limit: START_LIMIT_PER_MIN,
    remaining: Math.max(0, START_LIMIT_PER_MIN - rl.count),
  };

  let code = generatePairCode();
  if (await distributedGetJson<TvPairRecord>(`tvpair:${code}`)) {
    code = generatePairCode();
  }

  const pollSecret = crypto.randomBytes(32).toString("base64url");
  const record: TvPairRecord = {
    pollSecretHash: sha256Hex(pollSecret),
    status: "pending",
    createdAt: Date.now(),
  };
  await distributedPutJson(`tvpair:${code}`, record, PAIR_TTL_MS);

  return applyCorsHeaders(
    request,
    NextResponse.json(
      { code, pollSecret, expiresInSec: PAIR_TTL_SEC },
      { status: 201, headers: SECURITY_HEADERS }
    ),
    { rateLimit: rlMeta }
  );
}

export async function GET(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }

  const rlKey = `tvpair:poll:${getClientIp(request.headers)}`;
  const blockedUntil = getEphemeralRateLimitBlock(rlKey);
  if (blockedUntil !== null) {
    return rateLimitedResponse(request, blockedUntil, POLL_LIMIT_PER_MIN);
  }
  const rl = await distributedIncrementWindow(rlKey, 60_000);
  if (rl.count > POLL_LIMIT_PER_MIN) {
    setEphemeralRateLimitBlock(rlKey, rl.resetAtMs);
    return rateLimitedResponse(request, rl.resetAtMs, POLL_LIMIT_PER_MIN);
  }
  const rlOpts = {
    rateLimit: {
      limit: POLL_LIMIT_PER_MIN,
      remaining: Math.max(0, POLL_LIMIT_PER_MIN - rl.count),
    },
  };

  const url = new URL(request.url);
  const code = (url.searchParams.get("code") || "").trim().toUpperCase();
  const secret = (request.headers.get("x-tv-poll-secret") || "").trim();
  if (!CODE_RE.test(code) || secret.length < 16 || secret.length > 128) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Invalid code or poll secret." },
        { status: 400, headers: SECURITY_HEADERS }
      ),
      rlOpts
    );
  }

  const record = await distributedGetJson<TvPairRecord>(`tvpair:${code}`);
  if (!record) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Invalid code or poll secret." },
        { status: 403, headers: SECURITY_HEADERS }
      ),
      rlOpts
    );
  }

  const secretHash = sha256Hex(secret);
  if (!safeHashEqual(secretHash, record.pollSecretHash)) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Invalid code or poll secret." },
        { status: 403, headers: SECURITY_HEADERS }
      ),
      rlOpts
    );
  }

  if (record.status === "pending") {
    return applyCorsHeaders(
      request,
      NextResponse.json({ status: "pending" }, { status: 200, headers: SECURITY_HEADERS }),
      rlOpts
    );
  }

  if (record.status === "approved") {
    const consumed = await distributedConsumeJson<TvPairRecord>(`tvpair:${code}`);
    if (
      !consumed ||
      consumed.status !== "approved" ||
      !consumed.bridge_token ||
      !consumed.user ||
      !consumed.profile_id
    ) {
      return applyCorsHeaders(
        request,
        NextResponse.json({ status: "expired" }, { status: 404, headers: SECURITY_HEADERS }),
        rlOpts
      );
    }
    if (!safeHashEqual(secretHash, consumed.pollSecretHash)) {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { error: "Invalid poll secret." },
          { status: 403, headers: SECURITY_HEADERS }
        ),
        rlOpts
      );
    }
    return applyCorsHeaders(
      request,
      NextResponse.json(
        {
          status: "approved",
          profile_id: consumed.profile_id,
          user: consumed.user,
          bridge_token: consumed.bridge_token,
          ...(consumed.auth_provider === "local"
            ? {
                auth_provider: "local" as const,
                ...(consumed.username ? { username: consumed.username } : {}),
              }
            : {}),
        },
        { status: 200, headers: SECURITY_HEADERS }
      ),
      rlOpts
    );
  }

  return applyCorsHeaders(
    request,
    NextResponse.json({ status: "expired" }, { status: 404, headers: SECURITY_HEADERS }),
    rlOpts
  );
}
