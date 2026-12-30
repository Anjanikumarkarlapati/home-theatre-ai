/**
 * Server-side Visual Still Index (Neon pgvector halfvec(768) via `gemini-embedding-2`)
 * + Low-Light Thumbnail Inspection & Optional Pixel Restoration (in-memory only, zero disk persistence).
 *
 * Powers reverse-frame movie identification for dark, heavily cropped, or spam-captioned
 * Instagram Reels, X/Threads clips, and user-uploaded screenshots without bypassing any login wall.
 */

import { neon } from "@neondatabase/serverless";
import { hasAnyGeminiKey, withGeminiKeyFailover } from "./geminiServer";
import type { SqlRunner } from "./distributedStore";
import {
  HYBRID_RAG_EMBED_DIM,
  HYBRID_RAG_MIN_YEAR,
  toNormalizedHalfvecLiteral,
} from "./movieHybridRag";

export const VISUAL_EMBED_MODEL = "gemini-embedding-2";
export const VISUAL_EMBED_DIM = HYBRID_RAG_EMBED_DIM;

export interface VisualStillHit {
  tmdbId: number;
  title: string;
  year: string;
  originalLanguage: string;
  similarity: number;
  assetKind: string;
  reason: string;
}

export interface ThumbnailEnhancementVariant {
  label: "restored_low_light" | "deoccluded_crop";
  imageBase64: string;
  mimeType: string;
}

export interface ThumbnailEnhancementResult {
  width: number | null;
  height: number | null;
  bytesPerPixel: number | null;
  isLikelyLowLight: boolean;
  variants: ThumbnailEnhancementVariant[];
  inspectionNote: string;
}

export type ImageEmbedFn = (params: {
  imageBase64: string;
  mimeType: string;
}) => Promise<number[] | null>;

export type SharpLikeFactory = (input: Buffer) => {
  metadata: () => Promise<{ width?: number; height?: number }>;
  stats: () => Promise<{ channels?: Array<{ mean?: number }> }>;
  gamma: (val?: number) => unknown;
  modulate: (opts: { brightness?: number; saturation?: number }) => unknown;
  linear: (a?: number, b?: number) => unknown;
  extract: (region: { left: number; top: number; width: number; height: number }) => unknown;
  jpeg: (opts?: { quality?: number }) => { toBuffer: () => Promise<Buffer> };
};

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
 * Pure-JS JPEG/PNG dimension inspector (zero native dependencies, safe on untrusted buffers).
 */
export function probeImageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (!bytes || bytes.byteLength < 24) return null;

  // PNG signature: 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at offsets 16..23
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width > 0 && height > 0 && width <= 16000 && height <= 16000) {
      return { width, height };
    }
    return null;
  }

  // JPEG SOF0/SOF1/SOF2 marker scan
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.byteLength) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const segLen = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (segLen < 2) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (offset + 9 <= bytes.byteLength) {
          const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
          const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
          if (width > 0 && height > 0 && width <= 16000 && height <= 16000) {
            return { width, height };
          }
        }
        break;
      }
      offset += 2 + segLen;
    }
  }

  return null;
}

/**
 * Inspects a thumbnail in memory for dark/low-light compression characteristics and,
 * when an image processor (e.g. optional `sharp` in Node) is available, creates:
 *   1. `restored_low_light`: gamma + exposure lifted variant for dark Reel covers.
 *   2. `deoccluded_crop`: upper-third / lower-third unobstructed strip avoiding center play overlays.
 * Zero bytes are ever written to disk.
 */
export async function enhanceThumbnailForVision(
  imageBytes: Uint8Array,
  mimeType: string,
  options?: {
    sharpFactory?: SharpLikeFactory | null;
  }
): Promise<ThumbnailEnhancementResult> {
  const dims = probeImageDimensions(imageBytes);
  const pixelCount = dims ? dims.width * dims.height : 0;
  const bytesPerPixel = pixelCount > 0 ? Number((imageBytes.byteLength / pixelCount).toFixed(4)) : null;

  // Highly compressed/dark JPEG frames typically fall under ~0.045 bytes/pixel due to flat dark blocks.
  let isLikelyLowLight =
    bytesPerPixel !== null && mimeType.includes("jpeg") && bytesPerPixel < 0.045;
  const variants: ThumbnailEnhancementVariant[] = [];

  const processor = options?.sharpFactory ?? null;
  if (processor && imageBytes.byteLength >= 100) {
    try {
      const buf = Buffer.from(imageBytes);
      const stats = await processor(buf).stats();
      const means = (stats.channels || [])
        .slice(0, 3)
        .map((c) => Number(c.mean ?? 128))
        .filter((n) => Number.isFinite(n));
      const meanLuma = means.length > 0 ? means.reduce((a, b) => a + b, 0) / means.length : 128;
      if (meanLuma < 72) {
        isLikelyLowLight = true;
      }

      if (isLikelyLowLight) {
        const lifted = await (
          processor(buf).gamma(2.2) as ReturnType<SharpLikeFactory>
        )
          .modulate({ brightness: 1.42, saturation: 1.12 });
        const liftedBuf = await (lifted as ReturnType<SharpLikeFactory>)
          .jpeg({ quality: 86 })
          .toBuffer();
        if (liftedBuf.byteLength >= 100) {
          variants.push({
            label: "restored_low_light",
            imageBase64: liftedBuf.toString("base64"),
            mimeType: "image/jpeg",
          });
        }
      }

      const meta = await processor(buf).metadata();
      const w = meta.width ?? dims?.width ?? 0;
      const h = meta.height ?? dims?.height ?? 0;
      if (w >= 240 && h >= 240) {
        // Upper 42% crop removes Instagram/TikTok center play icon and bottom caption bar
        const cropH = Math.max(96, Math.floor(h * 0.44));
        const extracted = processor(buf).extract({
          left: 0,
          top: Math.floor(h * 0.06),
          width: w,
          height: Math.min(cropH, h - Math.floor(h * 0.06)),
        }) as ReturnType<SharpLikeFactory>;
        const cropBuf = await extracted.jpeg({ quality: 85 }).toBuffer();
        if (cropBuf.byteLength >= 100) {
          variants.push({
            label: "deoccluded_crop",
            imageBase64: cropBuf.toString("base64"),
            mimeType: "image/jpeg",
          });
        }
      }
    } catch {
      // Never fail resolution if optional image enhancement fails
    }
  }

  const notes: string[] = [];
  if (isLikelyLowLight) {
    notes.push(
      "Frame appears low-light/dark — inspect shadowed silhouettes, hairlines, costumes, burned-in subtitles, and top/bottom corners carefully without guessing."
    );
  }
  if (variants.length > 0) {
    notes.push(`Enhanced views attached: ${variants.map((v) => v.label).join(", ")}.`);
  }

  return {
    width: dims?.width ?? null,
    height: dims?.height ?? null,
    bytesPerPixel,
    isLikelyLowLight,
    variants,
    inspectionNote: notes.join(" "),
  };
}

/**
 * Embeds an image (cover frame, screenshot, or clip keyframe) into 768-d `gemini-embedding-2` space
 * matching `public.catalog_visual_embeddings`.
 */
export async function embedImageWithGemini(params: {
  imageBase64: string;
  mimeType: string;
}): Promise<number[] | null> {
  if (!params.imageBase64 || !hasAnyGeminiKey()) return null;
  const cleanB64 = params.imageBase64.replace(/^data:image\/[^;]+;base64,/i, "").replace(/\s+/g, "");
  if (cleanB64.length < 32) return null;

  try {
    const vec = await withGeminiKeyFailover("ranking", async (ai) => {
      const res = await ai.models.embedContent({
        model: VISUAL_EMBED_MODEL,
        contents: [
          {
            role: "user",
            parts: [
              {
                inlineData: {
                  mimeType: params.mimeType || "image/jpeg",
                  data: cleanB64,
                },
              },
            ],
          },
        ],
        config: { outputDimensionality: VISUAL_EMBED_DIM },
      });
      const values = res.embeddings?.[0]?.values;
      return Array.isArray(values) && values.length === VISUAL_EMBED_DIM ? values : null;
    });
    return vec;
  } catch {
    return null;
  }
}

/**
 * Queries Neon `public.catalog_visual_embeddings` via exact cosine scan over `halfvec(768)`,
 * aggregating by `MAX(similarity)` per `tmdb_id` and enforcing `year >= 2000`.
 * Gracefully degrades to `[]` if Neon or the visual table is unavailable.
 */
export async function searchNeonVisualStills(params: {
  imageBase64?: string;
  mimeType?: string;
  embedding?: number[] | null;
  topK?: number;
  minSimilarity?: number;
  sqlRunner?: SqlRunner | null;
  imageEmbedFn?: ImageEmbedFn | null;
}): Promise<VisualStillHit[]> {
  const runner = params.sqlRunner === undefined ? getDefaultNeonRunner() : params.sqlRunner;
  if (!runner) return [];

  let embedding = params.embedding ?? null;
  if (!embedding && params.imageBase64 && params.imageEmbedFn !== null) {
    const embedFn = params.imageEmbedFn ?? embedImageWithGemini;
    embedding = await embedFn({
      imageBase64: params.imageBase64,
      mimeType: params.mimeType || "image/jpeg",
    }).catch(() => null);
  }
  if (!embedding) return [];

  const vecLiteral = toNormalizedHalfvecLiteral(embedding);
  if (!vecLiteral) return [];

  const topK = Math.max(1, Math.min(8, params.topK ?? 4));
  const minSimilarity = Math.max(0.4, Math.min(0.95, params.minSimilarity ?? 0.62));

  const rows = await runner(
    `
    WITH scored AS (
      SELECT
        cve.tmdb_id,
        cve.asset_kind,
        (1.0 - (cve.embedding <=> $1::halfvec))::float8 AS cos_sim
      FROM public.catalog_visual_embeddings cve
      WHERE cve.model_version = $2
    ),
    best_per_movie AS (
      SELECT DISTINCT ON (s.tmdb_id)
        s.tmdb_id,
        s.asset_kind,
        s.cos_sim
      FROM scored s
      WHERE s.cos_sim >= $3
      ORDER BY s.tmdb_id, s.cos_sim DESC
    )
    SELECT
      b.tmdb_id,
      b.asset_kind,
      b.cos_sim,
      m.title,
      m.year,
      COALESCE(m.original_language, m.lang_code, '') AS original_language
    FROM best_per_movie b
    JOIN public.catalog_movies m ON m.tmdb_id = b.tmdb_id
    WHERE m.year >= $4
      AND COALESCE(lower(m.metadata->>'is_released') NOT IN ('false', '0', 'no'), true)
    ORDER BY b.cos_sim DESC, m.vote_average DESC
    LIMIT $5
    `,
    [vecLiteral, VISUAL_EMBED_MODEL, minSimilarity, HYBRID_RAG_MIN_YEAR, topK]
  ).catch(() => []);

  const hits: VisualStillHit[] = [];
  for (const row of rows) {
    const tmdbId = Number(row.tmdb_id);
    const title = String(row.title || "").trim();
    const sim = Number(row.cos_sim || 0);
    if (!Number.isFinite(tmdbId) || tmdbId <= 0 || !title || !Number.isFinite(sim)) continue;
    const assetKind = String(row.asset_kind || "backdrop");
    hits.push({
      tmdbId,
      title,
      year: row.year ? String(row.year) : "",
      originalLanguage: String(row.original_language || ""),
      similarity: Number(sim.toFixed(4)),
      assetKind,
      reason: `Visual still vector match (${assetKind}, ${Math.round(sim * 100)}%)`,
    });
  }

  return hits;
}
