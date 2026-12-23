import { NextRequest, NextResponse } from "next/server";
import { extractAndValidateSharePayload } from "@/lib/shareMatcher";
import {
  checkSharedLinkRateLimit,
  isAllowedShareTargetUrl,
  resolveScreenshotServer,
  resolveSharedLinkServer,
} from "@/lib/server/sharedLinkResolver";

export const runtime = "nodejs";

function getClientKey(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  return realIp || "local";
}

export async function POST(req: NextRequest) {
  try {
    const rate = checkSharedLinkRateLimit(getClientKey(req));
    if (!rate.allowed) {
      return NextResponse.json(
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
        return NextResponse.json(
          {
            ok: false,
            mode: "pending",
            tier: "pending",
            source: "no_public_signals",
            reason: "Please attach or paste a screenshot image.",
          },
          { status: 400 }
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

      return NextResponse.json(result, { status: result.ok ? 200 : 400 });
    }

    // Shared social link resolution mode (OG tags + YouTube/X oEmbed + Instagram og:image Vision)
    const validated = extractAndValidateSharePayload({
      url: typeof body?.url === "string" ? body.url : "",
      text: typeof body?.text === "string" ? body.text : "",
      title: typeof body?.title === "string" ? body.title : "",
    });

    if (!validated.ok || !isAllowedShareTargetUrl(validated.url)) {
      return NextResponse.json(
        {
          ok: false,
          mode: "pending",
          tier: "pending",
          source: "no_public_signals",
          reason:
            validated.error ||
            "Only https:// links from Instagram, X/Twitter, and YouTube are supported.",
        },
        { status: 400 }
      );
    }

    const result = await resolveSharedLinkServer({
      url: validated.url,
      note: typeof body?.note === "string" ? body.note.slice(0, 200) : undefined,
    });

    return NextResponse.json(result, { status: 200 });
  } catch {
    return NextResponse.json(
      {
        ok: true,
        mode: "pending",
        tier: "pending",
        source: "no_public_signals",
        reason:
          "Could not resolve this link right now. Saved to Pending Share Inbox — upload a screenshot or type a movie clue.",
      },
      { status: 200 }
    );
  }
}
