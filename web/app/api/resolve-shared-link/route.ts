import { NextRequest, NextResponse } from "next/server";
import { extractAndValidateSharePayload } from "@/lib/shareMatcher";
import {
  applyCorsHeaders,
  handleCorsPreflight,
} from "@/lib/server/cors";
import { parseJsonBytes, withLlmAuthAndLimits } from "@/lib/server/llmRouteGuard";
import {
  isAllowedShareTargetUrl,
  resolveScreenshotServer,
  resolveSharedLinkServer,
} from "@/lib/server/sharedLinkResolver";

export const runtime = "nodejs";
export const maxDuration = 60;

export function OPTIONS(req: NextRequest) {
  return handleCorsPreflight(req);
}

export async function POST(req: NextRequest) {
  const guard = await withLlmAuthAndLimits(req, {
    routeKey: "resolve_shared_link",
    maxBodyBytes: 4 * 1024 * 1024, // caps base64 screenshot payloads pre-parse
    rpmLimit: 20,
  });
  if (!guard.ok) return guard.response;
  try {
    const parsedBody = parseJsonBytes(guard.rawBytes);
    if (!parsedBody) {
      return applyCorsHeaders(
        req,
        NextResponse.json(
          {
            ok: false,
            mode: "pending",
            tier: "pending",
            source: "no_public_signals",
            reason: "Invalid JSON payload.",
          },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        )
      );
    }
    const body = parsedBody as {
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
      userText: validated.clueText,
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
