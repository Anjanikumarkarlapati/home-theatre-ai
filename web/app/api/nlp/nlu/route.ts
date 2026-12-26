import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  mergeNluConstraints,
  sanitizeNluConstraints,
  type ConversationTurn,
  type NluConstraints,
} from "@/lib/nlpTypes";
import {
  applyCorsHeaders,
  handleCorsPreflight,
} from "@/lib/server/cors";
import {
  distributedGetJson,
  distributedPutJson,
} from "@/lib/server/distributedStore";
import { parseJsonBytes, withLlmAuthAndLimits } from "@/lib/server/llmRouteGuard";
import {
  formatGeminiError,
  GEMINI_TEXT_MODEL,
  MAX_QUERY_CHARS,
  withGeminiKeyFailover,
} from "@/lib/server/geminiServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

const NLU_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    intent: {
      type: "string",
      enum: ["search", "recommend", "similar_to", "filter", "followup"],
      description: "Primary user intent for movie search.",
    },
    cleanedQuery: {
      type: "string",
      description: "Core movie title, person, plot phrase, or search keywords without filler words.",
    },
    languages: {
      type: "array",
      items: { type: "string", enum: ["te", "hi", "en"] },
      description: "Requested languages: te=Telugu (includes Malayalam/Tamil dubbed in Telugu), hi=Hindi, en=English.",
    },
    ottPlatforms: {
      type: "array",
      items: {
        type: "string",
        enum: [
          "netflix",
          "prime",
          "jiohotstar",
          "aha",
          "sonyliv",
          "zee5",
          "sunnxt",
          "appletv",
          "youtube",
        ],
      },
      description: "Requested Indian OTT platforms.",
    },
    genres: {
      type: "array",
      items: { type: "string" },
      description: "Requested genres (e.g. thriller, comedy, action, romance, drama, crime, sci-fi, horror, mystery, family).",
    },
    moods: {
      type: "array",
      items: { type: "string" },
      description: "Requested moods (e.g. dark, feel-good, edge-of-seat, family, epic, emotional, lighthearted, gritty).",
    },
    plotTropes: {
      type: "array",
      items: { type: "string" },
      description:
        "Plot tropes or story styles requested (use canonical keys when applicable: twist, whodunit, heist, courtroom, time_loop, mind_bending, feel_good, girls_night, cozy, slow_burn, revenge, survival).",
    },
    plotExceptions: {
      type: "array",
      items: { type: "string" },
      description:
        "Plot-level exceptions the user wants excluded (use canonical keys when applicable: no_dark_trauma, no_horror, no_sad_ending, no_gore, no_slapstick, no_crime).",
    },
    maxRuntimeMin: {
      type: "integer",
      description: "Maximum runtime in minutes if user asks for short/under 2 hours/under 90 min (0 if unspecified).",
    },
    minYear: {
      type: "integer",
      description: "Minimum release year if user specifies recent/decade/after year (0 if unspecified).",
    },
    maxYear: {
      type: "integer",
      description: "Maximum release year if user specifies classic/before year (0 if unspecified).",
    },
    referenceTitles: {
      type: "array",
      items: { type: "string" },
      description: "Reference movie titles mentioned in similar-to queries like 'like RRR' or 'similar to Drishyam' (correct Indian spelling typos).",
    },
    people: {
      type: "array",
      items: { type: "string" },
      description: "Actor or director names mentioned in the query (fix Indian cinema typos & nicknames like fafa->Fahadh Faasil, rajamoli->S. S. Rajamouli, prabas->Prabhas).",
    },
    exclusions: {
      type: "array",
      items: { type: "string" },
      description: "General genres, languages, or traits the user wants to exclude (e.g. horror, violent, sad).",
    },
    mergeWithPrevious: {
      type: "boolean",
      description: "True ONLY when the query refines the prior turn (e.g. 'make it shorter', 'only on Netflix', 'in Hindi instead', 'no dark trauma'). False for fresh new searches.",
    },
    confidence: {
      type: "number",
      description: "Confidence between 0 and 1.",
    },
  },
  required: [
    "intent",
    "cleanedQuery",
    "languages",
    "ottPlatforms",
    "genres",
    "moods",
    "plotTropes",
    "plotExceptions",
    "referenceTitles",
    "people",
    "exclusions",
    "mergeWithPrevious",
    "confidence",
  ],
} as const;

const NLU_SYSTEM_INSTRUCTION =
  "You are a fast, exact plot-aware Natural Language Understanding (NLU) parser for Home Theatre AI, an Indian OTT movie discovery platform covering Telugu (te, including Malayalam/Tamil Telugu dubs), Hindi (hi), and English (en) cinema.\n" +
  "Parse the user's movie search or voice command into strict JSON:\n" +
  "- Extract languages (te/hi/en), Indian OTT platforms (netflix, prime, jiohotstar, aha, sonyliv, zee5, sunnxt, appletv, youtube), genres, moods, runtime cap (e.g. 'under 2 hours' -> 120, 'short movie' -> 115, 'under 90 mins' -> 90), release year range (e.g. 'recent'/'latest' -> minYear 2023, '2000s' -> minYear 2000 & maxYear 2009), reference titles ('like RRR', 'similar to Drishyam'), and actors/directors.\n" +
  "- Correct Indian cinema typos & nicknames: 'drishiyam'->'Drishyam', 'manjumel'->'Manjummel Boys', 'premaluu'->'Premalu', 'bahubali'->'Baahubali', 'fafa'->'Fahadh Faasil', 'rajamoli'/'ssr'->'S. S. Rajamouli', 'prabas'->'Prabhas', 'trivikram'->'Trivikram Srinivas'.\n" +
  "- Extract plotTropes (twist, whodunit, heist, courtroom, time_loop, mind_bending, feel_good, girls_night, cozy, slow_burn, revenge, survival) and plotExceptions (no_dark_trauma, no_horror, no_sad_ending, no_gore, no_slapstick, no_crime). Examples:\n" +
  "  * 'comedy without dark trauma or tragedy' -> genres:['comedy'], plotExceptions:['no_dark_trauma','no_sad_ending']\n" +
  "  * 'thriller with twist ending no gore' -> genres:['thriller'], plotTropes:['twist'], plotExceptions:['no_gore']\n" +
  "  * 'girls night out movie' -> plotTropes:['girls_night','feel_good'], plotExceptions:['no_horror','no_gore','no_crime']\n" +
  "- Set mergeWithPrevious=true ONLY if prior context exists and the user is refining it (e.g., 'make it shorter', 'only on Netflix', 'switch to Hindi', 'no dark trauma'). For a brand-new title or topic, set mergeWithPrevious=false.\n" +
  "- Use 0 for maxRuntimeMin, minYear, or maxYear when not requested.\n" +
  "- Keep cleanedQuery concise and helpful for catalog matching.";

export async function POST(request: NextRequest) {
  const guard = await withLlmAuthAndLimits(request, {
    routeKey: "nlp_nlu",
    maxBodyBytes: 32 * 1024,
    rpmLimit: 30,
  });
  if (!guard.ok) return guard.response;
  const startedAt = Date.now();
  try {
    const body = parseJsonBytes(guard.rawBytes);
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

    const previousConstraints = body.previousConstraints
      ? sanitizeNluConstraints(body.previousConstraints, "")
      : null;
    const recentTurns = Array.isArray(body.recentTurns)
      ? (body.recentTurns as ConversationTurn[]).slice(-3)
      : [];

    const contextBlock = previousConstraints
      ? `\nActive previous search constraints: ${JSON.stringify({
          cleanedQuery: previousConstraints.cleanedQuery,
          languages: previousConstraints.languages,
          ottPlatforms: previousConstraints.ottPlatforms,
          genres: previousConstraints.genres,
          moods: previousConstraints.moods,
          plotTropes: previousConstraints.plotTropes,
          plotExceptions: previousConstraints.plotExceptions,
          maxRuntimeMin: previousConstraints.maxRuntimeMin,
          minYear: previousConstraints.minYear,
          referenceTitles: previousConstraints.referenceTitles,
          people: previousConstraints.people,
        })}` +
        (recentTurns.length > 0
          ? `\nRecent queries: ${recentTurns.map((t) => `"${String(t.query || "").slice(0, 100)}"`).join(" -> ")}`
          : "")
      : "\nActive previous search constraints: none (this is a fresh search).";

    const cacheKey = `cache:nlu:${createHash("sha256")
      .update(JSON.stringify({ q: query.toLowerCase(), prev: previousConstraints?.cleanedQuery || "" }))
      .digest("hex")
      .slice(0, 24)}`;
    const cachedNlu = await distributedGetJson<{
      nlu: NluConstraints;
      mergedConstraints: NluConstraints;
      model: string;
    }>(cacheKey);
    if (cachedNlu?.nlu) {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { ...cachedNlu, latencyMs: Date.now() - startedAt, cached: true },
          { headers: { "X-CineQ-LLM-Tier": "cache" } }
        )
      );
    }

    const interaction = await withGeminiKeyFailover("interactive", (ai) =>
      ai.interactions.create({
        model: GEMINI_TEXT_MODEL,
        system_instruction: NLU_SYSTEM_INSTRUCTION,
        input: `User query: "${query}"${contextBlock}`,
        generation_config: {
          thinking_level: "minimal",
        },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: NLU_RESPONSE_SCHEMA,
        },
        store: false,
      })
    );

    const jsonText = (interaction.output_text ?? "").trim();
    let parsedRaw: unknown = null;
    try {
      parsedRaw = jsonText ? JSON.parse(jsonText) : null;
    } catch {
      parsedRaw = null;
    }

    const nlu: NluConstraints = sanitizeNluConstraints(parsedRaw, query);
    if (nlu.maxRuntimeMin === 0) nlu.maxRuntimeMin = null;
    if (nlu.minYear === 0) nlu.minYear = null;
    if (nlu.maxYear === 0) nlu.maxYear = null;

    const mergedConstraints = mergeNluConstraints(previousConstraints, nlu);
    void distributedPutJson(cacheKey, { nlu, mergedConstraints, model: GEMINI_TEXT_MODEL }, 300_000);

    return applyCorsHeaders(
      request,
      NextResponse.json(
        {
          nlu,
          mergedConstraints,
          latencyMs: Date.now() - startedAt,
          model: GEMINI_TEXT_MODEL,
        },
        { headers: { "X-CineQ-LLM-Tier": "gemini" } }
      )
    );
  } catch (err) {
    const formatted = formatGeminiError(err);
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: formatted.message }, { status: formatted.status })
    );
  }
}
