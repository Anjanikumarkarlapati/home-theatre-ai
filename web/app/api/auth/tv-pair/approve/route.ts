import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import {
  distributedCasJson,
  distributedGetJson,
  distributedIncrementWindow,
} from "@/lib/server/distributedStore";
import {
  getProfileTokenVersion,
  issueGoogleBridgeToken,
  issueLocalSessionToken,
  resolveRequestGoogleIdentity,
  resolveRequestLocalIdentity,
} from "@/lib/server/googleSessionBridge";
import {
  ensureGoogleProfileRow,
  type VerifiedGoogleIdentity,
} from "@/lib/server/profileStateService";
import { publishTvPairSignal } from "@/lib/server/realtimeHub";
import {
  getClientIp,
  getEphemeralRateLimitBlock,
  setEphemeralRateLimitBlock,
} from "@/lib/server/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const APPROVE_MAX_BYTES = 4096;
const APPROVED_TTL_MS = 2 * 60 * 1000;
const TV_BRIDGE_TTL_SEC = 24 * 60 * 60;
const APPROVE_LIMIT_PER_MIN = 20;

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

function withAuthCors(
  request: NextRequest,
  res: NextResponse,
  rateLimit?: { limit: number; remaining: number }
): NextResponse {
  return applyCorsHeaders(request, res, { credentials: true, rateLimit });
}

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request, { credentials: true });
}

export async function POST(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }

  const rlKey = `tvpair:approve:${getClientIp(request.headers)}`;
  const blockedUntil = getEphemeralRateLimitBlock(rlKey);
  if (blockedUntil !== null) {
    const retryAfterSec = Math.max(1, Math.ceil((blockedUntil - Date.now()) / 1000));
    return withAuthCors(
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
      { limit: APPROVE_LIMIT_PER_MIN, remaining: 0 }
    );
  }
  const rl = await distributedIncrementWindow(rlKey, 60_000);
  if (rl.count > APPROVE_LIMIT_PER_MIN) {
    setEphemeralRateLimitBlock(rlKey, rl.resetAtMs);
    const retryAfterSec = Math.max(1, Math.ceil((rl.resetAtMs - Date.now()) / 1000));
    return withAuthCors(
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
      { limit: APPROVE_LIMIT_PER_MIN, remaining: 0 }
    );
  }
  const rlMeta = {
    limit: APPROVE_LIMIT_PER_MIN,
    remaining: Math.max(0, APPROVE_LIMIT_PER_MIN - rl.count),
  };

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLen = Number(contentLengthHeader);
    if (!Number.isInteger(declaredLen) || declaredLen < 0) {
      return withAuthCors(
        request,
        NextResponse.json(
          { error: "Invalid Content-Length header." },
          { status: 400, headers: SECURITY_HEADERS }
        ),
        rlMeta
      );
    }
    if (declaredLen > APPROVE_MAX_BYTES) {
      return withAuthCors(
        request,
        NextResponse.json(
          { error: "Request body too large." },
          { status: 413, headers: SECURITY_HEADERS }
        ),
        rlMeta
      );
    }
  }

  const rawBuf = await request.arrayBuffer();
  if (rawBuf.byteLength > APPROVE_MAX_BYTES) {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "Request body too large." },
        { status: 413, headers: SECURITY_HEADERS }
      ),
      rlMeta
    );
  }

  const resolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: true,
  });
  const localResolved = !resolved
    ? await resolveRequestLocalIdentity(request, {
        requireCsrfForCookie: true,
      })
    : null;
  if (!resolved && !localResolved) {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "Valid Google sign-in required to approve TV." },
        { status: 401, headers: SECURITY_HEADERS }
      ),
      rlMeta
    );
  }

  let body: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(rawBuf));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = null;
  }
  if (!body) {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "Invalid JSON body." },
        { status: 400, headers: SECURITY_HEADERS }
      ),
      rlMeta
    );
  }

  const code = String(body.code ?? "").trim().toUpperCase();
  if (!CODE_RE.test(code)) {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "Invalid TV pairing code." },
        { status: 400, headers: SECURITY_HEADERS }
      ),
      rlMeta
    );
  }

  const record = await distributedGetJson<TvPairRecord>(`tvpair:${code}`);
  if (!record) {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "TV pairing code expired or not found." },
        { status: 404, headers: SECURITY_HEADERS }
      ),
      rlMeta
    );
  }

  if (record.status !== "pending") {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "TV pairing code already approved." },
        { status: 409, headers: SECURITY_HEADERS }
      ),
      rlMeta
    );
  }

  if (localResolved && !resolved) {
    const tokenVersion =
      (await getProfileTokenVersion(localResolved.identity.profileId)) ??
      localResolved.tokenVersion ??
      1;
    const localToken = await issueLocalSessionToken(
      localResolved.identity.username,
      localResolved.identity.displayName,
      TV_BRIDGE_TTL_SEC,
      tokenVersion
    );
    if (!localToken) {
      return withAuthCors(
        request,
        NextResponse.json(
          { error: "Session bridge secret not configured." },
          { status: 500, headers: SECURITY_HEADERS }
        ),
        rlMeta
      );
    }

    const updatedLocal: TvPairRecord = {
      pollSecretHash: record.pollSecretHash,
      status: "approved",
      createdAt: record.createdAt,
      approvedAt: Date.now(),
      auth_provider: "local",
      username: localResolved.identity.username,
      profile_id: localResolved.identity.profileId,
      user: {
        id: localResolved.identity.profileId,
        email: localResolved.identity.profileId,
        name: localResolved.identity.displayName,
        image: null,
      },
      bridge_token: localToken,
    };
    const casResult = await distributedCasJson(
      `tvpair:${code}`,
      "pending",
      updatedLocal,
      APPROVED_TTL_MS
    );
    if (casResult === "missing") {
      return withAuthCors(
        request,
        NextResponse.json(
          { error: "TV pairing code expired or not found." },
          { status: 404, headers: SECURITY_HEADERS }
        ),
        rlMeta
      );
    }
    if (casResult === "conflict") {
      return withAuthCors(
        request,
        NextResponse.json(
          { error: "TV pairing code already approved." },
          { status: 409, headers: SECURITY_HEADERS }
        ),
        rlMeta
      );
    }

    publishTvPairSignal(code, "approved");

    return withAuthCors(
      request,
      NextResponse.json(
        {
          ok: true,
          code,
          auth_provider: "local",
          user: {
            name: localResolved.identity.displayName,
            email: localResolved.identity.profileId,
          },
        },
        { status: 200, headers: SECURITY_HEADERS }
      ),
      rlMeta
    );
  }

  let profileId: string;
  try {
    profileId = await ensureGoogleProfileRow(resolved!.identity);
  } catch (err) {
    const rawStatus =
      typeof err === "object" &&
      err !== null &&
      "status" in err &&
      typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    const status = rawStatus >= 400 && rawStatus <= 599 ? Math.floor(rawStatus) : 500;
    return withAuthCors(
      request,
      NextResponse.json(
        { error: status === 403 ? "Forbidden." : "Could not verify profile." },
        { status, headers: SECURITY_HEADERS }
      ),
      rlMeta
    );
  }

  const enrichedIdentity: VerifiedGoogleIdentity = {
    ...resolved!.identity,
    email: profileId.includes("@") ? profileId : resolved!.identity.email,
  };
  const tokenVersion = (await getProfileTokenVersion(profileId)) ?? 1;
  const bridgeToken = await issueGoogleBridgeToken(
    enrichedIdentity,
    TV_BRIDGE_TTL_SEC,
    tokenVersion
  );
  if (!bridgeToken) {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "Session bridge secret not configured." },
        { status: 500, headers: SECURITY_HEADERS }
      ),
      rlMeta
    );
  }

  const updated: TvPairRecord = {
    pollSecretHash: record.pollSecretHash,
    status: "approved",
    createdAt: record.createdAt,
    approvedAt: Date.now(),
    profile_id: profileId,
    user: {
      id: enrichedIdentity.googleUserId,
      email: enrichedIdentity.email,
      name: enrichedIdentity.displayName,
      image: enrichedIdentity.avatarUrl,
    },
    bridge_token: bridgeToken,
  };
  const casResult = await distributedCasJson(
    `tvpair:${code}`,
    "pending",
    updated,
    APPROVED_TTL_MS
  );
  if (casResult === "missing") {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "TV pairing code expired or not found." },
        { status: 404, headers: SECURITY_HEADERS }
      ),
      rlMeta
    );
  }
  if (casResult === "conflict") {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "TV pairing code already approved." },
        { status: 409, headers: SECURITY_HEADERS }
      ),
      rlMeta
    );
  }

  publishTvPairSignal(code, "approved");

  return withAuthCors(
    request,
    NextResponse.json(
      {
        ok: true,
        code,
        user: {
          name: enrichedIdentity.displayName,
          email: enrichedIdentity.email,
        },
      },
      { status: 200, headers: SECURITY_HEADERS }
    ),
    rlMeta
  );
}
