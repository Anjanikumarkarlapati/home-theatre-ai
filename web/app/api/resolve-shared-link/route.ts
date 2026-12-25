import { NextRequest, NextResponse } from "next/server";
import { extractAndValidateSharePayload } from "@/lib/shareMatcher";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import { getClientIp } from "@/lib/server/rateLimit";
import {
  checkSharedLinkRateLimit,
  isAllowedShareTargetUrl,
  resolveScreenshotServer,
  resolveSharedLinkServer,
} from "@/lib/server/sharedLinkResolver";

export const runtime = "nodejs";

export function OPTIONS(req: NextRequest) {
  return handleCorsPreflight(req);
}

export async function POST(req: NextRequest) {
  if (!isAllowedOrigin(req)) {
    return rejectDisallowedOrigin(req);
  }
  try {
    const rate = checkSharedLinkRateLimit(getClientIp(req.headers));
    if (!rate.allowed) {
      return applyCorsHeaders(
        req,
        NextResponse.json(
          {
            ok: false,
            mode: "pending",
            tier: "pending",
            source: "no_public_signals",
            reason: `Rate limit reached. Please wait ${rate.retryAfterSec}s before resolving more links.`,
          },
          {
            status: 429,
            headers: { "Retry-After": String(rate.retryAfterSec) },
          }
        )
      );
    }

    const body = (await req.json()) as {
      mode?: "link" | "screenshot";
      url?: string;
      text?: string;
      title?: string;
      note?: string;
      imageBase64?: string;
      mimeType?: string;
    };

    // Screenshot fallback mode (from Pending Share Inbox upload / paste)
    if (body?.mode === "screenshot") {
      if (typeof body.imageBase64 !== "string" || !body.imageBase64.trim()) {
        return applyCorsHeaders(
          req,
          NextResponse.json(
            {
              ok: false,
              mode: "pending",
              tier: "pending",
              source: "no_public_signals",
              reason: "Please attach or paste a screenshot image.",
            },
            { status: 400 }
          )
        );
      }

      const safeUrl =
        typeof body.url === "string" && isAllowedShareTargetUrl(body.url) ? body.url : undefined;

      const result = await resolveScreenshotServer({
        imageBase64: body.imageBase64,
        mimeType: typeof body.mimeType === "string" ? body.mimeType : "",
        url: safeUrl,
        note: typeof body.note === "string" ? body.note.slice(0, 200) : undefined,
      });

      return applyCorsHeaders(req, NextResponse.json(result, { status: result.ok ? 200 : 400 }));
    }

    // Shared social link resolution mode (OG tags + YouTube/X oEmbed + Instagram og:image Vision)
    const validated = extractAndValidateSharePayload({
      url: typeof body?.url === "string" ? body.url : "",
      text: typeof body?.text === "string" ? body.text : "",
      title: typeof body?.title === "string" ? body.title : "",
    });

    if (!validated.ok || !isAllowedShareTargetUrl(validated.url)) {
      return applyCorsHeaders(
        req,
        NextResponse.json(
          {
            ok: false,
            mode: "pending",
            tier: "pending",
            source: "no_public_signals",
            reason:
              validated.error ||
              "Only https:// links from Instagram, Threads, Facebook, X/Twitter, YouTube, and TikTok are supported.",
          },
          { status: 400 }
        )
      );
    }

    const result = await resolveSharedLinkServer({
      url: validated.url,
      note: typeof body?.note === "string" ? body.note.slice(0, 200) : undefined,
    });

    return applyCorsHeaders(req, NextResponse.json(result, { status: 200 }));
  } catch {
    return applyCorsHeaders(
      req,
      NextResponse.json(
        {
          ok: true,
          mode: "pending",
          tier: "pending",
          source: "no_public_signals",
          reason:
            "Could not resolve this link right now. Saved to Pending Share Inbox — upload a screenshot or type a movie clue.",
        },
        { status: 200 }
      )
    );
  }
}
