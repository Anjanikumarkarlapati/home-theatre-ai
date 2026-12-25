import { NextRequest, NextResponse } from "next/server";
import {
  assessNonMovieReelRisk,
  AUTO_ADD_THRESHOLD,
  CONFIRM_THRESHOLD,
  extractAndValidateSharePayload,
} from "@/lib/shareMatcher";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import {
  formatGeminiError,
  GEMINI_DECISION_MODEL,
  GEMINI_TEXT_MODEL,
  withGeminiKeyFailover,
} from "@/lib/server/geminiServer";
import { createRateLimiter, getClientIp } from "@/lib/server/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const shareMatchRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 25,
});

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

const MOVIE_REFERENCE_NOUL_THRESHOLD = 0.55;

interface CandidateSummary {
  id: number;
  title: string;
  year?: string;
  original_language?: string;
  genres?: string[];
  director?: string;
  cast?: string;
}

const EXTRACT_SCHEMA = {
  type: "object",
  properties: {
    isMovieReference: {
      type: "boolean",
      description:
        "True ONLY if the shared caption/text genuinely references a specific movie, film review, actor/director recommendation, or cinema clip. False for generic Instagram Reels, memes, recipes, dance trends, workouts, vlogs, fashion, or unrelated social posts.",
    },
    candidateTitles: {
      type: "array",
      items: { type: "string" },
      description:
        "Up to 3 specific movie titles referenced in the shared text/caption. Return an empty array if isMovieReference is false or no film can be inferred.",
    },
    clues: {
      type: "string",
      description: "Concise movie search keywords extracted strictly from the provided text (empty string if non-movie).",
    },
  },
  required: ["isMovieReference", "candidateTitles", "clues"],
} as const;

/**
 * Server-side social share movie resolver powered by Gemini (`gemini-helium` + `gemini-decision-2`).
 *
 * Strictly obeys platform rules:
 * - NEVER uses Agent Reach CLI or scrapes Instagram / X / Twitter pages.
 * - NEVER calls Instagram oEmbed for captions/authors/thumbnails.
 * - Rejects non-movie Instagram Reels / YouTube Shorts via deterministic pre-filter +
 *   Gemini Decisions API binary `is_movie_reference` (`noul`) gate before calibrating catalog candidates.
 */
export async function POST(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = shareMatchRateLimiter.check(getClientIp(request.headers));
  if (!rate.allowed) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: `Rate limit reached. Please wait ${rate.retryAfterSec}s before matching more links.` },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
      )
    );
  }
  const startedAt = Date.now();
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "Invalid request body." }, { status: 400 })
      );
    }

    const validated = extractAndValidateSharePayload({
      title: typeof body.title === "string" ? body.title : "",
      text: typeof body.text === "string" ? body.text : "",
      url: typeof body.url === "string" ? body.url : "",
    });
    if (!validated.ok) {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: validated.error }, { status: 400 })
      );
    }

    const userNote = typeof body.note === "string" ? body.note.trim().slice(0, 300) : "";
    const combinedClue = [validated.clueText, userNote].filter(Boolean).join(" ").trim();

    const candidates: CandidateSummary[] = [];
    if (Array.isArray(body.candidates)) {
      for (const raw of body.candidates.slice(0, 8)) {
        if (!raw || typeof raw !== "object") continue;
        const r = raw as Record<string, unknown>;
        const id = Number(r.id);
        const title = typeof r.title === "string" ? r.title.trim().slice(0, 120) : "";
        if (!Number.isInteger(id) || id <= 0 || !title) continue;
        candidates.push({
          id,
          title,
          year: typeof r.year === "string" ? r.year.slice(0, 8) : undefined,
          original_language:
            typeof r.original_language === "string" ? r.original_language.slice(0, 8) : undefined,
          genres: Array.isArray(r.genres) ? r.genres.slice(0, 4).map(String) : [],
          director: typeof r.director === "string" ? r.director.slice(0, 80) : undefined,
          cast: typeof r.cast === "string" ? r.cast.slice(0, 120) : undefined,
        });
      }
    }

    // Bare link with zero text/caption/note cannot be scraped; route straight to pending inbox
    if (!combinedClue) {
      return applyCorsHeaders(
        request,
        NextResponse.json({
          tier: "pending",
          extractedTitles: [],
          extractedClues: "",
          verifiedMatchId: null,
          confidence: 0,
          reason:
            "No caption or title text was included in this share link. Saved to Pending Share Inbox so you can add a clue or search.",
          latencyMs: Date.now() - startedAt,
        })
      );
    }

    // Fast deterministic non-movie Reel/Short rejection before invoking Gemini
    const nonMoviePrecheck = assessNonMovieReelRisk(validated, userNote || undefined);
    if (nonMoviePrecheck.isNonMovie) {
      return applyCorsHeaders(
        request,
        NextResponse.json({
          tier: "rejected_non_movie",
          extractedTitles: [],
          extractedClues: "",
          verifiedMatchId: null,
          confidence: 0,
          reason:
            nonMoviePrecheck.reason ||
            "No movie reference detected in this Instagram Reel or short-form clip.",
          latencyMs: Date.now() - startedAt,
        })
      );
    }

    // Step 1: Extract candidate movie title(s) & verify movie intent using gemini-helium
    const extractRes = await withGeminiKeyFailover("interactive", (ai) =>
      ai.interactions.create({
        model: GEMINI_TEXT_MODEL,
        system_instruction:
          "You inspect user-shared social post text/captions (Instagram Reels/Posts, X/Twitter, YouTube) and extract specific movie references. " +
          "Set isMovieReference=false and candidateTitles=[] for generic Instagram Reels, viral clips, memes, recipes, dance videos, workouts, vlogs, news, sports, or posts with no clear film reference. " +
          "Never guess random movies. Return strict JSON.",
        input:
          `Shared platform: ${validated.sourcePlatform}${validated.isShortFormUrl ? " (short-form Reel/Short)" : ""}\n` +
          `Shared text/caption: "${combinedClue}"`,
        generation_config: { thinking_level: "minimal" },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: EXTRACT_SCHEMA,
        },
        store: false,
      })
    );

    let extractedIsMovie = true;
    let extractedTitles: string[] = [];
    let extractedClues = "";
    try {
      const parsed = JSON.parse((extractRes.output_text || "{}").trim()) as {
        isMovieReference?: unknown;
        candidateTitles?: unknown;
        clues?: unknown;
      };
      if (typeof parsed.isMovieReference === "boolean") {
        extractedIsMovie = parsed.isMovieReference;
      }
      if (Array.isArray(parsed.candidateTitles)) {
        extractedTitles = parsed.candidateTitles
          .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          .map((t) => t.trim().slice(0, 120))
          .slice(0, 3);
      }
      if (typeof parsed.clues === "string") {
        extractedClues = parsed.clues.trim().slice(0, 160);
      }
    } catch {
      // keep defaults
    }

    if (!extractedIsMovie && extractedTitles.length === 0 && !userNote) {
      return applyCorsHeaders(
        request,
        NextResponse.json({
          model: GEMINI_TEXT_MODEL,
          tier: "rejected_non_movie",
          extractedTitles: [],
          extractedClues: "",
          verifiedMatchId: null,
          confidence: 0,
          reason:
            "This shared Reel or post does not appear to reference a specific movie. Add a movie title clue if you meant a specific film.",
          latencyMs: Date.now() - startedAt,
        })
      );
    }

    // Step 2: Optional TMDB search lookup (server-side only if TMDB_API_KEY env var is present)
    let tmdbSuggestions: Array<{ id: number; title: string; year: string }> = [];
    const tmdbKey = process.env.TMDB_API_KEY?.trim();
    const searchTitle = extractedTitles[0] || extractedClues;
    if (tmdbKey && searchTitle) {
      try {
        const tmdbUrl = new URL("https://api.themoviedb.org/3/search/movie");
        tmdbUrl.searchParams.set("query", searchTitle);
        tmdbUrl.searchParams.set("include_adult", "false");
        const tmdbRes = await fetch(tmdbUrl.toString(), {
          headers: {
            Authorization: `Bearer ${tmdbKey}`,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(3500),
        });
        if (tmdbRes.ok) {
          const data = (await tmdbRes.json()) as {
            results?: Array<{ id?: number; title?: string; release_date?: string }>;
          };
          tmdbSuggestions = (data.results || [])
            .slice(0, 3)
            .filter((r) => typeof r.id === "number" && typeof r.title === "string")
            .map((r) => ({
              id: r.id!,
              title: r.title!,
              year: String(r.release_date || "").slice(0, 4),
            }));
        }
      } catch {
        // non-blocking optional enrichment
      }
    }

    // Step 3: Calibrated non-movie gate (`noul`) + catalog match selection (`choice`) via Gemini Decisions API (gemini-decision-2)
    let verifiedMatchId: number | null = null;
    let calibratedConfidence = 0;
    let isMovieReferenceProb = 1;

    const candidateLines = candidates
      .map(
        (c) =>
          `id=${c.id}: "${c.title}" (${c.year || "?"}) [${c.original_language || "?"}] ${(c.genres || []).join(", ")}${c.director ? ` · dir. ${c.director}` : ""}`
      )
      .join("\n");

    const questions: Record<
      string,
      | { type: "choice"; instructions: string; criteria: Record<string, string> }
      | {
          type: "noul";
          instructions: string;
          criteria?: { true_description?: string; false_description?: string };
        }
    > = {
      is_movie_reference: {
        type: "noul",
        instructions:
          "Does this shared social post genuinely reference a specific cinema movie, film title, cast/director recommendation, or movie scene?",
        criteria: {
          true_description:
            "Clearly names or recommends a specific movie, film review, OTT movie release, or recognizable cast/director film clip.",
          false_description:
            "Generic Instagram Reel, YouTube Short, viral audio, meme, recipe, dance, workout, vlog, lifestyle clip, or unrelated post with no real movie reference.",
        },
      },
    };

    if (candidates.length > 0) {
      const criteriaMap: Record<string, string> = {};
      for (const c of candidates) {
        criteriaMap[`m_${c.id}`] = `The shared text specifically refers to "${c.title}" (${c.year || "?"}).`;
      }
      // Use "other" (sorts after m_* keys alphabetically per Decisions API guidance)
      criteriaMap["other"] = "None of the listed catalog movies matches this shared social post.";

      questions["pick"] = {
        type: "choice",
        instructions: "Which catalog movie, if any, is specifically referenced by this shared social post?",
        criteria: criteriaMap,
      };
      for (const c of candidates.slice(0, 5)) {
        questions[`match_${c.id}`] = {
          type: "noul",
          instructions: `Is the shared social post specifically referencing "${c.title}" (${c.year || "?"})?`,
        };
      }
    }

    const decisionRes = await withGeminiKeyFailover(
      "ranking",
      (decisionsAi) =>
        decisionsAi.decisions.create({
          model: GEMINI_DECISION_MODEL,
          input:
            `Shared Platform: ${validated.sourcePlatform}${validated.isShortFormUrl ? " (short-form Reel/Short)" : ""}\n` +
            `Shared Social Text: "${combinedClue}"\n` +
            `Extracted Movie Clues: ${extractedTitles.join(", ") || extractedClues || "none"}\n\n` +
            (candidateLines ? `Catalog Candidates:\n${candidateLines}` : "Catalog Candidates: none"),
          questions,
        }),
      { apiVersion: "v1beta" }
    );

    const answers = (decisionRes.answers ?? {}) as Record<
      string,
      {
        choice?: string;
        noul?: number;
        confidence?: number;
        probabilities?: Record<string, number>;
      }
    >;

    const movieRefAns = answers["is_movie_reference"];
    if (typeof movieRefAns?.noul === "number") {
      isMovieReferenceProb = movieRefAns.noul;
    }

    // Hard reject non-movie Reels/posts when calibrated probability falls below gate
    if (isMovieReferenceProb < MOVIE_REFERENCE_NOUL_THRESHOLD) {
      return applyCorsHeaders(
        request,
        NextResponse.json({
          model: GEMINI_DECISION_MODEL,
          tier: "rejected_non_movie",
          extractedTitles: [],
          extractedClues: "",
          verifiedMatchId: null,
          confidence: Number(isMovieReferenceProb.toFixed(3)),
          reason:
            "No movie reference detected in this shared Reel or post. Paste a specific movie title clue if it recommends a film.",
          latencyMs: Date.now() - startedAt,
        })
      );
    }

    const pickAns = answers["pick"];
    if (pickAns?.choice && pickAns.choice.startsWith("m_")) {
      const pickedId = Number(pickAns.choice.slice(2));
      const noulAns = answers[`match_${pickedId}`];
      const choiceProb = pickAns.probabilities?.[pickAns.choice] ?? pickAns.confidence ?? 0;
      const noulProb = typeof noulAns?.noul === "number" ? noulAns.noul : choiceProb;
      verifiedMatchId = Number.isInteger(pickedId) ? pickedId : null;
      calibratedConfidence = Number(
        (choiceProb * 0.4 + noulProb * 0.4 + isMovieReferenceProb * 0.2).toFixed(3)
      );
    }

    const tier =
      verifiedMatchId && calibratedConfidence >= AUTO_ADD_THRESHOLD
        ? "auto_add"
        : verifiedMatchId && calibratedConfidence >= CONFIRM_THRESHOLD
          ? "confirm"
          : "pending";

    return applyCorsHeaders(
      request,
      NextResponse.json({
        model: GEMINI_DECISION_MODEL,
        tier,
        extractedTitles,
        extractedClues,
        verifiedMatchId,
        confidence: calibratedConfidence,
        isMovieReferenceProb: Number(isMovieReferenceProb.toFixed(3)),
        tmdbSuggestions,
        latencyMs: Date.now() - startedAt,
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
