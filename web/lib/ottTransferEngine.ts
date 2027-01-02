/**
 * Unified Fast OTT & Profile Transfer Engine:
 * - Compact portable transfer codes (`CINEQ1:` gzipped base64url + `CINEQ0:` fallback)
 * - Excel & Letterboxd round-trip CSV exporter with CSV formula-injection protection
 * - Non-destructive Smart Merge with exact pre-merge Undo snapshot
 * - Instant local NLU parser for pasted natural-language OTT notes & sentences
 * - Grounded local NLG plain-English merge & taste recap generator
 *
 * Security boundary:
 * - Never exports passwordHash, session tokens, JWTs, or raw PII.
 * - Neutralizes Excel/Sheets formula injection (=, +, -, @, \t, \r) in CSV cells.
 * - Enforces strict numeric ID & 1–5 star rating bounds on all decoded payloads.
 */

import { importProfileJson } from "./profileStore";
import {
  applyImportedHistoryToProfile,
  parseMultiPlatformWatchHistory,
  type ImportHistoryReceipt,
  type ImportedSignalType,
  type ParsedHistoryEntry,
} from "./watchHistoryImporter";
import type {
  CustomMovieItem,
  InProgressEntry,
  Movie,
  Profile,
  ProfileData,
} from "./types";

export const TRANSFER_CODE_GZIP_PREFIX = "CINEQ1:";
export const TRANSFER_CODE_PLAIN_PREFIX = "CINEQ0:";
export const MAX_TRANSFER_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_TRANSFER_PASTE_CHARS = 256 * 1024;
export const MAX_TRANSFER_CODE_CHARS = 128 * 1024;
export const MAX_DECODED_CODE_BYTES = 1024 * 1024;
export const MAX_NLU_NOTE_CHARS = 4000;
const MAX_TRANSFER_ARRAY_ITEMS = 5000;
const MAX_TRANSFER_CUSTOM_ITEMS = 500;
const MAX_TRANSFER_IN_PROGRESS_ITEMS = 50;
const MAX_NLU_CLAUSES = 150;
const MAX_NLU_CLAUSE_CHARS = 240;

const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const catalogByIdCache = new WeakMap<Movie[], Map<number, Movie>>();

function isSafeObjectKey(key: string): boolean {
  return !FORBIDDEN_OBJECT_KEYS.has(key);
}

function getCatalogByIdMap(catalog: Movie[]): Map<number, Movie> {
  const cached = catalogByIdCache.get(catalog);
  if (cached && cached.size === catalog.length) return cached;
  const map = new Map<number, Movie>();
  for (const m of catalog) map.set(m.id, m);
  catalogByIdCache.set(catalog, map);
  return map;
}

export type TransferInputKind =
  | "transfer_code"
  | "cineq_json"
  | "ott_structured"
  | "natural_notes"
  | "empty";

export interface ParsedOttNoteEntry {
  title: string;
  year?: number | null;
  rating?: number | null;
  action: "watched" | "liked" | "disliked" | "watchlist" | "abandoned";
  ottPlatform?: string | null;
  confidence: number;
}

export interface SmartMergeStats {
  detectedFormat: string;
  matchedCount: number;
  addedWatched: number;
  addedRatings: number;
  updatedRatings: number;
  addedWatchlist: number;
  addedLikes: number;
  addedDislikes: number;
  addedAbandoned: number;
  preservedExisting: number;
  matchedTitles: string[];
  unmatchedTitles: string[];
  platforms: string[];
  topGenres: string[];
  topLanguages: string[];
  totalWatched: number;
  totalRatings: number;
  totalWatchlist: number;
}

export interface SmartMergeOutcome {
  mergedProfile: Profile;
  undoSnapshot: ProfileData;
  stats: SmartMergeStats;
}

export interface TransferNlgSummary {
  headline: string;
  summary: string;
  tasteNote: string;
  source: "local" | "gemini" | "nim";
}

export type TransferGuideTopic =
  | "move_devices"
  | "merge_rules"
  | "ott_exports"
  | "privacy_safety"
  | "csv_excel"
  | "custom";

export interface PlainGuideNlgResponse {
  title: string;
  summary: string;
  steps: string[];
  ruleTip: string;
  source: "local" | "gemini" | "nim";
}

interface CompactTransferV1 {
  v: 1;
  n?: string;
  r?: Record<string, number>;
  rt?: Record<string, number>;
  w?: number[];
  wl?: number[];
  l?: number[];
  d?: number[];
  ig?: number[];
  ab?: number[];
  ip?: Array<{ m: number; p: string; t: number }>;
  c?: CustomMovieItem[];
}

const LANG_LABELS: Record<string, string> = {
  te: "Telugu",
  hi: "Hindi",
  en: "English",
  ta: "Tamil",
  ml: "Malayalam",
  kn: "Kannada",
};

const OTT_PLATFORM_PATTERNS: Array<{ key: string; label: string; re: RegExp }> = [
  { key: "netflix", label: "Netflix", re: /(?<!\w)(?:netflix|nf)(?!\w)/i },
  { key: "prime", label: "Prime Video", re: /(?<!\w)(?:amazon\s+prime\s+video|prime\s+video|amazon\s+prime|prime)(?!\w)/i },
  { key: "jiohotstar", label: "JioHotstar", re: /(?<!\w)(?:jio\s*hotstar|disney\+?\s*hotstar|hotstar)(?!\w)/i },
  { key: "aha", label: "Aha", re: /(?<!\w)(?:aha\s+video|aha)(?!\w)/i },
  { key: "zee5", label: "ZEE5", re: /(?<!\w)(?:zee\s*5)(?!\w)/i },
  { key: "sonyliv", label: "SonyLIV", re: /(?<!\w)(?:sony\s*liv)(?!\w)/i },
  { key: "sunnxt", label: "Sun NXT", re: /(?<!\w)(?:sun\s*nxt)(?!\w)/i },
  { key: "appletv", label: "Apple TV+", re: /(?<!\w)(?:apple\s*tv\+?)(?!\w)/i },
  { key: "etvwin", label: "ETV Win", re: /(?<!\w)(?:etv\s*win)(?!\w)/i },
  { key: "mubi", label: "MUBI", re: /(?<!\w)(?:mubi)(?!\w)/i },
  { key: "youtube", label: "YouTube", re: /(?<!\w)(?:youtube|yt)(?!\w)/i },
  { key: "mxplayer", label: "MX Player", re: /(?<!\w)(?:mx\s*player)(?!\w)/i },
];

const OTT_DISPLAY_BY_KEY: Record<string, string> = Object.fromEntries(
  OTT_PLATFORM_PATTERNS.map((p) => [p.key, p.label])
);

/**
 * Deep-clones ProfileData safely so Undo snapshots can never be mutated by subsequent state edits.
 */
export function cloneProfileData(data: ProfileData): ProfileData {
  try {
    if (typeof structuredClone === "function") {
      return structuredClone(data);
    }
  } catch {
    // Fallback to JSON round-trip below
  }
  return JSON.parse(JSON.stringify(data)) as ProfileData;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(str: string): Uint8Array {
  const padded = str
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(str.length / 4) * 4, "=");
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(padded, "base64"));
  }
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function gzipCompress(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const cs = new CompressionStream("gzip");
    const writer = cs.writable.getWriter();
    await writer.write(bytes as unknown as BufferSource);
    await writer.close();
    const reader = cs.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.length;
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  } catch {
    return null;
  }
}

async function gzipDecompress(
  bytes: Uint8Array,
  maxOutputBytes: number = MAX_TRANSFER_FILE_BYTES
): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === "undefined") return null;
  if (bytes.length > maxOutputBytes) return null;
  try {
    const ds = new DecompressionStream("gzip");
    const writer = ds.writable.getWriter();
    await writer.write(bytes as unknown as BufferSource);
    await writer.close();
    const reader = ds.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.length;
        if (total > maxOutputBytes) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  } catch {
    return null;
  }
}

function buildCompactPayload(profile: Profile): CompactTransferV1 {
  const d = profile.data;
  const rtSec: Record<string, number> = {};
  for (const [k, v] of Object.entries(d.ratingTs || {})) {
    if (/^\d+$/.test(k) && Number.isFinite(v) && v > 0) {
      rtSec[k] = v > 1e11 ? Math.round(v / 1000) : Math.round(v);
    }
  }
  const payload: CompactTransferV1 = { v: 1 };
  if (profile.name?.trim()) payload.n = profile.name.trim().slice(0, 40);
  if (Object.keys(d.ratings || {}).length > 0) payload.r = d.ratings;
  if (Object.keys(rtSec).length > 0) payload.rt = rtSec;
  if ((d.watched || []).length > 0) payload.w = d.watched;
  if ((d.watchlist || []).length > 0) payload.wl = d.watchlist;
  if ((d.likes || []).length > 0) payload.l = d.likes;
  if ((d.dislikes || []).length > 0) payload.d = d.dislikes;
  if ((d.ignored || []).length > 0) payload.ig = d.ignored;
  if ((d.abandoned || []).length > 0) payload.ab = d.abandoned;
  if ((d.inProgress || []).length > 0) {
    const compactIp = (d.inProgress || [])
      .filter((e) => e && Number.isInteger(e.movie_id) && e.movie_id > 0)
      .slice(0, 30)
      .map((e) => ({
        m: e.movie_id,
        p: (e.platform || "").slice(0, 24),
        t: e.launched_at > 1e11 ? Math.round(e.launched_at / 1000) : Math.round(e.launched_at),
      }));
    if (compactIp.length > 0) payload.ip = compactIp;
  }
  if ((d.customItems || []).length > 0) payload.c = d.customItems;
  return payload;
}

/**
 * Encodes portable non-secret ProfileData into a compact copy-paste transfer code.
 * Uses gzip + base64url (`CINEQ1:`) when CompressionStream is available, with automatic `CINEQ0:` fallback.
 */
export async function encodeTransferCode(profile: Profile): Promise<string> {
  const json = JSON.stringify(buildCompactPayload(profile));
  const rawBytes = new TextEncoder().encode(json);
  const compressed = await gzipCompress(rawBytes);
  if (compressed && compressed.length < rawBytes.length) {
    return `${TRANSFER_CODE_GZIP_PREFIX}${bytesToBase64Url(compressed)}`;
  }
  return `${TRANSFER_CODE_PLAIN_PREFIX}${bytesToBase64Url(rawBytes)}`;
}

/**
 * Decodes a `CINEQ1:` or `CINEQ0:` transfer code into sanitized Partial<ProfileData>.
 */
export async function decodeTransferCode(
  rawCode: string
): Promise<{ data: Partial<ProfileData>; sourceName?: string } | null> {
  if (typeof rawCode !== "string" || rawCode.length > MAX_TRANSFER_CODE_CHARS * 2) return null;
  const compact = rawCode.replace(/\s+/g, "").trim();
  if (!compact || compact.length > MAX_TRANSFER_CODE_CHARS) return null;

  let isGzip = false;
  let body = "";
  if (compact.startsWith(TRANSFER_CODE_GZIP_PREFIX)) {
    isGzip = true;
    body = compact.slice(TRANSFER_CODE_GZIP_PREFIX.length);
  } else if (compact.startsWith(TRANSFER_CODE_PLAIN_PREFIX)) {
    isGzip = false;
    body = compact.slice(TRANSFER_CODE_PLAIN_PREFIX.length);
  } else {
    return null;
  }

  if (!body || !/^[A-Za-z0-9_-]+$/.test(body)) return null;

  try {
    const decodedBytes = base64UrlToBytes(body);
    if (decodedBytes.length > MAX_DECODED_CODE_BYTES) return null;
    const plainBytes = isGzip
      ? await gzipDecompress(decodedBytes, MAX_DECODED_CODE_BYTES)
      : decodedBytes;
    if (!plainBytes || plainBytes.length > MAX_DECODED_CODE_BYTES) return null;
    const jsonStr = new TextDecoder().decode(plainBytes);
    const parsed = JSON.parse(jsonStr) as CompactTransferV1;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.v !== 1) {
      return null;
    }

    const safeRatings: Record<string, number> = {};
    if (parsed.r && typeof parsed.r === "object" && !Array.isArray(parsed.r)) {
      let count = 0;
      for (const [k, v] of Object.entries(parsed.r)) {
        if (count >= MAX_TRANSFER_ARRAY_ITEMS) break;
        if (!isSafeObjectKey(k) || !/^\d+$/.test(k)) continue;
        const n = Number(v);
        if (Number.isFinite(n) && n >= 1 && n <= 5) {
          safeRatings[k] = Math.round(n);
          count += 1;
        }
      }
    }

    // Expand epoch-second timestamps back into milliseconds before passing through standard sanitizer
    const ratingTsMs: Record<string, number> = {};
    if (parsed.rt && typeof parsed.rt === "object" && !Array.isArray(parsed.rt)) {
      let count = 0;
      for (const [k, v] of Object.entries(parsed.rt)) {
        if (count >= MAX_TRANSFER_ARRAY_ITEMS) break;
        if (!isSafeObjectKey(k) || !/^\d+$/.test(k)) continue;
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) {
          ratingTsMs[k] = n < 1e11 ? n * 1000 : n;
          count += 1;
        }
      }
    }
    const inProgressExpanded: InProgressEntry[] = [];
    if (Array.isArray(parsed.ip)) {
      for (const entry of parsed.ip.slice(0, MAX_TRANSFER_IN_PROGRESS_ITEMS)) {
        if (!entry || typeof entry !== "object") continue;
        const movieId = Number(entry.m);
        const ts = Number(entry.t);
        if (!Number.isInteger(movieId) || movieId <= 0) continue;
        inProgressExpanded.push({
          movie_id: movieId,
          platform: typeof entry.p === "string" ? entry.p.slice(0, 24) : "",
          launched_at: Number.isFinite(ts) && ts > 0 && ts < 1e11 ? ts * 1000 : ts || Date.now(),
        });
      }
    }

    const capNumArr = (arr: unknown): number[] =>
      Array.isArray(arr) ? (arr.slice(0, MAX_TRANSFER_ARRAY_ITEMS) as number[]) : [];

    const normalized = importProfileJson(
      JSON.stringify({
        data: {
          ratings: safeRatings,
          ratingTs: ratingTsMs,
          watched: capNumArr(parsed.w),
          watchlist: capNumArr(parsed.wl),
          likes: capNumArr(parsed.l),
          dislikes: capNumArr(parsed.d),
          ignored: capNumArr(parsed.ig),
          abandoned: capNumArr(parsed.ab),
          inProgress: inProgressExpanded,
          customItems: Array.isArray(parsed.c) ? parsed.c.slice(0, MAX_TRANSFER_CUSTOM_ITEMS) : [],
        },
      })
    );
    if (!normalized) return null;
    return {
      data: normalized,
      sourceName: typeof parsed.n === "string" ? parsed.n.trim().slice(0, 40) : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Neutralizes CSV spreadsheet formula injection (=, +, -, @, \t, \r) and quotes RFC-4180 safely.
 */
export function sanitizeCsvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Exports user library as an Excel & Letterboxd round-trip compatible CSV.
 * Columns: Name,Year,Rating,Date,Status,OTT,TmdbId
 */
export function exportProfileCsv(profile: Profile, catalog: Movie[]): { csv: string; rowCount: number } {
  const catalogById = getCatalogByIdMap(catalog);
  const customById = new Map<number, CustomMovieItem>();
  for (const c of profile.data.customItems || []) customById.set(c.id, c);

  const d = profile.data;
  const likedSet = new Set(d.likes || []);
  const dislikedSet = new Set(d.dislikes || []);
  const watchedSet = new Set(d.watched || []);
  const watchlistSet = new Set(d.watchlist || []);
  const abandonedSet = new Set(d.abandoned || []);

  const allIds = new Set<number>();
  for (const k of Object.keys(d.ratings || {})) {
    const id = Number(k);
    if (Number.isInteger(id) && id > 0) allIds.add(id);
  }
  for (const id of [
    ...(d.watched || []),
    ...(d.likes || []),
    ...(d.dislikes || []),
    ...(d.watchlist || []),
    ...(d.abandoned || []),
  ]) {
    if (Number.isInteger(id) && id > 0) allIds.add(id);
  }
  for (const c of d.customItems || []) {
    if (Number.isInteger(c.id) && c.id > 0) allIds.add(c.id);
  }

  const rows: string[] = ["Name,Year,Rating,Date,Status,OTT,TmdbId"];
  const sortedIds = Array.from(allIds).sort((a, b) => {
    const ta = d.ratingTs?.[String(a)] || 0;
    const tb = d.ratingTs?.[String(b)] || 0;
    if (tb !== ta) return tb - ta;
    return a - b;
  });

  for (const id of sortedIds) {
    const mv = catalogById.get(id);
    const custom = customById.get(id);
    const title = mv?.title || custom?.title || `Movie #${id}`;
    const year = mv?.year || custom?.year || "";
    const stars = d.ratings?.[String(id)];
    const ts = d.ratingTs?.[String(id)];
    const dateStr =
      ts && Number.isFinite(ts) && ts > 0 ? new Date(ts).toISOString().slice(0, 10) : "";

    let status = "Watched";
    if (likedSet.has(id)) status = "Liked";
    else if (dislikedSet.has(id)) status = "Disliked";
    else if (watchedSet.has(id)) status = "Watched";
    else if (watchlistSet.has(id)) status = "Watchlist";
    else if (abandonedSet.has(id)) status = "Dropped";

    const primaryOtt = mv?.platforms?.[0] || mv?.actions?.[0]?.platform || "";
    rows.push(
      [
        sanitizeCsvCell(title),
        sanitizeCsvCell(year),
        sanitizeCsvCell(stars ?? ""),
        sanitizeCsvCell(dateStr),
        sanitizeCsvCell(status),
        sanitizeCsvCell(primaryOtt),
        sanitizeCsvCell(id),
      ].join(",")
    );
  }

  return { csv: rows.join("\r\n"), rowCount: sortedIds.length };
}

/**
 * Classifies pasted text or file contents so the Universal Import Zone routes cleanly.
 */
export function detectTransferInputKind(rawText: string): TransferInputKind {
  const trimmed = (rawText || "").trim();
  if (!trimmed) return "empty";

  const firstToken = trimmed.replace(/\s+/g, "");
  if (
    firstToken.startsWith(TRANSFER_CODE_GZIP_PREFIX) ||
    firstToken.startsWith(TRANSFER_CODE_PLAIN_PREFIX)
  ) {
    return "transfer_code";
  }

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const schema = typeof parsed.schema === "string" ? parsed.schema : "";
        if (schema.startsWith("home-theatre-ai-profile")) {
          return "cineq_json";
        }
        const dataObj = (
          typeof parsed.data === "object" && parsed.data && !Array.isArray(parsed.data)
            ? parsed.data
            : parsed
        ) as Record<string, unknown>;
        const looksLikeCineqBackup =
          (dataObj.ratings && typeof dataObj.ratings === "object" && !Array.isArray(dataObj.ratings)) ||
          (Array.isArray(dataObj.watched) && dataObj.watched.every((x) => typeof x === "number")) ||
          (Array.isArray(dataObj.watchlist) && dataObj.watchlist.every((x) => typeof x === "number"));
        if (looksLikeCineqBackup) {
          return "cineq_json";
        }
      }
      return "ott_structured";
    } catch {
      // Not valid JSON — fall through to text/CSV detection
    }
  }

  const firstLine = trimmed.split(/\r?\n/, 1)[0]?.toLowerCase() || "";
  const hasStructuredCsvHeader =
    firstLine.includes(",") &&
    (/\b(title|title name|content title|name)\b/.test(firstLine) &&
      /\b(date|year|rating|your rating|thumbs value|duration|start time|status|tmdbid|const)\b/.test(
        firstLine
      ));
  if (hasStructuredCsvHeader) {
    return "ott_structured";
  }

  return "natural_notes";
}

function detectOttPlatformInClause(text: string): { key: string | null; cleaned: string } {
  for (const pat of OTT_PLATFORM_PATTERNS) {
    if (pat.re.test(text)) {
      const cleaned = text
        .replace(new RegExp(`(?:\\bon\\b|\\bvia\\b|\\bfrom\\b|\\bin\\b|\\bat\\b)?\\s*${pat.re.source}`, "gi"), " ")
        .replace(/\s+/g, " ")
        .trim();
      return { key: pat.key, cleaned };
    }
  }
  return { key: null, cleaned: text };
}

/**
 * Instant, deterministic local NLU parser for pasted natural-language OTT watch notes.
 * Handles casual sentences, WhatsApp lists, ratings, sentiment verbs, watchlist requests, and Indian OTT names.
 */
export function parseNaturalOttNotesLocal(rawText: string): ParsedOttNoteEntry[] {
  const input = (rawText || "").slice(0, MAX_NLU_NOTE_CHARS).trim();
  if (!input) return [];

  // Split into individual clauses on newlines, semicolons, bullets, commas before action/new clauses, or " and <verb>"
  const rawSegments = input
    .split(/\r?\n|[;|•]+/)
    .flatMap((seg) =>
      seg.split(
        /,\s*(?=(?:i\s+)?(?:also\s+)?(?:just\s+)?(?:watched|finished|seen|saw|loved|liked|hated|disliked|dropped|abandoned|add|save|put|want\s+to\s+watch|plan\s+to\s+watch|need\s+to\s+watch|watch\s+later|watchlist|rated|gave|[A-Z0-9]))/i
      )
    )
    .flatMap((seg) =>
      seg.split(
        /\s+\band\b\s+(?=(?:i\s+)?(?:also\s+)?(?:just\s+)?(?:watched|finished|seen|saw|loved|liked|hated|disliked|dropped|abandoned|add|save|put|want\s+to\s+watch|plan\s+to\s+watch|need\s+to\s+watch|rated|gave)\b)/i
      )
    )
    .map((s) => s.replace(/^[-*•\d.)\s]+/, "").trim().slice(0, MAX_NLU_CLAUSE_CHARS))
    .filter((s) => s.length >= 2)
    .slice(0, MAX_NLU_CLAUSES);

  const out: ParsedOttNoteEntry[] = [];
  const seen = new Set<string>();

  for (const segment of rawSegments) {
    let working = segment;
    let action: ParsedOttNoteEntry["action"] | null = null;
    let rating: number | null = null;

    // 1. Extract OTT platform mention (e.g. "on Netflix", "on Prime Video", "on JioHotstar")
    const ottFound = detectOttPlatformInClause(working);
    working = ottFound.cleaned;

    // 2. Extract star rating ("5/5", "9/10", "4.5 stars", "5★", "rated 4")
    const starMatch = working.match(
      /\b(?:rated|rating|gave(?:\s+it)?|score)?\s*(\d(?:\.\d)?)\s*(?:\/\s*(5|10)|out\s+of\s+(5|10)|stars?|★)/i
    );
    if (starMatch) {
      const val = Number(starMatch[1]);
      const denom = starMatch[2] === "10" || starMatch[3] === "10" || val > 5 ? 10 : 5;
      if (Number.isFinite(val) && val > 0) {
        rating = Math.max(1, Math.min(5, Math.round(denom === 10 ? val / 2 : val)));
      }
      working = working.replace(starMatch[0], " ").trim();
    } else {
      const ratedBare = working.match(/\b(?:rated|gave\s+it)\s+([1-5])(?:\b|$)/i);
      if (ratedBare) {
        rating = Number(ratedBare[1]);
        working = working.replace(ratedBare[0], " ").trim();
      }
    }

    // 3. Detect explicit intent / sentiment
    if (
      /\b(add\b.*\b(?:to\s+)?(?:my\s+list|watchlist|watch\s*later)|save\b.*\b(?:to\s+)?(?:my\s+list|watchlist)|put\b.*\b(?:on|in)\s+(?:my\s+list|watchlist)|want\s+to\s+watch|plan\s+to\s+watch|need\s+to\s+watch|watch\s*later|watchlist|my\s+list|to\s+watch|up\s+next)\b/i.test(
        working
      )
    ) {
      action = "watchlist";
      working = working
        .replace(
          /\b(?:please\s+)?(?:add|save|put)\s+/gi,
          " "
        )
        .replace(
          /\b(?:to|on|in)\s+(?:my\s+)?(?:watchlist|watch\s*later|my\s+list|list)\b/gi,
          " "
        )
        .replace(
          /\b(?:i\s+)?(?:want\s+to\s+watch|plan\s+to\s+watch|need\s+to\s+watch|watch\s*later|watchlist|my\s+list|to\s+watch|up\s+next)\b/gi,
          " "
        );
    } else if (
      /\b(abandoned|dropped|stopped\s+watching|couldn'?t\s+finish|could\s+not\s+finish|gave\s+up\s+on)\b/i.test(
        working
      )
    ) {
      action = "abandoned";
      working = working.replace(
        /\b(?:i\s+)?(?:abandoned|dropped|stopped\s+watching|couldn'?t\s+finish|could\s+not\s+finish|gave\s+up\s+on)\b/gi,
        " "
      );
    } else if (
      /\b(hated|disliked|didn'?t\s+like|did\s+not\s+like|terrible|boring|waste\s+of\s+time|worst|thumbs\s+down|skip\s+it|bad\s+movie)\b/i.test(
        working
      )
    ) {
      action = "disliked";
      if (rating === null) rating = 2;
      working = working.replace(
        /\b(?:i\s+)?(?:really\s+)?(?:hated|disliked|didn'?t\s+like|did\s+not\s+like|thumbs\s+down|skip\s+it|bad\s+movie|was\s+(?:terrible|boring|the\s+worst|a\s+waste\s+of\s+time)|terrible|boring|waste\s+of\s+time|worst)\b/gi,
        " "
      );
    } else if (
      /\b(loved|liked|masterpiece|awesome|amazing|superb|brilliant|fantastic|favorite|favourite|must\s+watch|thumbs\s+up|enjoyed)\b/i.test(
        working
      )
    ) {
      action = "liked";
      if (rating === null) rating = 5;
      working = working.replace(
        /\b(?:i\s+)?(?:really\s+|absolutely\s+)?(?:loved|liked|enjoyed|thumbs\s+up|was\s+(?:a\s+)?(?:masterpiece|awesome|amazing|superb|brilliant|fantastic|favorite|favourite|must\s+watch)|masterpiece|awesome|amazing|superb|brilliant|fantastic|favorite|favourite|must\s+watch)\b/gi,
        " "
      );
    }

    // Strip watch verbs even if combined with liked/rating ("Watched Kalki 5/5")
    if (
      /\b(watched|finished|rewatched|re-watched|completed|binged|seen|saw)\b/i.test(working)
    ) {
      if (!action) action = "watched";
      working = working.replace(
        /\b(?:i\s+)?(?:just\s+|already\s+|recently\s+|finally\s+)?(?:watched|finished|rewatched|re-watched|completed|binged|have\s+seen|seen|saw)\b/gi,
        " "
      );
    }

    // 4. Extract release year "(2024)"
    let year: number | null = null;
    const yearMatch = working.match(/\((\d{4})\)/);
    if (yearMatch) {
      const y = Number(yearMatch[1]);
      if (y >= 1950 && y <= 2030) {
        year = y;
        working = working.replace(yearMatch[0], " ");
      }
    }

    // 5. Clean leading/trailing filler phrases & punctuation
    working = working
      .replace(
        /\b(?:yesterday|last\s+night|tonight|this\s+weekend|today|recently|already|also|too|movie|film|it\s+was|was\s+great|was\s+good|was\s+ok|was\s+okay|pretty\s+good|so\s+good|very\s+good|really\s+good)\b/gi,
        " "
      )
      .replace(/^[\s\-–:|,."'()]+|[\s\-–:|,."'()!?]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();

    if (working.length < 2 || working.length > 100) continue;
    // Skip pure filler clauses with no title left
    if (/^(?:i|me|my|the|a|an|it|this|that|and|or|on|in|to|for|with)$/i.test(working)) {
      continue;
    }

    const finalAction: ParsedOttNoteEntry["action"] =
      action || (rating !== null ? (rating >= 4 ? "liked" : rating <= 2 ? "disliked" : "watched") : "watched");

    const dedupeKey = `${working.toLowerCase()}::${finalAction}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    out.push({
      title: working,
      year,
      rating,
      action: finalAction,
      ottPlatform: ottFound.key,
      confidence: action || rating !== null || ottFound.key ? 0.85 : 0.65,
    });
  }

  return out;
}

export function convertNluNotesToHistoryEntries(
  notes: ParsedOttNoteEntry[]
): ParsedHistoryEntry[] {
  return notes
    .filter((n) => n && typeof n.title === "string" && n.title.trim().length >= 2)
    .map((n) => ({
      title: n.title.trim(),
      year: typeof n.year === "number" && n.year >= 1900 && n.year <= 2100 ? n.year : null,
      stars:
        typeof n.rating === "number" && n.rating >= 1 && n.rating <= 5
          ? Math.round(n.rating)
          : null,
      watchedAt: null,
      signal: n.action as ImportedSignalType,
      sourceFormat: "text_lines" as const,
      provider: n.ottPlatform ? `${n.ottPlatform}_note` : "nlu_notes",
    }));
}

function summarizeLibraryTaste(
  data: ProfileData,
  catalog: Movie[]
): { topGenres: string[]; topLanguages: string[]; platforms: string[] } {
  const byId = getCatalogByIdMap(catalog);

  const positiveIds = new Set<number>([
    ...(data.likes || []),
    ...Object.entries(data.ratings || {})
      .filter(([, s]) => s >= 4)
      .map(([k]) => Number(k)),
  ]);
  const fallbackIds = positiveIds.size > 0 ? positiveIds : new Set<number>([...(data.watched || []), ...(data.watchlist || [])]);

  const genreCounts = new Map<string, number>();
  const langCounts = new Map<string, number>();
  const ottCounts = new Map<string, number>();

  for (const id of fallbackIds) {
    const mv = byId.get(id);
    if (!mv) continue;
    for (const g of (mv.genres || []).slice(0, 2)) {
      genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
    }
    const langLabel = LANG_LABELS[mv.lang_code] || mv.language || mv.lang_code;
    if (langLabel) langCounts.set(langLabel, (langCounts.get(langLabel) || 0) + 1);
    const primaryOtt = mv.platforms?.[0] || mv.actions?.[0]?.platform;
    if (primaryOtt) ottCounts.set(primaryOtt, (ottCounts.get(primaryOtt) || 0) + 1);
  }

  const top = (m: Map<string, number>, n: number) =>
    Array.from(m.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([k]) => k);

  return {
    topGenres: top(genreCounts, 2),
    topLanguages: top(langCounts, 2),
    platforms: top(ottCounts, 3),
  };
}

/**
 * Non-destructive Smart Merge of Partial<ProfileData> (from Transfer Code or CineQ Backup JSON)
 * into an existing Profile, returning an exact pre-merge Undo snapshot and tabular stats.
 */
export function smartMergeProfileData(
  profile: Profile,
  incoming: Partial<ProfileData>,
  catalog: Movie[],
  detectedFormat: string = "CineQ Backup",
  nowMs: number = Date.now()
): SmartMergeOutcome {
  const undoSnapshot = cloneProfileData(profile.data);
  const byId = getCatalogByIdMap(catalog);

  const nextRatings: Record<string, number> = { ...profile.data.ratings };
  const nextRatingTs: Record<string, number> = { ...profile.data.ratingTs };
  const watchedSet = new Set<number>(profile.data.watched || []);
  const watchlistSet = new Set<number>(profile.data.watchlist || []);
  const likesSet = new Set<number>(profile.data.likes || []);
  const dislikesSet = new Set<number>(profile.data.dislikes || []);
  const ignoredSet = new Set<number>(profile.data.ignored || []);
  const abandonedSet = new Set<number>(profile.data.abandoned || []);

  let addedRatings = 0;
  let updatedRatings = 0;
  let preservedExisting = 0;
  let addedWatched = 0;
  let addedWatchlist = 0;
  let addedLikes = 0;
  let addedDislikes = 0;
  let addedAbandoned = 0;
  const touchedIds = new Set<number>();

  // 1. Merge ratings & timestamps (newer timestamp wins; existing preserved when incoming lacks newer ts)
  const incRatings = incoming.ratings || {};
  const incRatingTs = incoming.ratingTs || {};
  for (const [k, stars] of Object.entries(incRatings)) {
    if (!isSafeObjectKey(k) || !/^\d+$/.test(k)) continue;
    const id = Number(k);
    if (!Number.isInteger(id) || id <= 0 || !Number.isFinite(stars) || stars < 1 || stars > 5) {
      continue;
    }
    const existingStars = nextRatings[k];
    const existingTs = nextRatingTs[k] || 0;
    const incomingTs = incRatingTs[k] || 0;
    if (existingStars === undefined) {
      nextRatings[k] = Math.round(stars);
      nextRatingTs[k] = incomingTs || nowMs;
      addedRatings += 1;
      touchedIds.add(id);
    } else if (existingStars !== Math.round(stars) && incomingTs > existingTs) {
      nextRatings[k] = Math.round(stars);
      nextRatingTs[k] = incomingTs;
      updatedRatings += 1;
      touchedIds.add(id);
    } else {
      preservedExisting += 1;
    }
  }

  // 2. Merge watched (clears watchlist & abandoned)
  for (const id of incoming.watched || []) {
    if (!Number.isInteger(id) || id <= 0) continue;
    watchlistSet.delete(id);
    abandonedSet.delete(id);
    if (!watchedSet.has(id)) {
      watchedSet.add(id);
      addedWatched += 1;
      touchedIds.add(id);
    } else {
      preservedExisting += 1;
    }
  }

  // 3. Merge likes & dislikes (mutually exclusive)
  for (const id of incoming.likes || []) {
    if (!Number.isInteger(id) || id <= 0) continue;
    dislikesSet.delete(id);
    abandonedSet.delete(id);
    if (!likesSet.has(id)) {
      likesSet.add(id);
      addedLikes += 1;
      touchedIds.add(id);
    }
  }
  const incomingLikesSet = new Set<number>(incoming.likes || []);
  for (const id of incoming.dislikes || []) {
    if (!Number.isInteger(id) || id <= 0) continue;
    if (incomingLikesSet.has(id)) continue;
    likesSet.delete(id);
    watchlistSet.delete(id);
    if (!dislikesSet.has(id)) {
      dislikesSet.add(id);
      addedDislikes += 1;
      touchedIds.add(id);
    }
  }

  // 4. Merge watchlist (skip titles already watched or disliked)
  for (const id of incoming.watchlist || []) {
    if (!Number.isInteger(id) || id <= 0) continue;
    if (watchedSet.has(id) || dislikesSet.has(id)) continue;
    if (!watchlistSet.has(id)) {
      watchlistSet.add(id);
      addedWatchlist += 1;
      touchedIds.add(id);
    }
  }

  // 5. Merge ignored & abandoned
  for (const id of incoming.ignored || []) {
    if (Number.isInteger(id) && id > 0) ignoredSet.add(id);
  }
  for (const id of incoming.abandoned || []) {
    if (!Number.isInteger(id) || id <= 0) continue;
    if (watchedSet.has(id) || likesSet.has(id)) continue;
    if (!abandonedSet.has(id)) {
      abandonedSet.add(id);
      addedAbandoned += 1;
      touchedIds.add(id);
    }
  }

  // 6. Merge inProgress by movie_id (newest launched_at wins)
  const ipMap = new Map<number, InProgressEntry>();
  for (const entry of profile.data.inProgress || []) {
    if (entry && Number.isInteger(entry.movie_id) && entry.movie_id > 0) {
      ipMap.set(entry.movie_id, entry);
    }
  }
  for (const entry of incoming.inProgress || []) {
    if (!entry || !Number.isInteger(entry.movie_id) || entry.movie_id <= 0) continue;
    if (watchedSet.has(entry.movie_id)) continue;
    const cur = ipMap.get(entry.movie_id);
    if (!cur || entry.launched_at > cur.launched_at) {
      ipMap.set(entry.movie_id, entry);
    }
  }
  const nextInProgress = Array.from(ipMap.values()).sort((a, b) => b.launched_at - a.launched_at);

  // 7. Merge customItems by id
  const customMap = new Map<number, CustomMovieItem>();
  for (const c of profile.data.customItems || []) customMap.set(c.id, c);
  for (const c of incoming.customItems || []) {
    if (!customMap.has(c.id)) customMap.set(c.id, c);
  }

  // 8. Merge addons (string URLs)
  const addonSet = new Set<string>([...(profile.data.addons || []), ...(incoming.addons || [])]);

  const nextData: ProfileData = {
    ...profile.data,
    ratings: nextRatings,
    ratingTs: nextRatingTs,
    watched: Array.from(watchedSet),
    watchlist: Array.from(watchlistSet),
    likes: Array.from(likesSet),
    dislikes: Array.from(dislikesSet),
    ignored: Array.from(ignoredSet),
    abandoned: Array.from(abandonedSet),
    inProgress: nextInProgress,
    customItems: Array.from(customMap.values()),
    addons: Array.from(addonSet),
  };

  const matchedTitles: string[] = [];
  for (const id of touchedIds) {
    const mv = byId.get(id);
    if (mv?.title && matchedTitles.length < 8) {
      matchedTitles.push(mv.title);
    }
  }

  const taste = summarizeLibraryTaste(nextData, catalog);
  const existingCount =
    Object.keys(profile.data.ratings || {}).length +
    (profile.data.watched || []).length +
    (profile.data.watchlist || []).length;

  return {
    mergedProfile: { ...profile, data: nextData },
    undoSnapshot,
    stats: {
      detectedFormat,
      matchedCount: touchedIds.size,
      addedWatched,
      addedRatings,
      updatedRatings,
      addedWatchlist,
      addedLikes,
      addedDislikes,
      addedAbandoned,
      preservedExisting: Math.max(preservedExisting, existingCount > 0 ? Object.keys(profile.data.ratings || {}).length : 0),
      matchedTitles,
      unmatchedTitles: [],
      platforms: taste.platforms,
      topGenres: taste.topGenres,
      topLanguages: taste.topLanguages,
      totalWatched: nextData.watched.length,
      totalRatings: Object.keys(nextData.ratings).length,
      totalWatchlist: nextData.watchlist.length,
    },
  };
}

/**
 * Wraps applyImportedHistoryToProfile in the same SmartMergeOutcome + Undo snapshot contract.
 */
export function smartMergeOttHistoryEntries(
  profile: Profile,
  entries: ParsedHistoryEntry[],
  catalog: Movie[],
  detectedFormat: string = "OTT History",
  nowMs: number = Date.now()
): { outcome: SmartMergeOutcome; receipt: ImportHistoryReceipt } {
  const undoSnapshot = cloneProfileData(profile.data);
  const prevWatched = new Set(profile.data.watched || []);
  const prevWatchlist = new Set(profile.data.watchlist || []);
  const prevRatings = { ...(profile.data.ratings || {}) };
  const receipt = applyImportedHistoryToProfile(profile, entries, catalog, nowMs);

  const byId = getCatalogByIdMap(catalog);

  const touchedTitles: string[] = [];
  const nextData = receipt.profile.data;
  const candidateIds = new Set<number>([
    ...nextData.watched.filter((id) => !prevWatched.has(id)),
    ...nextData.watchlist.filter((id) => !prevWatchlist.has(id)),
    ...Object.keys(nextData.ratings)
      .filter((k) => prevRatings[k] !== nextData.ratings[k])
      .map((k) => Number(k)),
  ]);
  for (const id of candidateIds) {
    const mv = byId.get(id);
    if (mv?.title && touchedTitles.length < 8) {
      touchedTitles.push(mv.title);
    }
  }

  // Collect explicit platform labels mentioned in entries (e.g. from NLU notes or Netflix/Prime CSV)
  const mentionedPlatforms = new Set<string>();
  for (const e of entries) {
    const rawProv = (e.provider || "").replace(/_export|_note|_helper/g, "");
    if (OTT_DISPLAY_BY_KEY[rawProv]) {
      mentionedPlatforms.add(OTT_DISPLAY_BY_KEY[rawProv]);
    }
  }
  const taste = summarizeLibraryTaste(nextData, catalog);
  const combinedPlatforms = Array.from(
    new Set([...mentionedPlatforms, ...taste.platforms])
  ).slice(0, 3);

  const outcome: SmartMergeOutcome = {
    mergedProfile: receipt.profile,
    undoSnapshot,
    stats: {
      detectedFormat,
      matchedCount: receipt.matchedCount,
      addedWatched: receipt.addedWatched,
      addedRatings: receipt.addedRatings,
      updatedRatings: 0,
      addedWatchlist: receipt.addedWatchlist,
      addedLikes: receipt.addedLikes,
      addedDislikes: receipt.addedDislikes,
      addedAbandoned: receipt.addedAbandoned,
      preservedExisting: Object.keys(prevRatings).length,
      matchedTitles: touchedTitles,
      unmatchedTitles: receipt.unmatchedTitles,
      platforms: combinedPlatforms,
      topGenres: taste.topGenres,
      topLanguages: taste.topLanguages,
      totalWatched: nextData.watched.length,
      totalRatings: Object.keys(nextData.ratings).length,
      totalWatchlist: nextData.watchlist.length,
    },
  };

  return { outcome, receipt };
}

/**
 * Convenience helper to parse any structured OTT text (Netflix, Prime, JioHotstar, Apple TV+, IMDb, Letterboxd, Trakt).
 */
export function parseStructuredOttText(rawText: string): ParsedHistoryEntry[] {
  return parseMultiPlatformWatchHistory(rawText, "auto");
}

/**
 * Grounded local NLG plain-English recap generator for imports.
 * Strictly grounded in real merged counts, matched titles, and catalog genres/languages.
 */
export function buildLocalImportNlgSummary(stats: SmartMergeStats): TransferNlgSummary {
  const parts: string[] = [];
  if (stats.addedWatched > 0) parts.push(`${stats.addedWatched} watched`);
  if (stats.addedRatings + stats.updatedRatings > 0) {
    parts.push(`${stats.addedRatings + stats.updatedRatings} rated`);
  }
  if (stats.addedWatchlist > 0) parts.push(`${stats.addedWatchlist} watchlist`);
  if (stats.addedLikes > 0 && stats.addedWatched === 0) parts.push(`${stats.addedLikes} liked`);
  if (stats.addedDislikes > 0) parts.push(`${stats.addedDislikes} disliked`);
  if (stats.addedAbandoned > 0) parts.push(`${stats.addedAbandoned} dropped`);

  const titlePreview =
    stats.matchedTitles.length > 0
      ? ` including ${stats.matchedTitles.slice(0, 3).join(", ")}`
      : "";

  const headline =
    parts.length > 0
      ? `Smart Merged from ${stats.detectedFormat}`
      : `Checked ${stats.detectedFormat} · Already up to date`;

  let summary: string;
  if (parts.length > 0) {
    const preservedClause =
      stats.preservedExisting > 0
        ? ` while keeping your ${stats.preservedExisting} existing ratings intact`
        : "";
    summary = `Merged ${parts.join(", ")} from ${stats.detectedFormat}${titlePreview}${preservedClause}.`;
  } else if (stats.matchedCount > 0) {
    summary = `All ${stats.matchedCount} matched titles from ${stats.detectedFormat} were already saved in your library, so nothing was duplicated.`;
  } else {
    summary = `Parsed ${stats.detectedFormat}, but no new catalog matches were added.`;
  }

  const langPart = stats.topLanguages.length > 0 ? stats.topLanguages.join(" & ") : "";
  const genrePart = stats.topGenres.length > 0 ? stats.topGenres.join(" and ") : "";
  const ottPart = stats.platforms.length > 0 ? ` across ${stats.platforms.slice(0, 2).join(" & ")}` : "";

  let tasteNote = `Your library now tracks ${stats.totalWatched} watched, ${stats.totalRatings} rated, and ${stats.totalWatchlist} watchlist titles.`;
  if (langPart || genrePart) {
    const focus = [langPart, genrePart].filter(Boolean).join(" ");
    tasteNote = `Your taste profile now leans toward ${focus} cinema${ottPart}, with ${stats.totalRatings} ratings and ${stats.totalWatchlist} watchlist picks ready for recommendations.`;
  }

  return {
    headline,
    summary,
    tasteNote,
    source: "local",
  };
}

/**
 * Grounded local NLG plain-English recap generator for exports.
 */
export function buildLocalExportNlgSummary(
  profile: Profile,
  catalog: Movie[],
  method: "code" | "json" | "csv",
  detailMetric: string
): TransferNlgSummary {
  const d = profile.data;
  const watchedCount = (d.watched || []).length;
  const ratingsCount = Object.keys(d.ratings || {}).length;
  const watchlistCount = (d.watchlist || []).length;
  const taste = summarizeLibraryTaste(d, catalog);

  const methodLabel =
    method === "code"
      ? "compact transfer code"
      : method === "csv"
        ? "Excel & Letterboxd CSV"
        : "CineQ JSON backup";

  const headline =
    method === "code"
      ? `Transfer Code Copied · ${detailMetric}`
      : method === "csv"
        ? `CSV Exported · ${detailMetric}`
        : `JSON Backup Downloaded · ${detailMetric}`;

  const summary = `Packaged ${watchedCount} watched movies, ${ratingsCount} ratings, and ${watchlistCount} watchlist titles into a portable ${methodLabel} with zero passwords or tokens included.`;

  const focus = [taste.topLanguages.join(" & "), taste.topGenres.join(" and ")]
    .filter(Boolean)
    .join(" ");
  const tasteNote = focus
    ? `Snapshot highlights your ${focus} taste${taste.platforms.length > 0 ? ` on ${taste.platforms.slice(0, 2).join(" & ")}` : ""} and is ready to Smart Merge on any phone, desktop, or TV.`
    : "Ready to paste or drop into CineQ on any phone, desktop, or Smart TV browser.";

  return {
    headline,
    summary,
    tasteNote,
    source: "local",
  };
}

/**
 * Instant, jargon-free plain-English NLG explainer for procedures and rules.
 * Grounded strictly in CineQ's real transfer, Smart Merge, OTT export, and privacy behavior.
 */
export function buildPlainGuideNlg(
  topic: TransferGuideTopic,
  question?: string
): PlainGuideNlgResponse {
  const q = (question || "").trim().toLowerCase();

  let resolvedTopic: TransferGuideTopic = topic;
  if (topic === "custom" && q) {
    if (/\b(undo|revert|mistake|erase|overwrite|delete|duplicate|merge|keep|existing|conflict|rating)\b/.test(q)) {
      resolvedTopic = "merge_rules";
    } else if (/\b(netflix|prime|amazon|hotstar|jiohotstar|apple|imdb|trakt|export\s+from|download\s+from|history\s+file)\b/.test(q)) {
      resolvedTopic = "ott_exports";
    } else if (/\b(safe|secure|privacy|private|password|token|account|guest|share|hack|leak)\b/.test(q)) {
      resolvedTopic = "privacy_safety";
    } else if (/\b(csv|excel|spreadsheet|sheet|letterboxd|column)\b/.test(q)) {
      resolvedTopic = "csv_excel";
    } else if (/\b(phone|tv|laptop|device|transfer|move|copy|code|qr|sync|backup)\b/.test(q)) {
      resolvedTopic = "move_devices";
    }
  }

  switch (resolvedTopic) {
    case "move_devices":
      return {
        title: "Move your movies to another phone, laptop, or TV",
        summary: "You can copy your whole movie list in one short code and paste it on another device in seconds.",
        steps: [
          "On this device, tap Copy Transfer Code to copy a short code with your watched movies, ratings, and watchlist.",
          "Send that code to your other phone or computer (or save a JSON backup file if you prefer a file).",
          "Open CineQ on the new device, go to Library & Backup, and tap Paste & Import or Smart Merge.",
        ],
        ruleTip: "Rule: Your transfer code never includes your password or login session, so it is safe to copy and paste.",
        source: "local",
      };

    case "merge_rules":
      return {
        title: "How Smart Merge keeps your ratings safe",
        summary: "Importing never wipes out your library — it combines new movies with what you already saved, and you can undo anytime right after.",
        steps: [
          "Existing ratings stay protected unless the file you import has a newer rating date for that same movie.",
          "Movies you already watched are never duplicated, and watched movies are automatically cleared from your Watchlist.",
          "If something looks off after importing, tap Undo Import in the green banner to jump straight back to how things were before.",
        ],
        ruleTip: "Rule: Dropping several files at once counts as one merge, so a single Undo Import reverses all of them together.",
        source: "local",
      };

    case "ott_exports":
      return {
        title: "Bring in your Netflix, Prime, or Hotstar history",
        summary: "Drop any watch history file you downloaded, or simply type what you watched in everyday English.",
        steps: [
          "From Netflix, go to Account -> Viewing Activity -> Download all to save a CSV file, then drop it into the box above.",
          "For Prime Video, JioHotstar, Apple TV+, IMDb, or Letterboxd, drop their CSV or JSON export files directly into the drop zone.",
          "No file handy? Just type a quick note like 'Watched Kalki 5/5 on Prime, add Lucky Baskhar to my list' and tap Smart Merge.",
        ],
        ruleTip: "Rule: You can drop up to 6 files at once (up to 5 MB each) and CineQ automatically recognizes each format.",
        source: "local",
      };

    case "privacy_safety":
      return {
        title: "How your privacy and passwords stay protected",
        summary: "Exports only pack your movie tastes — never your passwords, private logins, or personal details.",
        steps: [
          "Transfer codes, JSON backups, and CSV spreadsheets contain only movie IDs, titles, ratings, and lists.",
          "When you paste everyday movie notes, only those notes are read to pull out movie titles and star ratings.",
          "Files are checked for safe size and clean formatting before anything is added to your library.",
        ],
        ruleTip: "Rule: You can even export and import as a Guest without creating an account or signing in.",
        source: "local",
      };

    case "csv_excel":
      return {
        title: "Open your library in Excel, Sheets, or Letterboxd",
        summary: "Download CSV creates a clean spreadsheet that opens safely in Excel or Google Sheets and imports right back into CineQ or Letterboxd.",
        steps: [
          "Tap Download CSV to save a spreadsheet with Title, Year, Star Rating, Date, Status, and OTT app.",
          "Open it in Excel or Google Sheets to sort, print, or share your movie log, or upload it to Letterboxd.",
          "Whenever you want to bring that CSV back into CineQ, just drop it into the import box above.",
        ],
        ruleTip: "Rule: Spreadsheet cells are cleaned automatically so tricky movie titles can never run unwanted Excel formulas.",
        source: "local",
      };

    default:
      return {
        title: "3 simple ways to move or update your movies",
        summary: "Pick whichever feels easiest: copy a short transfer code, drop OTT export files, or type what you watched in plain English.",
        steps: [
          "Copy Transfer Code moves your library between devices in two taps.",
          "Drop JSON or CSV files from CineQ, Netflix, Prime, JioHotstar, IMDb, or Letterboxd to merge them automatically.",
          "Type normal sentences about movies you watched or want to watch, then tap Smart Merge — with 1-click Undo if you change your mind.",
        ],
        ruleTip: "Rule: Smart Merge always keeps your existing ratings safe and never creates duplicate movies.",
        source: "local",
      };
  }
}
