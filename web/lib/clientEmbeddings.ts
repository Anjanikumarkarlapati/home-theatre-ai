/**
 * Lightweight client-side int8 quantized embedding engine for CineQ.
 *
 * Lazily fetches `/data/embeddings-index.json` + `/data/embeddings.bin` once per session
 * and runs sub-2ms cosine similarity lookups entirely in the browser (works offline &
 * on GitHub Pages Smart TV without needing a live Neon round-trip).
 */

import { withBasePath } from "./apiClient";

export interface ClientEmbeddingStore {
  dims: number;
  count: number;
  ids: number[];
  idToRow: Map<number, number>;
  data: Int8Array;
}

interface EmbeddingIndexMeta {
  dims?: number;
  count?: number;
  ids?: number[];
}

const INV_SCALE_SQ = 1 / (127 * 127);

let cachedStore: ClientEmbeddingStore | null = null;
let inflightLoad: Promise<ClientEmbeddingStore | null> | null = null;

export function buildClientEmbeddingStore(
  ids: number[],
  dims: number,
  data: Int8Array
): ClientEmbeddingStore | null {
  if (!Array.isArray(ids) || dims <= 0 || ids.length === 0) return null;
  if (data.length < ids.length * dims) return null;
  const idToRow = new Map<number, number>();
  for (let i = 0; i < ids.length; i++) {
    idToRow.set(ids[i], i);
  }
  return { dims, count: ids.length, ids, idToRow, data };
}

export async function loadClientEmbeddings(
  signal?: AbortSignal
): Promise<ClientEmbeddingStore | null> {
  if (cachedStore) return cachedStore;
  if (typeof window === "undefined" || typeof fetch !== "function") return null;
  if (!inflightLoad) {
    inflightLoad = (async () => {
      try {
        const [idxRes, binRes] = await Promise.all([
          fetch(withBasePath("/data/embeddings-index.json"), { signal }),
          fetch(withBasePath("/data/embeddings.bin"), { signal }),
        ]);
        if (!idxRes.ok || !binRes.ok) return null;
        const meta = (await idxRes.json()) as EmbeddingIndexMeta;
        const buf = await binRes.arrayBuffer();
        const dims = Number(meta.dims || 0);
        const ids = Array.isArray(meta.ids) ? meta.ids.map(Number) : [];
        const store = buildClientEmbeddingStore(ids, dims, new Int8Array(buf));
        if (store) cachedStore = store;
        return store;
      } catch {
        return null;
      } finally {
        inflightLoad = null;
      }
    })();
  }
  return inflightLoad;
}

/**
 * Compute normalized [0, 1] semantic similarity boosts for an anchor movie against
 * all embedded catalog titles (or a specified subset).
 */
export function computeAnchorSemanticBoosts(
  store: ClientEmbeddingStore | null,
  anchorId: number,
  minCosine: number = 0.25
): Record<number, number> {
  if (!store) return {};
  const anchorRow = store.idToRow.get(anchorId);
  if (anchorRow === undefined) return {};
  const { dims, count, ids, data } = store;
  const aOff = anchorRow * dims;
  const out: Record<number, number> = {};

  for (let r = 0; r < count; r++) {
    if (r === anchorRow) continue;
    const cOff = r * dims;
    let dot = 0;
    for (let d = 0; d < dims; d++) {
      dot += data[aOff + d] * data[cOff + d];
    }
    const cos = dot * INV_SCALE_SQ;
    if (cos >= minCosine) {
      // Map [minCosine..1.0] -> [0..1] smoothly, clamped to [0, 1]
      const norm = Math.max(0, Math.min(1, (cos - minCosine) / (1 - minCosine)));
      out[ids[r]] = Math.round(norm * 1000) / 1000;
    }
  }
  return out;
}

/**
 * Compute normalized [0, 1] semantic affinity boosts from a user's weighted positive
 * anchors (and optional negative counter-anchors) for personalized "Custom Made For You" feeds.
 */
export function computeUserCentroidSemanticBoosts(
  store: ClientEmbeddingStore | null,
  positiveAnchors: Array<{ id: number; weight: number }>,
  negativeIds?: Set<number>,
  minScore: number = 0.2
): Record<number, number> {
  if (!store || positiveAnchors.length === 0) return {};
  const { dims, count, ids, idToRow, data } = store;
  const centroid = new Float32Array(dims);
  let usedPos = 0;

  for (const { id, weight } of positiveAnchors) {
    if (weight <= 0) continue;
    const row = idToRow.get(id);
    if (row === undefined) continue;
    const off = row * dims;
    for (let d = 0; d < dims; d++) {
      centroid[d] += (data[off + d] / 127) * weight;
    }
    usedPos++;
  }
  if (usedPos === 0) return {};

  if (negativeIds && negativeIds.size > 0) {
    const negScale = 0.25 / Math.min(4, negativeIds.size);
    let negCount = 0;
    for (const nid of negativeIds) {
      if (negCount >= 4) break;
      const row = idToRow.get(nid);
      if (row === undefined) continue;
      const off = row * dims;
      for (let d = 0; d < dims; d++) {
        centroid[d] -= (data[off + d] / 127) * negScale;
      }
      negCount++;
    }
  }

  let normSq = 0;
  for (let d = 0; d < dims; d++) normSq += centroid[d] * centroid[d];
  if (normSq <= 1e-8) return {};
  const invNorm = 1 / (Math.sqrt(normSq) * 127);

  const out: Record<number, number> = {};
  for (let r = 0; r < count; r++) {
    const mid = ids[r];
    if (negativeIds?.has(mid)) continue;
    const off = r * dims;
    let dot = 0;
    for (let d = 0; d < dims; d++) {
      dot += centroid[d] * data[off + d];
    }
    const cos = dot * invNorm;
    if (cos >= minScore) {
      const norm = Math.max(0, Math.min(1, (cos - minScore) / (1 - minScore)));
      out[mid] = Math.round(norm * 1000) / 1000;
    }
  }
  return out;
}

export function resetClientEmbeddingsCacheForTests(): void {
  cachedStore = null;
  inflightLoad = null;
}
