/**
 * Server-side Movie Hybrid RAG (Neon pgvector halfvec(768) + Postgres GIN FTS + Reciprocal Rank Fusion)
 * used by the social share resolver to identify movies from scene descriptions, dialogue quotes,
 * character names, actor pairs, and caption clues — even when no explicit movie title appears.
 *
 * Mirrors `backend/services/hybrid_rag.py` RRF math (`k = 60`, `dense_weight = 1.15`, `lexical_weight = 0.85`)
 * directly in TypeScript over `@neondatabase/serverless` so Vercel serverless routes execute Hybrid RAG
 * in <40ms without a separate Python hop.
 */

import { neon } from "@neondatabase/serverless";
import { hasAnyGeminiKey, withGeminiKeyFailover } from "./geminiServer";
import type { SqlRunner } from "./distributedStore";

export const HYBRID_RAG_RRF_K = 60;
export const HYBRID_RAG_MIN_YEAR = 2000;
export const HYBRID_RAG_EMBED_DIM = 768;

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "with",
  "and",
  "or",
  "for",
  "in",
  "on",
  "of",
  "to",
  "me",
  "like",
  "this",
  "that",
  "from",
  "movie",
  "film",
  "scene",
  "clip",
  "edit",
  "reel",
  "video",
  "what",
  "which",
  "name",
]);

export interface HybridRagMovieHit {
  tmdbId: number;
  title: string;
  year: string;
  originalLanguage: string;
  rrfScore: number;
  denseScore: number;
  lexicalScore: number;
  actorMatch: boolean;
  reason: string;
}

export interface HybridRagRetrieveParams {
  queryText: string;
  actors?: string[];
  language?: string;
  /** Optional strict catalog language isolation matching backend/services/hybrid_rag.py. */
  langScope?: "all" | "te" | "hi" | "en";
  /** Optional watched/disliked TMDB IDs excluded at retrieval time. */
  excludedIds?: number[];
  poolSize?: number;
  topK?: number;
  /** Inject custom SQL runner for unit tests; pass `null` to explicitly disable Neon. */
  sqlRunner?: SqlRunner | null;
  /** Inject custom embedding generator for unit tests; pass `null` to skip dense embeddings. */
  embedFn?: ((text: string) => Promise<number[] | null>) | null;
}

let cachedDbUrl = "";
let cachedSql: SqlRunner | null = null;

function getDefaultNeonRunner(): SqlRunner | null {
  const dbUrl = (process.env.DATABASE_URL || "").trim();
  if (!dbUrl || !/^postgres(?:ql)?:\/\//i.test(dbUrl)) return null;
  if (cachedSql && cachedDbUrl === dbUrl) return cachedSql;
  const sql = neon(dbUrl);
  cachedDbUrl = dbUrl;
  cachedSql = async (query: string, params: unknown[] = []) => {
    const rows = await sql.query(query, params);
    return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
  };
  return cachedSql;
}

/**
 * Converts natural-language scene/dialogue/actor clues into a safe Postgres OR-joined tsquery.
 * Strictly strips punctuation/operators so untrusted social text can never break `to_tsquery`.
 */
export function buildSafeOrTsquery(queryText: string): string {
  const rawTokens = String(queryText || "").match(/[a-zA-Z0-9\u0900-\u0D7F]+/g) || [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const tok of rawTokens) {
    const lower = tok.toLowerCase();
    if (lower.length < 2 || STOP_WORDS.has(lower)) continue;
    if (seen.has(lower)) continue;
    seen.add(lower);
    clean.push(lower);
    if (clean.length >= 14) break;
  }
  return clean.join(" | ");
}

/**
 * Reciprocal Rank Fusion over dense vector and lexical FTS candidate rankings.
 * Score(d) = denseWeight / (k + rank_dense(d)) + lexicalWeight / (k + rank_lexical(d))
 */
export function reciprocalRankFusion(
  denseIds: number[],
  lexicalIds: number[],
  options?: { k?: number; denseWeight?: number; lexicalWeight?: number }
): Array<{ tmdbId: number; rrfScore: number }> {
  const k = options?.k ?? HYBRID_RAG_RRF_K;
  const denseWeight = options?.denseWeight ?? 1.15;
  const lexicalWeight = options?.lexicalWeight ?? 0.85;
  if (k <= 0) throw new Error("RRF constant k must be positive.");

  const scores = new Map<number, number>();
  denseIds.forEach((rawId, idx) => {
    const id = Number(rawId);
    if (!Number.isFinite(id) || id <= 0) return;
    scores.set(id, (scores.get(id) ?? 0) + denseWeight / (k + idx + 1));
  });
  lexicalIds.forEach((rawId, idx) => {
    const id = Number(rawId);
    if (!Number.isFinite(id) || id <= 0) return;
    scores.set(id, (scores.get(id) ?? 0) + lexicalWeight / (k + idx + 1));
  });

  return Array.from(scores.entries())
    .map(([tmdbId, rrfScore]) => ({ tmdbId, rrfScore: Number(rrfScore.toFixed(6)) }))
    .sort((a, b) => b.rrfScore - a.rrfScore || a.tmdbId - b.tmdbId);
}

export function toNormalizedHalfvecLiteral(vec: number[]): string | null {
  if (!Array.isArray(vec) || vec.length !== HYBRID_RAG_EMBED_DIM) return null;
  let normSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = Number(vec[i]);
    if (!Number.isFinite(v)) return null;
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  if (norm <= 1e-12) return null;
  const parts = new Array<string>(vec.length);
  for (let i = 0; i < vec.length; i += 1) {
    parts[i] = (Number(vec[i]) / norm).toFixed(6);
  }
  return `[${parts.join(",")}]`;
}

const EMBED_CACHE_MAX = 128;
const EMBED_CACHE_TTL_MS = 15 * 60 * 1000;
const EMBED_TIMEOUT_MS = 3500;
const embedCache = new Map<string, { vec: number[]; expiresAt: number }>();
let embedConsecutiveFailures = 0;
let embedCircuitOpenUntil = 0;

/**
 * Computes a 768-d embedding matching `public.catalog_embeddings` (`halfvec(768)`).
 * Uses bounded LRU semantic query cache + timeout/circuit-breaker degrading cleanly to FTS.
 */
export async function embedClueForHybridRag(queryText: string): Promise<number[] | null> {
  const clean = String(queryText || "").trim().slice(0, 600);
  if (clean.length < 4 || !hasAnyGeminiKey()) return null;

  const cacheKey = clean.toLowerCase();
  const now = Date.now();
  const cached = embedCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    embedCache.delete(cacheKey);
    embedCache.set(cacheKey, cached);
    return cached.vec;
  }
  if (embedCircuitOpenUntil > now) {
    return null;
  }

  const models = ["gemini-embedding-001", "gemini-embedding-2"];
  for (const model of models) {
    try {
      const work = withGeminiKeyFailover("ranking", async (ai) => {
        const res = await ai.models.embedContent({
          model,
          contents: clean,
          config: { outputDimensionality: HYBRID_RAG_EMBED_DIM },
        });
        const values = res.embeddings?.[0]?.values;
        return Array.isArray(values) && values.length === HYBRID_RAG_EMBED_DIM ? values : null;
      });
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<null>((resolve) => {
        timeoutId = setTimeout(() => resolve(null), EMBED_TIMEOUT_MS);
      });
      const vec = await Promise.race([work, timeoutPromise]).finally(() => {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
      });
      if (vec) {
        embedConsecutiveFailures = 0;
        embedCircuitOpenUntil = 0;
        if (embedCache.size >= EMBED_CACHE_MAX) {
          const oldest = embedCache.keys().next().value;
          if (oldest !== undefined) embedCache.delete(oldest);
        }
        embedCache.set(cacheKey, { vec, expiresAt: now + EMBED_CACHE_TTL_MS });
        return vec;
      }
    } catch {
      // Try next embedding model or degrade cleanly to lexical FTS
    }
  }
  embedConsecutiveFailures += 1;
  if (embedConsecutiveFailures >= 3) {
    embedCircuitOpenUntil = Date.now() + 45_000;
  }
  return null;
}

/**
 * Runs dual-branch Neon Hybrid RAG (pgvector halfvec(768) + GIN FTS) fused with RRF
 * to retrieve candidate movies matching a clip's dialogue, scene description, plot, or cast clues.
 */
export async function retrieveMoviesViaHybridRag(
  params: HybridRagRetrieveParams
): Promise<HybridRagMovieHit[]> {
  const runner = params.sqlRunner === undefined ? getDefaultNeonRunner() : params.sqlRunner;
  if (!runner) return [];

  const cleanActors = (params.actors || [])
    .map((a) => String(a || "").trim())
    .filter((a) => a.length >= 3)
    .slice(0, 4);

  const enrichedQuery = [params.queryText, ...cleanActors].filter(Boolean).join(" ").trim();
  if (enrichedQuery.length < 3) return [];

  const poolSize = Math.max(5, Math.min(40, params.poolSize ?? 24));
  const topK = Math.max(1, Math.min(10, params.topK ?? 5));
  const orTsquery = buildSafeOrTsquery(enrichedQuery);
  const excl = Array.from(
    new Set((params.excludedIds || []).map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0))
  );

  // Build parameterized language & exclusion clauses (strict parity with backend/services/hybrid_rag.py)
  const buildFilterSql = (startIdx: number): { clause: string; extraParams: unknown[] } => {
    const parts: string[] = [
      "AND COALESCE(lower(m.metadata->>'is_released') NOT IN ('false', '0', 'no'), true)",
    ];
    const extraParams: unknown[] = [];
    let idx = startIdx;
    if (params.langScope === "te") {
      parts.push("AND (m.lang_code = 'te' OR (m.is_dubbed = true AND 'te' = ANY(m.audio_languages)))");
    } else if (params.langScope === "hi" || params.langScope === "en") {
      parts.push(`AND m.lang_code = $${idx} AND COALESCE(m.is_dubbed, false) = false`);
      extraParams.push(params.langScope);
      idx += 1;
    } else if (params.langScope === "all") {
      parts.push("AND COALESCE(m.is_dubbed, false) = false");
    }
    if (excl.length > 0) {
      parts.push(`AND NOT (m.tmdb_id = ANY($${idx}::int[]))`);
      extraParams.push(excl);
    }
    return { clause: parts.join("\n          "), extraParams };
  };

  const embedPromise =
    params.embedFn === null
      ? Promise.resolve<number[] | null>(null)
      : (params.embedFn ?? embedClueForHybridRag)(enrichedQuery).catch(() => null);

  const denseIds: number[] = [];
  const denseScores = new Map<number, number>();
  const lexicalIds: number[] = [];
  const lexicalScores = new Map<number, number>();

  const lexFilter = buildFilterSql(4);
  const lexicalPromise = orTsquery
    ? runner(
        `
        SELECT m.tmdb_id, ts_rank_cd(m.search_tsv, to_tsquery('simple', $1))::float8 AS lex_score
        FROM public.catalog_movies m
        WHERE m.year >= $2
          ${lexFilter.clause}
          AND m.search_tsv @@ to_tsquery('simple', $1)
        ORDER BY lex_score DESC, m.vote_average DESC
        LIMIT $3
        `,
        [orTsquery, HYBRID_RAG_MIN_YEAR, poolSize, ...lexFilter.extraParams]
      ).catch(() => [])
    : Promise.resolve([]);

  const [embedding, lexicalRows] = await Promise.all([embedPromise, lexicalPromise]);

  for (const row of lexicalRows) {
    const mid = Number(row.tmdb_id);
    if (Number.isFinite(mid) && mid > 0) {
      lexicalIds.push(mid);
      lexicalScores.set(mid, Number(row.lex_score) || 0);
    }
  }

  const vecLiteral = embedding ? toNormalizedHalfvecLiteral(embedding) : null;
  if (vecLiteral) {
    const denseFilter = buildFilterSql(4);
    const denseRows = await runner(
      `
      SELECT m.tmdb_id, (1.0 - (e.embedding <=> $1::halfvec))::float8 AS cos_sim
      FROM public.catalog_embeddings e
      JOIN public.catalog_movies m ON m.tmdb_id = e.tmdb_id
      WHERE m.year >= $2
        ${denseFilter.clause}
      ORDER BY e.embedding <=> $1::halfvec ASC
      LIMIT $3
      `,
      [vecLiteral, HYBRID_RAG_MIN_YEAR, poolSize, ...denseFilter.extraParams]
    ).catch(() => []);

    for (const row of denseRows) {
      const mid = Number(row.tmdb_id);
      if (Number.isFinite(mid) && mid > 0) {
        denseIds.push(mid);
        denseScores.set(mid, Number(row.cos_sim) || 0);
      }
    }
  }

  // Adaptive query-length RRF weighting (mirrors backend/services/hybrid_rag.py)
  const tokenCount = orTsquery ? orTsquery.split("|").filter((t) => t.trim().length > 0).length : 0;
  const rrfWeights =
    tokenCount >= 5
      ? { denseWeight: 1.25, lexicalWeight: 0.75 }
      : tokenCount >= 1 && tokenCount <= 3
        ? { denseWeight: 1.0, lexicalWeight: 1.05 }
        : { denseWeight: 1.15, lexicalWeight: 0.85 };

  const fused = reciprocalRankFusion(denseIds, lexicalIds, rrfWeights).slice(0, topK * 2);
  if (fused.length === 0) return [];

  const candidateIds = fused.map((f) => f.tmdbId);
  const metaRows = await runner(
    `
    SELECT m.tmdb_id, m.title, m.year, m.original_language, m.lang_code,
           COALESCE(m.metadata->>'cast', '') AS cast_text,
           COALESCE(NULLIF(m.director, ''), m.metadata->>'director', '') AS director_text
    FROM public.catalog_movies m
    WHERE m.tmdb_id = ANY($1::int[])
    `,
    [candidateIds]
  ).catch(() => []);

  const metaById = new Map<number, Record<string, unknown>>();
  for (const row of metaRows) {
    const mid = Number(row.tmdb_id);
    if (Number.isFinite(mid) && mid > 0) metaById.set(mid, row);
  }

  const hits: HybridRagMovieHit[] = [];
  for (const { tmdbId, rrfScore } of fused) {
    const meta = metaById.get(tmdbId);
    if (!meta || !meta.title) continue;

    const peopleHay = `${String(meta.cast_text || "")} ${String(meta.director_text || "")}`.toLowerCase();
    const matchedActors = cleanActors.filter((a) => peopleHay.includes(a.toLowerCase()));
    const actorMatch = matchedActors.length > 0;
    const denseScore = Number((denseScores.get(tmdbId) ?? 0).toFixed(4));
    const lexicalScore = Number((lexicalScores.get(tmdbId) ?? 0).toFixed(4));
    const boostedRrf = Number((rrfScore + (actorMatch ? 0.008 * matchedActors.length : 0)).toFixed(6));

    const parts: string[] = [];
    if (denseScore > 0 && lexicalScore > 0) parts.push("Hybrid RAG (semantic + lexical)");
    else if (denseScore > 0) parts.push("Hybrid RAG (semantic scene match)");
    else parts.push("Hybrid RAG (lexical clue match)");
    if (actorMatch) parts.push(`cast: ${matchedActors.slice(0, 2).join(", ")}`);

    hits.push({
      tmdbId,
      title: String(meta.title).trim(),
      year: meta.year ? String(meta.year) : "",
      originalLanguage: String(meta.original_language || meta.lang_code || ""),
      rrfScore: boostedRrf,
      denseScore,
      lexicalScore,
      actorMatch,
      reason: parts.join(" · "),
    });
  }

  return hits
    .sort((a, b) => b.rrfScore - a.rrfScore || b.denseScore - a.denseScore)
    .slice(0, topK);
}
