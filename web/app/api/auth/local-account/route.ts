import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import { enforceDistributedRateLimit } from "@/lib/server/distributedStore";
import {
  attachLocalSessionCookie,
  BRIDGE_TTL_SEC,
  bumpProfileTokenVersion,
  clearLocalSessionCookie,
  CROSS_ORIGIN_BEARER_TTL_SEC,
  issueLocalSessionToken,
  normalizeLocalUsername,
  readBoundedJsonBody,
  resolveRequestLocalIdentity,
} from "@/lib/server/googleSessionBridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  Vary: "Origin",
} as const;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const DUMMY_HASH = hashPasswordScrypt(randomBytes(32).toString("base64url"));

function hashPasswordScrypt(password: string): string {
  const salt = randomBytes(16).toString("base64url");
  const key = scryptSync(password, salt, 32, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }).toString("base64url");
  return `$scrypt$n=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${salt}$${key}`;
}

function verifyPasswordScrypt(password: string, stored: string): boolean {
  if (!stored.startsWith("$scrypt$")) return false;
  const parts = stored.split("$");
  if (parts.length !== 5) return false;
  const paramsPart = parts[2];
  const salt = parts[3];
  const expectedB64 = parts[4];
  const match = /^n=(\d+),r=(\d+),p=(\d+)$/.exec(paramsPart);
  if (!match) return false;
  const N = Number(match[1]);
  const r = Number(match[2]);
  const p = Number(match[3]);
  if (!Number.isInteger(N) || N < 1024 || N > 65536 || r < 1 || r > 16 || p < 1 || p > 4) {
    return false;
  }
  try {
    const expected = Buffer.from(expectedB64, "base64url");
    const derived = scryptSync(password, salt, expected.length, { N, r, p });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function getSql() {
  const url = (process.env.DATABASE_URL || "").trim();
  if (!url) throw Object.assign(new Error("DATABASE_URL is not configured."), { status: 503 });
  return neon(url);
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (parts[0]?.slice(0, 2) || "LQ").toUpperCase();
}

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request, { credentials: true });
}

export async function GET(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const resolved = await resolveRequestLocalIdentity(request, {
    requireCsrfForCookie: false,
  });
  if (!resolved) {
    return applyCorsHeaders(
      request,
      NextResponse.json({ authenticated: false }, { status: 200, headers: SECURITY_HEADERS }),
      { credentials: true }
    );
  }
  return applyCorsHeaders(
    request,
    NextResponse.json(
      {
        authenticated: true,
        profile_id: resolved.identity.profileId,
        username: resolved.identity.username,
        display_name: resolved.identity.displayName,
      },
      { status: 200, headers: SECURITY_HEADERS }
    ),
    { credentials: true }
  );
}

export async function POST(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = await enforceDistributedRateLimit(request.headers, "local_account", 15, 60_000);
  const rlOpts = { credentials: true, rateLimit: { limit: rate.limit, remaining: rate.remaining } };
  if (!rate.allowed) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Too many local account attempts. Please retry shortly." },
        { status: 429, headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) } }
      ),
      rlOpts
    );
  }

  if (request.headers.get("x-requested-with") !== "HomeTheatreAI") {
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: "Missing CSRF header." }, { status: 403, headers: SECURITY_HEADERS }),
      rlOpts
    );
  }

  const bounded = await readBoundedJsonBody(request, 8192);
  if (!bounded.ok) {
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: bounded.error }, { status: bounded.status, headers: SECURITY_HEADERS }),
      rlOpts
    );
  }
  if (!bounded.data || typeof bounded.data !== "object" || Array.isArray(bounded.data)) {
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: "Invalid JSON payload." }, { status: 400, headers: SECURITY_HEADERS }),
      rlOpts
    );
  }
  const body = bounded.data as Record<string, unknown>;

  const action = String(body.action || "").trim().toLowerCase();
  if (action === "logout") {
    const resolved = await resolveRequestLocalIdentity(request, { requireCsrfForCookie: true });
    if (resolved) {
      await bumpProfileTokenVersion(resolved.identity.profileId);
    }
    const res = NextResponse.json({ ok: true }, { status: 200, headers: SECURITY_HEADERS });
    clearLocalSessionCookie(res);
    return applyCorsHeaders(request, res, rlOpts);
  }

  if (action !== "register" && action !== "login") {
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: "Action must be register, login, or logout." }, { status: 400, headers: SECURITY_HEADERS }),
      rlOpts
    );
  }

  const username = normalizeLocalUsername(typeof body.username === "string" ? body.username : "");
  if (!username) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Username must be 3–32 characters (letters, numbers, _, ., -) and cannot start with guest." },
        { status: 400, headers: SECURITY_HEADERS }
      ),
      rlOpts
    );
  }

  const password = typeof body.password === "string" ? body.password : "";
  if (password.length < 8 || password.length > 128) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Password must be between 8 and 128 characters." },
        { status: 400, headers: SECURITY_HEADERS }
      ),
      rlOpts
    );
  }

  const profileId = `local_${username}`;
  // Fail fast before mutating Postgres so register never leaves an orphan row without a session secret.
  if ((process.env.HT_JWT_SECRET || "").trim().length < 32) {
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: "Session secret is not configured." }, { status: 500, headers: SECURITY_HEADERS }),
      rlOpts
    );
  }
  const isCrossOriginReq = (() => {
    const origin = request.headers.get("origin");
    if (!origin) return false;
    try {
      return new URL(origin).origin !== new URL(request.url).origin;
    } catch {
      return false;
    }
  })();
  try {
    const sql = getSql();
    if (action === "register") {
      const displayName =
        (typeof body.displayName === "string" ? body.displayName : username)
          .replace(/[\u0000-\u001F\u007F]/g, " ")
          .trim()
          .slice(0, 40) || username;
      const passwordHash = hashPasswordScrypt(password);
      const existing = (await sql`
        SELECT id FROM public.profiles WHERE id = ${profileId} OR local_username = ${username} LIMIT 1
      `) as Array<{ id: string }>;
      if (existing.length > 0) {
        return applyCorsHeaders(
          request,
          NextResponse.json({ error: "Username is already taken." }, { status: 409, headers: SECURITY_HEADERS }),
          rlOpts
        );
      }
      try {
        await sql`
          INSERT INTO public.profiles (
            id, local_username, display_name, avatar_initials,
            account_type, auth_provider, password_hash, password_updated_at, last_synced_at
          )
          VALUES (
            ${profileId}, ${username}, ${displayName}, ${initialsOf(displayName)},
            'household', 'local', ${passwordHash}, now(), now()
          )
        `;
      } catch (insertErr) {
        const pgCode = (insertErr as { code?: string })?.code;
        if (pgCode === "23505") {
          return applyCorsHeaders(
            request,
            NextResponse.json({ error: "Username is already taken." }, { status: 409, headers: SECURITY_HEADERS }),
            rlOpts
          );
        }
        throw insertErr;
      }
      const token = await issueLocalSessionToken(username, displayName, BRIDGE_TTL_SEC, 1);
      if (!token) {
        return applyCorsHeaders(
          request,
          NextResponse.json({ error: "Session secret is not configured." }, { status: 500, headers: SECURITY_HEADERS }),
          rlOpts
        );
      }
      const shortToken = isCrossOriginReq
        ? await issueLocalSessionToken(username, displayName, CROSS_ORIGIN_BEARER_TTL_SEC, 1)
        : null;
      const res = NextResponse.json(
        {
          ok: true,
          profile_id: profileId,
          username,
          display_name: displayName,
          ...(shortToken ? { local_token: shortToken } : {}),
        },
        { status: 201, headers: SECURITY_HEADERS }
      );
      attachLocalSessionCookie(res, token);
      return applyCorsHeaders(request, res, rlOpts);
    }

    const rows = (await sql`
      SELECT id, display_name, password_hash, COALESCE(token_version, 1)::int AS token_version
      FROM public.profiles
      WHERE id = ${profileId}
        AND account_type = 'household'
        AND auth_provider = 'local'
      LIMIT 1
    `) as Array<{ id: string; display_name: string; password_hash: string | null; token_version?: number }>;
    const row = rows[0];
    const ok = row?.password_hash
      ? verifyPasswordScrypt(password, row.password_hash)
      : verifyPasswordScrypt(password, DUMMY_HASH) && false;
    if (!row || !ok) {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "Invalid username or password." }, { status: 401, headers: SECURITY_HEADERS }),
        rlOpts
      );
    }
    const tokenVersion = Math.max(1, Number(row.token_version) || 1);
    const token = await issueLocalSessionToken(
      username,
      row.display_name || username,
      BRIDGE_TTL_SEC,
      tokenVersion
    );
    if (!token) {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "Session secret is not configured." }, { status: 500, headers: SECURITY_HEADERS }),
        rlOpts
      );
    }
    const shortToken = isCrossOriginReq
      ? await issueLocalSessionToken(
          username,
          row.display_name || username,
          CROSS_ORIGIN_BEARER_TTL_SEC,
          tokenVersion
        )
      : null;
    const res = NextResponse.json(
      {
        ok: true,
        profile_id: row.id,
        username,
        display_name: row.display_name,
        ...(shortToken ? { local_token: shortToken } : {}),
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
    attachLocalSessionCookie(res, token);
    return applyCorsHeaders(request, res, rlOpts);
  } catch (err) {
    const status =
      typeof err === "object" && err !== null && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: status === 503 ? "Database unavailable." : "Local account request failed." },
        { status, headers: SECURITY_HEADERS }
      ),
      rlOpts
    );
  }
}
