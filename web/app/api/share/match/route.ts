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
} from "@/lib/server/cors";
import { parseJsonBytes, withLlmAuthAndLimits } from "@/lib/server/llmRouteGuard";
import {
  formatGeminiError,
  GEMINI_DECISION_MODEL,
  GEMINI_TEXT_MODEL,
  withGeminiKeyFailover,
} from "@/lib/server/geminiServer";
import { extractPrimaryTitleHeuristically } from "@/lib/shareIntelligence";
import {
  extractMovieSignalsWithGemini,
  resolveTmdbCanonicalForTitles,
  type TmdbMovieSuggestion,
} from "@/lib/server/sharedLinkResolver";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 45;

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
  const guard = await withLlmAuthAndLimits(request, {
    routeKey: "share_match",
    maxBodyBytes: 64 * 1024,
    rpmLimit: 25,
  });
  if (!guard.ok) return guard.response;
  const rlOpts = { rateLimit: guard.rateLimit };
  const startedAt = Date.now();
  try {
    const body = parseJsonBytes(guard.rawBytes);
    if (!body) {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "Invalid request body." }, { status: 400 }),
        rlOpts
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
        NextResponse.json({ error: validated.error }, { status: 400 }),
        rlOpts
      );
    }

    const userNote = typeof body.note === "string" ? body.note.trim().slice(0, 300) : "";
    const combinedClue = [validated.clueText, userNote].filter(Boolean).join(" ").trim();
    const hintTitles: string[] = Array.isArray(body.hintTitles)
      ? body.hintTitles
          .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          .map((t) => t.trim().slice(0, 140))
          .slice(0, 6)
      : [];

    const candidates: CandidateSummary[] = [];
    if (Array.isArray(body.candidates)) {
      for (const raw of body.candidates.slice(0, 12)) {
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

    // Bare link with zero text/caption/note/hint cannot be matched; route straight to pending inbox
    if (!combinedClue && hintTitles.length === 0) {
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
        }),
        rlOpts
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
        }),
        rlOpts
      );
    }

    // Step 1: Extract clean movie title(s) using the shared LLM extractor (or accept client hints)
    let extractedIsMovie = true;
    let extractedTitles: string[] = [...hintTitles];
    let extractedClues = "";
    let llmYear: string | undefined;
    let extractionModel: string = GEMINI_TEXT_MODEL;
    let extractedByLlm = false;

    if (extractedTitles.length === 0 && combinedClue) {
      const llm = await extractMovieSignalsWithGemini({
        text: validated.clueText || combinedClue,
        url: validated.url,
        platform: validated.sourcePlatform,
        note: userNote,
      });
      if (llm.ok && llm.extraction) {
        const ex = llm.extraction;
        extractedByLlm = true;
        extractionModel = ex.model || GEMINI_TEXT_MODEL;
        extractedIsMovie = ex.isMovieReference;
        if (ex.isMovieReference !== false) {
          const list = [ex.primaryTitle, ...ex.alternativeTitles]
            .map((t) => t.trim())
            .filter(Boolean);
          extractedTitles = Array.from(new Set(list)).slice(0, 4);
        }
        extractedClues = (ex.primaryTitle || ex.evidence || combinedClue).slice(0, 160);
        llmYear = ex.year || undefined;
      } else if (llm.missingGeminiKey) {
        const formatted = formatGeminiError(
          new Error("GEMINI_API_KEY is not configured on the server.")
        );
        return applyCorsHeaders(
          request,
          NextResponse.json({ error: formatted.message }, { status: formatted.status }),
          rlOpts
        );
      } else {
        // Deterministic fallback when the LLM call fails transiently.
        const fallbackTitle = extractPrimaryTitleHeuristically(combinedClue);
        if (fallbackTitle) extractedTitles = [fallbackTitle];
        extractedClues = combinedClue.slice(0, 160);
      }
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
        }),
        rlOpts
      );
    }

    // Step 2 & 3: Run TMDB canonicalization and Gemini Decisions API concurrently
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
      for (const c of candidates) {
        questions[`match_${c.id}`] = {
          type: "noul",
          instructions: `Is the shared social post specifically referencing "${c.title}" (${c.year || "?"})?`,
        };
      }
    }

    const shouldResolveTmdb = Boolean(
      process.env.TMDB_API_KEY?.trim() && (extractedTitles.length > 0 || extractedClues)
    );
    const tmdbPromise = shouldResolveTmdb
      ? resolveTmdbCanonicalForTitles(
          extractedTitles.length > 0 ? extractedTitles : [extractedClues],
          llmYear
        )
      : Promise.resolve({
          tmdbSuggestions: [] as TmdbMovieSuggestion[],
          canonical: null as TmdbMovieSuggestion | null,
        });

    const decisionPromise = withGeminiKeyFailover(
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

    const [tmdb, decisionRes] = await Promise.all([tmdbPromise, decisionPromise]);
    const tmdbSuggestions: TmdbMovieSuggestion[] = tmdb.tmdbSuggestions;
    const canonical: TmdbMovieSuggestion | null = tmdb.canonical;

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
        }),
        rlOpts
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

    // Canonical TMDB reconciliation: exact title+year beats a weak Decisions pick or fills a missing pick.
    if (canonical && isMovieReferenceProb >= MOVIE_REFERENCE_NOUL_THRESHOLD) {
      const canonicalId = Number(canonical.tmdbId);
      const canonicalInCandidates = candidates.some((c) => c.id === canonicalId);
      const canonicalConf =
        typeof canonical.matchConfidence === "number" ? canonical.matchConfidence : 0.9;
      if (canonicalInCandidates) {
        const shouldUseCanonical =
          !verifiedMatchId ||
          (verifiedMatchId !== canonicalId && canonicalConf >= 0.9 && calibratedConfidence < 0.95);
        if (shouldUseCanonical) {
          verifiedMatchId = canonicalId;
          calibratedConfidence = Number(
            Math.max(
              calibratedConfidence,
              canonicalConf * 0.65 + isMovieReferenceProb * 0.35
            ).toFixed(3)
          );
        }
      }
    }

    const tier =
      verifiedMatchId && calibratedConfidence >= AUTO_ADD_THRESHOLD
        ? "auto_add"
        : verifiedMatchId && calibratedConfidence >= CONFIRM_THRESHOLD
          ? "confirm"
          : "pending";
    const latencyMs = Date.now() - startedAt;

    return applyCorsHeaders(
      request,
      NextResponse.json(
        {
          model: GEMINI_DECISION_MODEL,
          extractionModel: extractedByLlm ? extractionModel : "client_hints",
          tier,
          extractedTitles,
          extractedClues,
          verifiedMatchId,
          confidence: calibratedConfidence,
          isMovieReferenceProb: Number(isMovieReferenceProb.toFixed(3)),
          tmdbSuggestions,
          canonical,
          latencyMs,
        },
        {
          headers: {
            "X-CineQ-LLM-Tier": "gemini",
            "Server-Timing": `total;dur=${Math.max(0.1, latencyMs)}`,
          },
        }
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
