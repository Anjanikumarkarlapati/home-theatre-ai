import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  MAX_NLU_NOTE_CHARS,
  parseNaturalOttNotesLocal,
  type ParsedOttNoteEntry,
} from "@/lib/ottTransferEngine";
import { applyCorsHeaders, handleCorsPreflight } from "@/lib/server/cors";
import { distributedGetJson, distributedPutJson } from "@/lib/server/distributedStore";
import {
  formatGeminiError,
  GEMINI_TEXT_MODEL,
  isRetryableGeminiFailoverError,
  withGeminiKeyFailover,
} from "@/lib/server/geminiServer";
import { parseJsonBytes, withLlmAuthAndLimits } from "@/lib/server/llmRouteGuard";
import { nimChatCompletion, stripJsonFences } from "@/lib/server/nimServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 25;

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

const NLU_NOTES_SCHEMA = {
  type: "object",
  properties: {
    entries: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "Clean canonical movie title (fix Indian cinema spelling typos; omit TV episodes).",
          },
          year: {
            type: "integer",
            description: "Release year if explicitly mentioned (0 if unspecified).",
          },
          rating: {
            type: "integer",
            description: "Normalized 1-to-5 star rating if mentioned or strongly implied (0 if unspecified).",
          },
          action: {
            type: "string",
            enum: ["watched", "liked", "disliked", "watchlist", "abandoned"],
            description: "User watch intent or sentiment for this movie.",
          },
          ottPlatform: {
            type: "string",
            description:
              "Normalized OTT platform key if mentioned (netflix, prime, jiohotstar, aha, zee5, sonyliv, sunnxt, appletv, etvwin, mubi, youtube, mxplayer), or empty string.",
          },
          confidence: {
            type: "number",
            description: "Extraction confidence between 0 and 1.",
          },
        },
        required: ["title", "year", "rating", "action", "ottPlatform", "confidence"],
      },
    },
  },
  required: ["entries"],
} as const;

const NLU_NOTES_SYSTEM_INSTRUCTION =
  "You are a fast, exact Natural Language Understanding (NLU) extractor for CineQ (Home Theatre AI), an Indian & global OTT movie hub covering Telugu, Hindi, Tamil, Malayalam, and English cinema.\n" +
  "Extract every movie mentioned in the user's pasted watch notes, chat messages, or bulleted lists into strict JSON.\n" +
  "Rules:\n" +
  "1. Separate multi-movie sentences cleanly (e.g. 'Watched Kalki 5/5 on Prime, loved Manjummel Boys on Hotstar, add Lucky Baskhar to my list, hated Liger').\n" +
  "2. Fix Indian cinema transliterations/typos (e.g. 'bahubali'->'Baahubali', 'drishiyam'->'Drishyam', 'manjumel'->'Manjummel Boys', 'hi nana'->'Hi Nanna', 'salar'->'Salaar', 'avesham'->'Aavesham').\n" +
  "3. Map action accurately:\n" +
  "   - 'watchlist': want to watch, watch later, add/save/put on my list, up next.\n" +
  "   - 'liked': loved, liked, masterpiece, amazing, 4-5 stars.\n" +
  "   - 'disliked': hated, disliked, boring, terrible, skip, 1-2 stars.\n" +
  "   - 'abandoned': dropped, stopped watching, couldn't finish.\n" +
  "   - 'watched': watched, finished, seen, 3 stars.\n" +
  "4. Normalize 10-point scores to 1-5 stars (e.g. 9/10 -> 5, 8/10 -> 4, 4/10 -> 2). Use 0 if no rating is implied.\n" +
  "5. Skip TV series episodes, trailers, and non-movie chatter. Never invent movies not mentioned in the text.";

const NLG_RECAP_SCHEMA = {
  type: "object",
  properties: {
    headline: {
      type: "string",
      description: "Crisp 4-8 word plain-text headline summarizing the transfer.",
    },
    summary: {
      type: "string",
      description: "One concise natural sentence explaining exactly what was merged or exported and what was preserved.",
    },
    tasteNote: {
      type: "string",
      description: "One concise natural sentence describing the user's taste profile shift grounded strictly in the provided genres, languages, and OTT platforms.",
    },
  },
  required: ["headline", "summary", "tasteNote"],
} as const;

const NLG_RECAP_SYSTEM_INSTRUCTION =
  "You are CineQ's editorial cinema assistant writing a crisp Natural Language Generation (NLG) transfer recap.\n" +
  "Rules:\n" +
  "1. Ground EVERY movie title, numeric count, genre, language, and OTT platform strictly in the provided JSON facts. Never invent or hallucinate titles, numbers, or platforms.\n" +
  "2. Keep headline under 9 words, summary to 1 clear sentence (max 28 words), and tasteNote to 1 clear sentence (max 28 words).\n" +
  "3. Plain prose only — no markdown, no bold asterisks, no bullet points, and no emojis.\n" +
  "4. On imports, emphasize that existing ratings were safely preserved via Smart Merge (when preservedExisting > 0). On exports, emphasize portability and zero passwords included.";

const NLG_GUIDE_SCHEMA = {
  type: "object",
  properties: {
    title: {
      type: "string",
      description: "Warm, simple 4-10 word title answering the user's question directly.",
    },
    summary: {
      type: "string",
      description: "One short, friendly plain-English sentence explaining the core idea with zero technical jargon.",
    },
    steps: {
      type: "array",
      items: {
        type: "string",
        description: "One short actionable step written in everyday language (max 24 words).",
      },
      description: "2 to 4 clear, numbered-ready steps in plain English.",
    },
    ruleTip: {
      type: "string",
      description: "One short, reassuring rule starting with 'Rule:' explaining what stays safe or how limits work.",
    },
  },
  required: ["title", "summary", "steps", "ruleTip"],
} as const;

const NLG_GUIDE_SYSTEM_INSTRUCTION =
  "You are CineQ's friendly everyday helper who explains movie library procedures and rules so anyone can understand them in 10 seconds.\n" +
  "Verified CineQ rules you must follow strictly (never invent features outside these facts):\n" +
  "- Copy Transfer Code copies a compact code containing watched movies, ratings, likes, dislikes, watchlist, and custom items — NEVER passwords or login tokens.\n" +
  "- Download JSON saves a full portable backup file; Download CSV saves a spreadsheet (Name, Year, Rating, Date, Status, OTT, TmdbId) compatible with Excel, Google Sheets, and Letterboxd, with spreadsheet formula safety.\n" +
  "- Universal Smart Import accepts drag-and-drop (up to 6 files, 5 MB each), pasted transfer codes, JSON/CSV files (Netflix, Prime Video, JioHotstar, Apple TV+, IMDb, Letterboxd, Trakt), or everyday typed notes like 'Watched Kalki 5/5 on Prime, add Lucky Baskhar to my list'.\n" +
  "- Smart Merge NEVER erases existing data: existing star ratings stay protected unless an import has a newer rating date; watched movies are never duplicated and are removed from Watchlist; likes and dislikes stay mutually exclusive.\n" +
  "- Every import shows a 1-click Undo Import button right away. Dropping multiple files at once counts as one merge, so one tap of Undo reverses all of them.\n" +
  "- Guest users can export and import without creating an account. Signed-in accounts sync across devices securely.\n" +
  "Writing rules:\n" +
  "1. Use simple, everyday English. Avoid technical words like JSONB, gzip, base64, regex, OAuth, API, or encryption acronyms.\n" +
  "2. Plain text only — no markdown, no asterisks, no emojis.\n" +
  "3. Keep summary to 1 sentence, provide 2 to 4 short steps, and end with a single reassuring ruleTip starting with 'Rule:'.";

const VALID_GUIDE_TOPICS = new Set([
  "move_devices",
  "merge_rules",
  "ott_exports",
  "privacy_safety",
  "csv_excel",
  "custom",
]);

const VALID_ACTIONS = new Set<ParsedOttNoteEntry["action"]>([
  "watched",
  "liked",
  "disliked",
  "watchlist",
  "abandoned",
]);

const VALID_OTTS = new Set([
  "netflix",
  "prime",
  "jiohotstar",
  "aha",
  "zee5",
  "sonyliv",
  "sunnxt",
  "appletv",
  "etvwin",
  "mubi",
  "youtube",
  "mxplayer",
]);

function sanitizeNoteEntries(raw: unknown): ParsedOttNoteEntry[] {
  if (!raw || typeof raw !== "object") return [];
  const arr = (raw as { entries?: unknown }).entries;
  if (!Array.isArray(arr)) return [];
  const out: ParsedOttNoteEntry[] = [];
  const seen = new Set<string>();
  for (const item of arr.slice(0, 60)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === "string" ? rec.title.trim().slice(0, 120) : "";
    if (title.length < 2) continue;
    const rawAction = String(rec.action || "watched").toLowerCase() as ParsedOttNoteEntry["action"];
    const action: ParsedOttNoteEntry["action"] = VALID_ACTIONS.has(rawAction) ? rawAction : "watched";
    const yearNum = Number(rec.year);
    const year = Number.isInteger(yearNum) && yearNum >= 1950 && yearNum <= 2030 ? yearNum : null;
    const ratingNum = Number(rec.rating);
    const rating =
      Number.isFinite(ratingNum) && ratingNum >= 1 && ratingNum <= 5
        ? Math.round(ratingNum)
        : null;
    const rawOtt = typeof rec.ottPlatform === "string" ? rec.ottPlatform.trim().toLowerCase() : "";
    const ottPlatform = VALID_OTTS.has(rawOtt) ? rawOtt : null;
    const confNum = Number(rec.confidence);
    const confidence = Number.isFinite(confNum) ? Math.max(0.1, Math.min(1, confNum)) : 0.85;
    const key = `${title.toLowerCase()}::${action}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title, year, rating, action, ottPlatform, confidence });
  }
  return out;
}

function mergeNluEntriesWithLocalFloor(
  llmEntries: ParsedOttNoteEntry[],
  localEntries: ParsedOttNoteEntry[]
): ParsedOttNoteEntry[] {
  if (llmEntries.length === 0) return localEntries;
  const merged = [...llmEntries];
  const existingTitles = new Set(llmEntries.map((e) => e.title.toLowerCase()));
  for (const loc of localEntries) {
    const low = loc.title.toLowerCase();
    const alreadyCovered = Array.from(existingTitles).some(
      (t) => t === low || t.includes(low) || low.includes(t)
    );
    if (!alreadyCovered) {
      merged.push(loc);
      existingTitles.add(low);
    }
  }
  return merged.slice(0, 60);
}

function sanitizeRecapStats(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object") return {};
  const s = raw as Record<string, unknown>;
  const safeNum = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
  const safeStrArr = (v: unknown, max: number) =>
    Array.isArray(v)
      ? v
          .filter((x): x is string => typeof x === "string")
          .map((x) => x.trim().slice(0, 80))
          .filter(Boolean)
          .slice(0, max)
      : [];

  return {
    detectedFormat: typeof s.detectedFormat === "string" ? s.detectedFormat.slice(0, 60) : "OTT Transfer",
    method: typeof s.method === "string" ? s.method.slice(0, 24) : "",
    detailMetric: typeof s.detailMetric === "string" ? s.detailMetric.slice(0, 40) : "",
    matchedCount: safeNum(s.matchedCount),
    addedWatched: safeNum(s.addedWatched),
    addedRatings: safeNum(s.addedRatings),
    updatedRatings: safeNum(s.updatedRatings),
    addedWatchlist: safeNum(s.addedWatchlist),
    addedLikes: safeNum(s.addedLikes),
    addedDislikes: safeNum(s.addedDislikes),
    addedAbandoned: safeNum(s.addedAbandoned),
    preservedExisting: safeNum(s.preservedExisting),
    totalWatched: safeNum(s.totalWatched),
    totalRatings: safeNum(s.totalRatings),
    totalWatchlist: safeNum(s.totalWatchlist),
    matchedTitles: safeStrArr(s.matchedTitles, 6),
    unmatchedCount: Array.isArray(s.unmatchedTitles) ? s.unmatchedTitles.length : safeNum(s.unmatchedCount),
    platforms: safeStrArr(s.platforms, 4),
    topGenres: safeStrArr(s.topGenres, 3),
    topLanguages: safeStrArr(s.topLanguages, 3),
  };
}

export async function POST(request: NextRequest) {
  const guard = await withLlmAuthAndLimits(request, {
    routeKey: "ott_transfer_nlp",
    maxBodyBytes: 48 * 1024,
    rpmLimit: 30,
  });
  if (!guard.ok) return guard.response;
  const rlOpts = { rateLimit: guard.rateLimit };
  const startedAt = Date.now();

  try {
    const body = parseJsonBytes(guard.rawBytes);
    if (
      !body ||
      (body.mode !== "nlu_notes" && body.mode !== "nlg_recap" && body.mode !== "nlg_guide")
    ) {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { error: "Invalid mode. Expected 'nlu_notes', 'nlg_recap', or 'nlg_guide'." },
          { status: 400 }
        ),
        rlOpts
      );
    }

    if (body.mode === "nlu_notes") {
      if (typeof body.text !== "string") {
        return applyCorsHeaders(
          request,
          NextResponse.json({ error: "Missing notes text." }, { status: 400 }),
          rlOpts
        );
      }
      const text = body.text.trim();
      if (!text || text.length > MAX_NLU_NOTE_CHARS) {
        return applyCorsHeaders(
          request,
          NextResponse.json(
            { error: `Notes must be between 1 and ${MAX_NLU_NOTE_CHARS} characters.` },
            { status: 400 }
          ),
          rlOpts
        );
      }

      const cacheKey = `cache:ott_nlu:${createHash("sha256")
        .update(text.toLowerCase())
        .digest("hex")
        .slice(0, 24)}`;
      const cached = await distributedGetJson<{
        entries: ParsedOttNoteEntry[];
        model: string;
      }>(cacheKey);
      if (cached?.entries) {
        return applyCorsHeaders(
          request,
          NextResponse.json(
            {
              entries: cached.entries,
              model: cached.model,
              tier: "cache",
              latencyMs: Date.now() - startedAt,
            },
            { headers: { "X-CineQ-LLM-Tier": "cache" } }
          ),
          rlOpts
        );
      }

      let jsonText = "";
      let usedModel: string = GEMINI_TEXT_MODEL;
      let llmTier: "gemini" | "nim" = "gemini";
      const userPrompt = `Extract OTT movie watch history, ratings, likes, dislikes, and watchlist entries from these notes:\n"""\n${text}\n"""`;

      try {
        const interaction = await withGeminiKeyFailover("interactive", (ai) =>
          ai.interactions.create({
            model: GEMINI_TEXT_MODEL,
            system_instruction: NLU_NOTES_SYSTEM_INSTRUCTION,
            input: userPrompt,
            generation_config: { thinking_level: "minimal" },
            response_format: {
              type: "text",
              mime_type: "application/json",
              schema: NLU_NOTES_SCHEMA,
            },
            store: false,
          })
        );
        jsonText = (interaction.output_text ?? "").trim();
      } catch (gemErr) {
        const gemMsg = gemErr instanceof Error ? gemErr.message.toLowerCase() : "";
        const canFailoverToNim =
          isRetryableGeminiFailoverError(gemErr) ||
          gemMsg.includes("gemini_api_key is not configured");
        if (!canFailoverToNim) throw gemErr;
        const nimRes = await nimChatCompletion({
          system: NLU_NOTES_SYSTEM_INSTRUCTION,
          user: userPrompt,
          schema: NLU_NOTES_SCHEMA as unknown as Record<string, unknown>,
          maxTokens: 500,
        });
        if (!nimRes.ok || !nimRes.text.trim()) throw gemErr;
        jsonText = stripJsonFences(nimRes.text);
        usedModel = nimRes.model;
        llmTier = "nim";
      }

      let parsedRaw: unknown = null;
      try {
        parsedRaw = jsonText ? JSON.parse(jsonText) : null;
      } catch {
        parsedRaw = null;
      }

      const llmEntries = sanitizeNoteEntries(parsedRaw);
      const localFloor = parseNaturalOttNotesLocal(text);
      const entries = mergeNluEntriesWithLocalFloor(llmEntries, localFloor);
      void distributedPutJson(cacheKey, { entries, model: usedModel }, 300_000);

      return applyCorsHeaders(
        request,
        NextResponse.json(
          {
            entries,
            model: usedModel,
            tier: llmTier,
            latencyMs: Date.now() - startedAt,
          },
          { headers: { "X-CineQ-LLM-Tier": llmTier } }
        ),
        rlOpts
      );
    }

    if (body.mode === "nlg_guide") {
      const rawTopic = typeof body.topic === "string" ? body.topic.trim().toLowerCase() : "custom";
      const topic = VALID_GUIDE_TOPICS.has(rawTopic) ? rawTopic : "custom";
      const question =
        typeof body.question === "string" ? body.question.trim().slice(0, 240) : "";

      const cacheKey = `cache:ott_guide:${createHash("sha256")
        .update(`${topic}::${question.toLowerCase()}`)
        .digest("hex")
        .slice(0, 24)}`;
      const cachedGuide = await distributedGetJson<{
        title: string;
        summary: string;
        steps: string[];
        ruleTip: string;
        model: string;
      }>(cacheKey);
      if (cachedGuide?.summary) {
        return applyCorsHeaders(
          request,
          NextResponse.json(
            {
              ...cachedGuide,
              tier: "cache",
              latencyMs: Date.now() - startedAt,
            },
            { headers: { "X-CineQ-LLM-Tier": "cache" } }
          ),
          rlOpts
        );
      }

      const topicPromptMap: Record<string, string> = {
        move_devices: "Explain simply how to move a movie library to another phone, laptop, or TV.",
        merge_rules: "Explain simply how Smart Merge protects existing ratings, avoids duplicates, and lets the user undo.",
        ott_exports: "Explain simply how to bring Netflix, Prime Video, JioHotstar, IMDb, or Letterboxd watch history into CineQ, including typing plain notes.",
        privacy_safety: "Explain simply how passwords, login sessions, and exported movie files stay safe and private, including Guest mode.",
        csv_excel: "Explain simply how to export and reuse the CSV spreadsheet with Excel, Google Sheets, or Letterboxd.",
        custom: question
          ? `Answer this user question simply and clearly: "${question}"`
          : "Explain the 3 simplest ways to export and import movies in CineQ.",
      };
      const userPrompt = topicPromptMap[topic] || topicPromptMap.custom;

      let jsonText = "";
      let usedModel: string = GEMINI_TEXT_MODEL;
      let llmTier: "gemini" | "nim" = "gemini";

      try {
        const interaction = await withGeminiKeyFailover("interactive", (ai) =>
          ai.interactions.create({
            model: GEMINI_TEXT_MODEL,
            system_instruction: NLG_GUIDE_SYSTEM_INSTRUCTION,
            input: userPrompt,
            generation_config: { thinking_level: "minimal" },
            response_format: {
              type: "text",
              mime_type: "application/json",
              schema: NLG_GUIDE_SCHEMA,
            },
            store: false,
          })
        );
        jsonText = (interaction.output_text ?? "").trim();
      } catch (gemErr) {
        const gemMsg = gemErr instanceof Error ? gemErr.message.toLowerCase() : "";
        const canFailoverToNim =
          isRetryableGeminiFailoverError(gemErr) ||
          gemMsg.includes("gemini_api_key is not configured");
        if (!canFailoverToNim) throw gemErr;
        const nimRes = await nimChatCompletion({
          system: NLG_GUIDE_SYSTEM_INSTRUCTION,
          user: userPrompt,
          schema: NLG_GUIDE_SCHEMA as unknown as Record<string, unknown>,
          maxTokens: 320,
        });
        if (!nimRes.ok || !nimRes.text.trim()) throw gemErr;
        jsonText = stripJsonFences(nimRes.text);
        usedModel = nimRes.model;
        llmTier = "nim";
      }

      let parsedRaw: Record<string, unknown> | null = null;
      try {
        parsedRaw = jsonText ? (JSON.parse(jsonText) as Record<string, unknown>) : null;
      } catch {
        parsedRaw = null;
      }

      const cleanText = (v: unknown, maxLen: number) =>
        typeof v === "string"
          ? v
              .replace(/[*_`#]/g, "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, maxLen)
          : "";

      const title = cleanText(parsedRaw?.title, 100);
      const summary = cleanText(parsedRaw?.summary, 240);
      const steps = Array.isArray(parsedRaw?.steps)
        ? parsedRaw.steps
            .map((s) => cleanText(s, 180))
            .filter(Boolean)
            .slice(0, 4)
        : [];
      const rawRule = cleanText(parsedRaw?.ruleTip, 200);
      const ruleTip = rawRule
        ? /^rule:/i.test(rawRule)
          ? rawRule
          : `Rule: ${rawRule}`
        : "";

      if (!summary || steps.length === 0) {
        return applyCorsHeaders(
          request,
          NextResponse.json({ error: "Model returned an incomplete guide." }, { status: 502 }),
          rlOpts
        );
      }

      const payload = {
        title: title || "Simple Guide",
        summary,
        steps,
        ruleTip,
        model: usedModel,
      };
      void distributedPutJson(cacheKey, payload, 600_000);

      return applyCorsHeaders(
        request,
        NextResponse.json(
          {
            ...payload,
            tier: llmTier,
            latencyMs: Date.now() - startedAt,
          },
          { headers: { "X-CineQ-LLM-Tier": llmTier } }
        ),
        rlOpts
      );
    }

    // mode === "nlg_recap"
    const kind = body.kind === "export" ? "export" : "import";
    const safeStats = sanitizeRecapStats(body.stats);
    const cacheKey = `cache:ott_nlg:${createHash("sha256")
      .update(JSON.stringify({ kind, safeStats }))
      .digest("hex")
      .slice(0, 24)}`;
    const cachedRecap = await distributedGetJson<{
      headline: string;
      summary: string;
      tasteNote: string;
      model: string;
    }>(cacheKey);
    if (cachedRecap?.summary) {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          {
            ...cachedRecap,
            tier: "cache",
            latencyMs: Date.now() - startedAt,
          },
          { headers: { "X-CineQ-LLM-Tier": "cache" } }
        ),
        rlOpts
      );
    }

    let jsonText = "";
    let usedModel: string = GEMINI_TEXT_MODEL;
    let llmTier: "gemini" | "nim" = "gemini";
    const userPrompt = `Write a grounded plain-English ${kind} recap from these exact facts:\n${JSON.stringify(safeStats)}`;

    try {
      const interaction = await withGeminiKeyFailover("interactive", (ai) =>
        ai.interactions.create({
          model: GEMINI_TEXT_MODEL,
          system_instruction: NLG_RECAP_SYSTEM_INSTRUCTION,
          input: userPrompt,
          generation_config: { thinking_level: "minimal" },
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: NLG_RECAP_SCHEMA,
          },
          store: false,
        })
      );
      jsonText = (interaction.output_text ?? "").trim();
    } catch (gemErr) {
      const gemMsg = gemErr instanceof Error ? gemErr.message.toLowerCase() : "";
      const canFailoverToNim =
        isRetryableGeminiFailoverError(gemErr) ||
        gemMsg.includes("gemini_api_key is not configured");
      if (!canFailoverToNim) throw gemErr;
      const nimRes = await nimChatCompletion({
        system: NLG_RECAP_SYSTEM_INSTRUCTION,
        user: userPrompt,
        schema: NLG_RECAP_SCHEMA as unknown as Record<string, unknown>,
        maxTokens: 240,
      });
      if (!nimRes.ok || !nimRes.text.trim()) throw gemErr;
      jsonText = stripJsonFences(nimRes.text);
      usedModel = nimRes.model;
      llmTier = "nim";
    }

    let parsedRaw: Record<string, unknown> | null = null;
    try {
      parsedRaw = jsonText ? (JSON.parse(jsonText) as Record<string, unknown>) : null;
    } catch {
      parsedRaw = null;
    }

    const cleanProse = (v: unknown, maxLen: number) =>
      typeof v === "string"
        ? v
            .replace(/[*_`#]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, maxLen)
        : "";

    const headline = cleanProse(parsedRaw?.headline, 90);
    const summary = cleanProse(parsedRaw?.summary, 240);
    const tasteNote = cleanProse(parsedRaw?.tasteNote, 240);

    if (!summary) {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "Model returned an empty recap." }, { status: 502 }),
        rlOpts
      );
    }

    const payload = {
      headline: headline || (kind === "export" ? "Library Export Ready" : "Smart Merge Complete"),
      summary,
      tasteNote,
      model: usedModel,
    };
    void distributedPutJson(cacheKey, payload, 300_000);

    return applyCorsHeaders(
      request,
      NextResponse.json(
        {
          ...payload,
          tier: llmTier,
          latencyMs: Date.now() - startedAt,
        },
        { headers: { "X-CineQ-LLM-Tier": llmTier } }
      ),
      rlOpts
    );
  } catch (err) {
    const formatted = formatGeminiError(err);
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: formatted.message }, { status: formatted.status }),
      rlOpts
    );
  }
}
