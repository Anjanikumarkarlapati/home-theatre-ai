import { NextRequest, NextResponse } from "next/server";
import { INDIAN_OTT_UNAVAILABLE_MSG } from "@/lib/outlierDetector";
import type { NlgMovieContext, NluConstraints } from "@/lib/nlpTypes";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import {
  formatGeminiError,
  GEMINI_TEXT_MODEL,
  MAX_QUERY_CHARS,
  withGeminiKeyFailover,
} from "@/lib/server/geminiServer";
import { createRateLimiter, getClientIp } from "@/lib/server/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const nlgRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
});

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

const NLG_SYSTEM_INSTRUCTION =
  "You are Home Theatre AI's editorial movie concierge. Answer the user's movie search in 2 concise, natural sentences (maximum 60 words).\n" +
  "Rules:\n" +
  "1. Ground EVERY movie title, runtime, cast/director mention, and Indian OTT platform strictly in the provided catalog matches. Never invent or hallucinate any movie not in the list.\n" +
  "2. Briefly explain why the top 1 to 2 picks fit the user's requested plot trope, mood, or plot exceptions (for example, skipping dark trauma/tragedy in comedies or keeping twist-driven thrillers free of mindless gore) and name their exact Indian OTT platform.\n" +
  `3. CRITICAL: If any highlighted match has availableInIndia=false, include the exact sentence verbatim: "${INDIAN_OTT_UNAVAILABLE_MSG}"\n` +
  "4. If no catalog matches exist, say so warmly and suggest relaxing one constraint (like OTT platform, runtime, or exclusion).\n" +
  "5. Write clean plain prose only — no markdown headings, no bullet lists, no bold asterisks, and no emojis.";

function sanitizeMovieContextList(raw: unknown, maxItems: number): NlgMovieContext[] {
  if (!Array.isArray(raw)) return [];
  const out: NlgMovieContext[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const title = typeof m.title === "string" ? m.title.trim().slice(0, 120) : "";
    if (!title) continue;
    out.push({
      id: typeof m.id === "number" ? m.id : 0,
      title,
      year: typeof m.year === "number" ? m.year : 0,
      lang: typeof m.lang === "string" ? m.lang.slice(0, 16) : "",
      runtime: typeof m.runtime === "number" ? m.runtime : 0,
      genres: Array.isArray(m.genres) ? m.genres.filter((g): g is string => typeof g === "string").slice(0, 3) : [],
      moods: Array.isArray(m.moods) ? m.moods.filter((g): g is string => typeof g === "string").slice(0, 3) : [],
      director: typeof m.director === "string" ? m.director.slice(0, 80) : "",
      cast: Array.isArray(m.cast) ? m.cast.filter((c): c is string => typeof c === "string").slice(0, 3) : [],
      availableInIndia: Boolean(m.availableInIndia),
      primaryOtt: typeof m.primaryOtt === "string" ? m.primaryOtt.slice(0, 40) : null,
      indianOtts: Array.isArray(m.indianOtts)
        ? m.indianOtts.filter((o): o is string => typeof o === "string").slice(0, 4)
        : [],
      availabilityMessage:
        typeof m.availabilityMessage === "string"
          ? m.availabilityMessage.slice(0, 120)
          : INDIAN_OTT_UNAVAILABLE_MSG,
      matchReason: typeof m.matchReason === "string" ? m.matchReason.slice(0, 120) : "",
      matchSource: m.matchSource === "nearby" ? "nearby" : "direct",
    });
    if (out.length >= maxItems) break;
  }
  return out;
}

export async function POST(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = nlgRateLimiter.check(getClientIp(request.headers));
  if (!rate.allowed) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: `Rate limit reached. Please wait ${rate.retryAfterSec}s before retrying.` },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
      )
    );
  }
  const startedAt = Date.now();
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body.query !== "string") {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "Missing search query." }, { status: 400 })
      );
    }
    const query = body.query.trim();
    if (!query || query.length > MAX_QUERY_CHARS) {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { error: `Query must be between 1 and ${MAX_QUERY_CHARS} characters.` },
          { status: 400 }
        )
      );
    }

    const matches = sanitizeMovieContextList(body.matches, 6);
    const nearbyMatches = sanitizeMovieContextList(body.nearbyMatches, 4);
    const nlu = (body.nlu && typeof body.nlu === "object" ? body.nlu : null) as NluConstraints | null;
    const wantStream = body.stream !== false;

    const prompt =
      `User query: "${query}"\n` +
      `Understood filters: ${JSON.stringify(
        nlu
          ? {
              intent: nlu.intent,
              languages: nlu.languages,
              ottPlatforms: nlu.ottPlatforms,
              genres: nlu.genres,
              moods: nlu.moods,
              plotTropes: nlu.plotTropes || [],
              plotExceptions: nlu.plotExceptions || [],
              maxRuntimeMin: nlu.maxRuntimeMin,
              minYear: nlu.minYear,
              referenceTitles: nlu.referenceTitles,
              people: nlu.people,
              exclusions: nlu.exclusions,
            }
          : {}
      )}\n` +
      `Top direct catalog matches: ${JSON.stringify(matches)}\n` +
      `Nearby catalog matches: ${JSON.stringify(nearbyMatches)}`;

    if (!wantStream) {
      const interaction = await withGeminiKeyFailover("interactive", (ai) =>
        ai.interactions.create({
          model: GEMINI_TEXT_MODEL,
          system_instruction: NLG_SYSTEM_INSTRUCTION,
          input: prompt,
          generation_config: {
            thinking_level: "minimal",
          },
          store: false,
        })
      );
      return applyCorsHeaders(
        request,
        NextResponse.json({
          reply: (interaction.output_text ?? "").trim(),
          latencyMs: Date.now() - startedAt,
          model: GEMINI_TEXT_MODEL,
        })
      );
    }

    const stream = await withGeminiKeyFailover("interactive", (ai) =>
      ai.interactions.create({
        model: GEMINI_TEXT_MODEL,
        system_instruction: NLG_SYSTEM_INSTRUCTION,
        input: prompt,
        generation_config: {
          thinking_level: "minimal",
        },
        stream: true,
        store: false,
      })
    );

    const encoder = new TextEncoder();
    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const event of stream) {
            if (event.event_type === "step.delta" && event.delta?.type === "text" && event.delta.text) {
              const line = `data: ${JSON.stringify({ type: "delta", text: event.delta.text })}\n\n`;
              controller.enqueue(encoder.encode(line));
            }
          }
          const doneLine = `data: ${JSON.stringify({
            type: "done",
            latencyMs: Date.now() - startedAt,
            model: GEMINI_TEXT_MODEL,
          })}\n\n`;
          controller.enqueue(encoder.encode(doneLine));
        } catch (err) {
          const formatted = formatGeminiError(err);
          const errLine = `data: ${JSON.stringify({ type: "error", error: formatted.message })}\n\n`;
          controller.enqueue(encoder.encode(errLine));
        } finally {
          controller.close();
        }
      },
    });

    return applyCorsHeaders(
      request,
      new Response(readable, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      })
    );
  } catch (err) {
    const formatted = formatGeminiError(err);
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: formatted.message }, { status: formatted.status })
    );
  }
}
