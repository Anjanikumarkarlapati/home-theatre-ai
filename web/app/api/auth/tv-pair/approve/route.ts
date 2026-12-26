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
  issueGoogleBridgeToken,
  resolveRequestGoogleIdentity,
} from "@/lib/server/googleSessionBridge";
import {
  ensureGoogleProfileRow,
  type VerifiedGoogleIdentity,
} from "@/lib/server/profileStateService";
import { getClientIp } from "@/lib/server/rateLimit";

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
  profile_id?: string;
  user?: {
    id: string;
    email: string;
    name: string;
    image: string | null;
  };
  bridge_token?: string;
}

function withAuthCors(request: NextRequest, res: NextResponse): NextResponse {
  return applyCorsHeaders(request, res, { credentials: true });
}

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request, { credentials: true });
}

export async function POST(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }

  const rl = await distributedIncrementWindow(
    `tvpair:approve:${getClientIp(request.headers)}`,
    60_000
  );
  if (rl.count > APPROVE_LIMIT_PER_MIN) {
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
      )
    );
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLen = Number(contentLengthHeader);
    if (!Number.isInteger(declaredLen) || declaredLen < 0) {
      return withAuthCors(
        request,
        NextResponse.json(
          { error: "Invalid Content-Length header." },
          { status: 400, headers: SECURITY_HEADERS }
        )
      );
    }
    if (declaredLen > APPROVE_MAX_BYTES) {
      return withAuthCors(
        request,
        NextResponse.json(
          { error: "Request body too large." },
          { status: 413, headers: SECURITY_HEADERS }
        )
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
      )
    );
  }

  const resolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: true,
  });
  if (!resolved) {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "Valid Google sign-in required to approve TV." },
        { status: 401, headers: SECURITY_HEADERS }
      )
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
      )
    );
  }

  const code = String(body.code ?? "").trim().toUpperCase();
  if (!CODE_RE.test(code)) {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "Invalid TV pairing code." },
        { status: 400, headers: SECURITY_HEADERS }
      )
    );
  }

  const record = await distributedGetJson<TvPairRecord>(`tvpair:${code}`);
  if (!record) {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "TV pairing code expired or not found." },
        { status: 404, headers: SECURITY_HEADERS }
      )
    );
  }

  if (record.status !== "pending") {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "TV pairing code already approved." },
        { status: 409, headers: SECURITY_HEADERS }
      )
    );
  }

  let profileId: string;
  try {
    profileId = await ensureGoogleProfileRow(resolved.identity);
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
      )
    );
  }

  const enrichedIdentity: VerifiedGoogleIdentity = {
    ...resolved.identity,
    email: profileId.includes("@") ? profileId : resolved.identity.email,
  };
  const bridgeToken = await issueGoogleBridgeToken(enrichedIdentity, TV_BRIDGE_TTL_SEC);
  if (!bridgeToken) {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "Session bridge secret not configured." },
        { status: 500, headers: SECURITY_HEADERS }
      )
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
      )
    );
  }
  if (casResult === "conflict") {
    return withAuthCors(
      request,
      NextResponse.json(
        { error: "TV pairing code already approved." },
        { status: 409, headers: SECURITY_HEADERS }
      )
    );
  }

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
    )
  );
}
