import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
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
  GEMINI_DECISION_MODEL,
  withGeminiKeyFailover,
} from "@/lib/server/geminiServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

interface CandidateInput {
  id: number;
  title: string;
  year?: string;
  original_language?: string;
  is_dubbed?: boolean;
  genres?: string[];
  moods?: string[];
  overview?: string;
  director?: string;
  baseScore?: number;
}

const MAX_CANDIDATES = 24;

function sanitizeCandidate(raw: unknown): CandidateInput | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = Number(r.id);
  const title = typeof r.title === "string" ? r.title.trim().slice(0, 120) : "";
  if (!Number.isInteger(id) || id <= 0 || !title) return null;
  return {
    id,
    title,
    year: typeof r.year === "string" ? r.year.slice(0, 10) : String(Number(r.year) || ""),
    original_language:
      typeof r.original_language === "string" ? r.original_language.slice(0, 8) : undefined,
    is_dubbed: Boolean(r.is_dubbed),
    genres: Array.isArray(r.genres) ? r.genres.slice(0, 6).map((g) => String(g).slice(0, 32)) : [],
    moods: Array.isArray(r.moods) ? r.moods.slice(0, 6).map((m) => String(m).slice(0, 32)) : [],
    overview: typeof r.overview === "string" ? r.overview.slice(0, 220) : undefined,
    director: typeof r.director === "string" ? r.director.slice(0, 80) : undefined,
    baseScore: Number.isFinite(Number(r.baseScore)) ? Number(r.baseScore) : 0.5,
  };
}

/**
 * Calibrated recommendation reranker powered by Gemini Decisions API (`gemini-decision-2`).
 *
 * Batches all candidate movies into a single zero-output-token Decisions API request using:
 * - `score` rubric questions (lowest-first) for persona / Taste DNA alignment
 * - optional `noul` yes/no gate when validating strict category or seasonal accuracy
 *
 * Returns calibrated probability-weighted rerank scores without generating any text tokens.
 */
export async function POST(request: NextRequest) {
  const guard = await withLlmAuthAndLimits(request, {
    routeKey: "recs_rerank",
    maxBodyBytes: 64 * 1024,
    rpmLimit: 30,
  });
  if (!guard.ok) return guard.response;
  const rlOpts = { rateLimit: guard.rateLimit };
  const startedAt = Date.now();
  try {
    const body = parseJsonBytes(guard.rawBytes);
    if (!body || !Array.isArray(body.candidates)) {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "Missing candidates array." }, { status: 400 }),
        rlOpts
      );
    }

    const candidates = body.candidates
      .slice(0, MAX_CANDIDATES)
      .map(sanitizeCandidate)
      .filter((c): c is CandidateInput => c !== null);

    if (candidates.length === 0) {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "No valid movie candidates supplied." }, { status: 400 }),
        rlOpts
      );
    }

    const personaSummary =
      typeof body.personaSummary === "string"
        ? body.personaSummary.trim().slice(0, 600)
        : "General household viewer who enjoys acclaimed cinema across Telugu, Hindi, and English.";
    const categoryLabel =
      typeof body.categoryLabel === "string" ? body.categoryLabel.trim().slice(0, 120) : "";
    const reactionEvidence =
      typeof body.reactionEvidence === "string"
        ? body.reactionEvidence.replace(/[\r\n]+/g, " ").trim().slice(0, 1200)
        : "";
    const activeLang =
      typeof body.activeLang === "string" ? body.activeLang.trim().slice(0, 16) : "all";

    const catalogContext = candidates
      .map(
        (c, idx) =>
          `[${idx + 1}] id=${c.id} | "${c.title}" (${c.year || "?"}) | lang=${c.original_language || "?"}${c.is_dubbed ? " (Telugu Dub)" : ""} | genres=${(c.genres || []).join(", ")} | moods=${(c.moods || []).join(", ")}${c.director ? ` | dir=${c.director}` : ""}${c.overview ? ` | ${c.overview}` : ""}`
      )
      .join("\n");

    // Pin static rubric header first for Gemini implicit prefix caching.
    const inputText = [
      "Task: Evaluate candidate movies strictly against the user's verified reaction history, taste DNA, and language scope. Never reward titles that mirror disliked examples.",
      `User Persona & Taste DNA: ${personaSummary}`,
      reactionEvidence ? `Retrieved User Reactions (AUBR): ${reactionEvidence}` : "",
      `Active Language View: ${activeLang}`,
      categoryLabel ? `Target Category / Seasonal Row: ${categoryLabel}` : "",
      `Candidate Movies:\n${catalogContext}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    const cacheKey = `cache:rerank:${createHash("sha256")
      .update(
        JSON.stringify({
          personaSummary,
          reactionEvidence,
          activeLang,
          categoryLabel,
          ids: candidates.map((c) => c.id),
        })
      )
      .digest("hex")
      .slice(0, 24)}`;
    const cached = await distributedGetJson<Record<string, unknown>>(cacheKey);
    if (cached && Array.isArray(cached.ranked) && Array.isArray(cached.orderedIds)) {
      const cachedRes = NextResponse.json({
        ...cached,
        cached: true,
        latencyMs: Date.now() - startedAt,
      });
      cachedRes.headers.set("X-CineQ-LLM-Tier", "cache");
      cachedRes.headers.set("Server-Timing", `total;dur=${Math.max(0.1, Date.now() - startedAt)}`);
      return applyCorsHeaders(request, cachedRes, rlOpts);
    }

    type DecisionQuestion =
      | {
          type: "score";
          instructions: string;
          criteria: string[];
        }
      | {
          type: "noul";
          instructions: string;
        };

    const hasDislikeContext =
      personaSummary.toLowerCase().includes("avoid genres:") ||
      personaSummary.toLowerCase().includes("disliked examples:") ||
      reactionEvidence.toLowerCase().includes("user disliked/rejected:");
    const hasPositiveReactions = reactionEvidence.toLowerCase().includes("user loved/liked:");

    const questions: Record<string, DecisionQuestion> = {};
    for (const c of candidates) {
      questions[`fit_${c.id}`] = {
        type: "score",
        instructions: `How strongly does movie "${c.title}" (id=${c.id}) match the user's persona, taste DNA, and retrieved reaction history?`,
        criteria: [
          "Poor fit or mismatches user taste and tone",
          "Weak fit with minor genre overlap only",
          "Solid watchable match for the user",
          "Strong personalized match aligned with taste DNA",
          "Exceptional must-watch match tailored to this user persona",
        ],
      };
      if (hasPositiveReactions) {
        questions[`alike_${c.id}`] = {
          type: "noul",
          instructions: `Would someone who loved the movies in "User Loved/Liked" genuinely find "${c.title}" (id=${c.id}) movie-alike in tone, pacing, or storytelling craft?`,
        };
      }
      if (categoryLabel) {
        questions[`cat_${c.id}`] = {
          type: "noul",
          instructions: `Does movie "${c.title}" (id=${c.id}) accurately belong in the "${categoryLabel}" category without tonal mismatch?`,
        };
      }
      if (hasDislikeContext) {
        questions[`veto_${c.id}`] = {
          type: "noul",
          instructions: `Should movie "${c.title}" (id=${c.id}) be suppressed because its tone or theme closely mirrors the user's disliked examples or avoided genres?`,
        };
      }
    }

    const res = await withGeminiKeyFailover(
      "ranking",
      (decisionsAi) =>
        decisionsAi.decisions.create({
          model: GEMINI_DECISION_MODEL,
          input: inputText,
          questions,
        }),
      { apiVersion: "v1beta" }
    );

    const answers = (res.answers ?? {}) as Record<
      string,
      {
        type?: string;
        score?: number;
        noul?: number;
        confidence?: number;
        probabilities?: Record<string, number>;
      }
    >;

    const ranked = candidates
      .map((c) => {
        const fit = answers[`fit_${c.id}`];
        const cat = categoryLabel ? answers[`cat_${c.id}`] : undefined;

        // ScoreAnswer.score is already the probability-weighted expected 0-based score in [0, 4]
        let rubricNorm = 0.5;
        if (typeof fit?.score === "number" && Number.isFinite(fit.score)) {
          rubricNorm = Math.max(0, Math.min(1, fit.score / 4));
        } else if (fit?.probabilities && Object.keys(fit.probabilities).length > 0) {
          let expected = 0;
          let totalP = 0;
          for (const [k, p] of Object.entries(fit.probabilities)) {
            const val = Number(k);
            if (Number.isFinite(val) && Number.isFinite(p)) {
              expected += val * p;
              totalP += p;
            }
          }
          if (totalP > 0) {
            rubricNorm = Math.max(0, Math.min(1, expected / totalP / 4));
          }
        }

        const categoryFit = typeof cat?.noul === "number" ? cat.noul : 1.0;
        const alikeProb =
          hasPositiveReactions && typeof answers[`alike_${c.id}`]?.noul === "number"
            ? Math.max(0, Math.min(1, answers[`alike_${c.id}`].noul!))
            : null;
        const vetoProb =
          hasDislikeContext && typeof answers[`veto_${c.id}`]?.noul === "number"
            ? Math.max(0, Math.min(1, answers[`veto_${c.id}`].noul!))
            : 0.0;
        // Clamp client-supplied baseScore so untrusted positional priors cannot hijack Decisions reranking.
        const rawBase = typeof c.baseScore === "number" ? c.baseScore : 0.5;
        const base = Math.max(0.25, Math.min(0.75, rawBase));
        const rawCombined =
          alikeProb !== null
            ? base * 0.18 + rubricNorm * 0.52 + alikeProb * 0.18 + categoryFit * 0.12
            : base * 0.2 + rubricNorm * 0.65 + categoryFit * 0.15;
        // Soft-veto factor smoothly suppresses disliked-vibe matches without breaking list length
        const combinedScore = Number((rawCombined * (1 - 0.55 * vetoProb)).toFixed(5));

        return {
          id: c.id,
          combinedScore,
          rubricScore: fit?.score ?? null,
          rubricNorm: Number(rubricNorm.toFixed(4)),
          fitConfidence: fit?.confidence ?? null,
          categoryFit: categoryLabel ? Number(categoryFit.toFixed(4)) : null,
          alikeProb: alikeProb !== null ? Number(alikeProb.toFixed(4)) : null,
          vetoProb: hasDislikeContext ? Number(vetoProb.toFixed(4)) : null,
        };
      })
      .sort((a, b) => b.combinedScore - a.combinedScore || a.id - b.id);

    const payload = {
      model: GEMINI_DECISION_MODEL,
      ranked,
      orderedIds: ranked.map((r) => r.id),
      latencyMs: Date.now() - startedAt,
      usage: res.usage ?? null,
    };
    await distributedPutJson(cacheKey, payload, 600_000);
    const outRes = NextResponse.json(payload);
    outRes.headers.set("X-CineQ-LLM-Tier", "gemini");
    outRes.headers.set("Server-Timing", `total;dur=${Math.max(0.1, Date.now() - startedAt)}`);
    return applyCorsHeaders(request, outRes, rlOpts);
  } catch (err) {
    const formatted = formatGeminiError(err);
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: formatted.message }, { status: formatted.status }),
      rlOpts
    );
  }
}
