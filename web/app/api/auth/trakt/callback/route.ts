import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TRAKT_STATE_COOKIE = "ht_trakt_oauth_state";

function resolveAppOrigin(request: NextRequest): string {
  const configured = (process.env.APP_URL || process.env.NEXT_PUBLIC_VERCEL_API_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured;
  }
  return new URL(request.url).origin;
}

function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function safeInlineJson(val: unknown): string {
  return JSON.stringify(val)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function renderPopupHtml(payload: Record<string, unknown>, targetOrigin: string): NextResponse {
  const safeJson = safeInlineJson(payload);
  const safeOrigin = safeInlineJson(targetOrigin);
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>CineQ Trakt Sync</title></head>
<body style="background:#141414;color:#fff;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">
<p>Completing Trakt sync…</p>
<script>
(function(){
  try {
    if (window.opener) {
      window.opener.postMessage(${safeJson}, ${safeOrigin});
    }
  } catch (e) {}
  window.close();
})();
</script>
</body>
</html>`;
  const res = new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
  res.cookies.set(TRAKT_STATE_COOKIE, "", {
    httpOnly: true,
    secure: targetOrigin.startsWith("https://") || process.env.NODE_ENV === "production",
    sameSite: targetOrigin.startsWith("https://") || process.env.NODE_ENV === "production" ? "none" : "lax",
    path: "/api/auth/trakt",
    maxAge: 0,
  });
  return res;
}

export async function GET(request: NextRequest) {
  const appOrigin = resolveAppOrigin(request);
  const url = new URL(request.url);
  const code = (url.searchParams.get("code") || "").trim();
  const state = (url.searchParams.get("state") || "").trim();
  const expectedState = (request.cookies.get(TRAKT_STATE_COOKIE)?.value || "").trim();

  if (!code || !state || !expectedState || !safeEqual(state, expectedState)) {
    return renderPopupHtml(
      { type: "TRAKT_SYNC_ERROR", error: "Invalid or expired Trakt OAuth state." },
      appOrigin
    );
  }

  const clientId = (process.env.TRAKT_CLIENT_ID || "").trim();
  const clientSecret = (process.env.TRAKT_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) {
    return renderPopupHtml(
      { type: "TRAKT_SYNC_ERROR", error: "Trakt OAuth is not configured on this server." },
      appOrigin
    );
  }

  try {
    const redirectUri = `${appOrigin}/api/auth/trakt/callback`;
    const tokenRes = await fetch("https://api.trakt.tv/oauth/token", {
      method: "POST",
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });

    if (!tokenRes.ok) {
      return renderPopupHtml(
        { type: "TRAKT_SYNC_ERROR", error: "Trakt token exchange failed." },
        appOrigin
      );
    }

    const tokenData = (await tokenRes.json()) as { access_token?: string };
    const accessToken = (tokenData.access_token || "").trim();
    if (!accessToken) {
      return renderPopupHtml(
        { type: "TRAKT_SYNC_ERROR", error: "No access token returned by Trakt." },
        appOrigin
      );
    }

    const traktHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
      "trakt-api-version": "2",
      "trakt-api-key": clientId,
    };

    const traktFetchInit = (): RequestInit => ({
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(8000),
      headers: traktHeaders,
    });

    const [historyRes, ratingsRes, watchlistRes] = await Promise.all([
      fetch("https://api.trakt.tv/sync/history/movies?limit=300", traktFetchInit()),
      fetch("https://api.trakt.tv/sync/ratings/movies", traktFetchInit()),
      fetch("https://api.trakt.tv/sync/watchlist/movies", traktFetchInit()),
    ]);

    const history = historyRes.ok ? await historyRes.json() : [];
    const ratings = ratingsRes.ok ? await ratingsRes.json() : [];
    const watchlist = watchlistRes.ok ? await watchlistRes.json() : [];

    return renderPopupHtml(
      {
        type: "TRAKT_SYNC_SUCCESS",
        payload: {
          history: Array.isArray(history) ? history.slice(0, 300) : [],
          ratings: Array.isArray(ratings) ? ratings.slice(0, 300) : [],
          watchlist: Array.isArray(watchlist) ? watchlist.slice(0, 300) : [],
        },
      },
      appOrigin
    );
  } catch {
    return renderPopupHtml(
      { type: "TRAKT_SYNC_ERROR", error: "Could not sync Trakt history right now." },
      appOrigin
    );
  }
}
