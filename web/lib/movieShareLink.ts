import { isSafeHttpsUrl } from "@/lib/ottPlatforms";
import type { Movie } from "@/lib/types";

export interface SharedMovieRecommendation {
  v: 1;
  id: number;
  mt: "movie" | "tv";
  from: string;
  title: string;
  year: string;
  release_date?: string;
  score?: string;
  runtime?: number | null;
  lang_code: string;
  language?: string;
  genres: string[];
  moods: string[];
  platforms: string[];
  ott_access?: string;
  is_dub?: boolean;
  dub_lang?: string;
  is_family_safe?: boolean;
  director?: string;
  cast?: string;
  overview?: string;
  poster_url?: string;
  backdrop_url?: string;
  trailer_url?: string;
  why?: string;
  fan_consensus?: string;
}

const MAX_INT32 = 2_147_483_647;

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001F\u007F]/g, " ").trim().replace(/\s+/g, " ").slice(0, maxLen);
}

function sanitizeStringList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const clean = sanitizeText(item, maxLen);
    if (clean && !out.includes(clean)) {
      out.push(clean);
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

function sanitizeUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return isSafeHttpsUrl(trimmed) ? trimmed.slice(0, 500) : undefined;
}

function sanitizeTmdbImageUrl(value: unknown): string | undefined {
  const safe = sanitizeUrl(value);
  if (!safe) return undefined;
  return safe.startsWith("https://image.tmdb.org/t/p/") ? safe : undefined;
}

function toBase64Url(input: string): string {
  if (typeof globalThis.btoa === "function" && typeof TextEncoder !== "undefined") {
    const bytes = new TextEncoder().encode(input);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    return globalThis.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  return Buffer.from(input, "utf-8").toString("base64url");
}

function fromBase64Url(token: string): string {
  const clean = token.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  if (typeof globalThis.atob === "function" && typeof TextDecoder !== "undefined") {
    const binary = globalThis.atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
  return Buffer.from(padded, "base64").toString("utf-8");
}

export function buildSharedMoviePayload(
  movie: Movie,
  senderName?: string | null
): SharedMovieRecommendation {
  const from = sanitizeText(senderName || "", 60) || "A friend";
  const runtimeNum =
    typeof movie.runtime === "number" && Number.isFinite(movie.runtime) && movie.runtime > 0
      ? Math.round(movie.runtime)
      : null;

  return {
    v: 1,
    id: Math.trunc(movie.id),
    mt: movie.media_type === "tv" ? "tv" : "movie",
    from,
    title: sanitizeText(movie.title, 160),
    year: sanitizeText(String(movie.year || ""), 8),
    ...(movie.release_date ? { release_date: sanitizeText(movie.release_date, 20) } : {}),
    ...(movie.score ? { score: sanitizeText(movie.score, 20) } : {}),
    ...(runtimeNum !== null ? { runtime: runtimeNum } : {}),
    lang_code: sanitizeText(movie.lang_code || "te", 12).toLowerCase() || "te",
    ...(movie.language ? { language: sanitizeText(movie.language, 40) } : {}),
    genres: sanitizeStringList(movie.genres, 6, 36),
    moods: sanitizeStringList(movie.moods, 4, 36),
    platforms: sanitizeStringList(movie.platforms, 4, 40),
    ...(movie.ott_access ? { ott_access: sanitizeText(movie.ott_access, 40) } : {}),
    ...(movie.is_dub || movie.is_dubbed ? { is_dub: true } : {}),
    ...(movie.dub_lang ? { dub_lang: sanitizeText(movie.dub_lang, 24) } : {}),
    ...(movie.is_family_safe ? { is_family_safe: true } : {}),
    ...(movie.director ? { director: sanitizeText(movie.director, 100) } : {}),
    ...(movie.cast ? { cast: sanitizeText(movie.cast, 180) } : {}),
    ...(movie.overview ? { overview: sanitizeText(movie.overview, 420) } : {}),
    ...(sanitizeUrl(movie.poster_url) ? { poster_url: sanitizeUrl(movie.poster_url) } : {}),
    ...(sanitizeUrl(movie.backdrop_url) ? { backdrop_url: sanitizeUrl(movie.backdrop_url) } : {}),
    ...(sanitizeUrl(movie.trailer_url) ? { trailer_url: sanitizeUrl(movie.trailer_url) } : {}),
    ...(movie.why ? { why: sanitizeText(movie.why, 200) } : {}),
    ...(movie.fan_consensus ? { fan_consensus: sanitizeText(movie.fan_consensus, 200) } : {}),
  };
}

export function buildMovieShareUrl(
  movie: Movie,
  senderName: string | null | undefined,
  baseAppUrl: string
): string {
  const payload = buildSharedMoviePayload(movie, senderName);
  const encoded = toBase64Url(JSON.stringify(payload));
  const cleanBase = baseAppUrl.trim().replace(/[?#].*$/, "").replace(/\/?$/, "/");
  return `${cleanBase}?rec=${encoded}`;
}

export function buildMovieShareMessage(movie: Movie, senderName?: string | null): string {
  const sender = sanitizeText(senderName || "", 60) || "A friend";
  const year = sanitizeText(String(movie.year || ""), 8);
  const yearLabel = year ? ` (${year})` : "";
  const kind = movie.media_type === "tv" ? "series" : "movie";
  const metaParts: string[] = [];
  if (movie.score) metaParts.push(`★ ${sanitizeText(movie.score, 20)}`);
  if (movie.lang_code) metaParts.push(movie.lang_code.toUpperCase());
  if (movie.platforms?.length) metaParts.push(movie.platforms.slice(0, 2).join(", "));
  const metaSuffix = metaParts.length > 0 ? ` · ${metaParts.join(" · ")}` : "";
  return `${sender} shared ${kind} "${sanitizeText(movie.title, 120)}"${yearLabel} for your taste${metaSuffix}. Open it on CineQ to add it to your Watchlist!`;
}

export function parseMovieShareFromSearch(search: string): SharedMovieRecommendation | null {
  if (!search || typeof search !== "string") return null;
  let token = "";
  try {
    const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
    token = (params.get("rec") || "").trim();
  } catch {
    return null;
  }
  if (!token || token.length > 8192) return null;
  try {
    const raw = JSON.parse(fromBase64Url(token)) as Record<string, unknown>;
    if (!raw || typeof raw !== "object") return null;
    const id = Number(raw.id);
    if (!Number.isInteger(id) || id <= 0 || id > MAX_INT32) return null;
    const title = sanitizeText(raw.title, 160);
    if (!title) return null;

    const runtimeRaw = Number(raw.runtime);
    const runtime =
      Number.isFinite(runtimeRaw) && runtimeRaw > 0 && runtimeRaw <= 2000
        ? Math.round(runtimeRaw)
        : undefined;

    return {
      v: 1,
      id,
      mt: raw.mt === "tv" ? "tv" : "movie",
      from: sanitizeText(raw.from, 60) || "A friend",
      title,
      year: sanitizeText(raw.year, 8),
      ...(sanitizeText(raw.release_date, 20) ? { release_date: sanitizeText(raw.release_date, 20) } : {}),
      ...(sanitizeText(raw.score, 20) ? { score: sanitizeText(raw.score, 20) } : {}),
      ...(runtime !== undefined ? { runtime } : {}),
      lang_code: sanitizeText(raw.lang_code, 12).toLowerCase() || "te",
      ...(sanitizeText(raw.language, 40) ? { language: sanitizeText(raw.language, 40) } : {}),
      genres: sanitizeStringList(raw.genres, 6, 36),
      moods: sanitizeStringList(raw.moods, 4, 36),
      platforms: sanitizeStringList(raw.platforms, 4, 40),
      ...(sanitizeText(raw.ott_access, 40) ? { ott_access: sanitizeText(raw.ott_access, 40) } : {}),
      ...(raw.is_dub === true ? { is_dub: true } : {}),
      ...(sanitizeText(raw.dub_lang, 24) ? { dub_lang: sanitizeText(raw.dub_lang, 24) } : {}),
      ...(raw.is_family_safe === true ? { is_family_safe: true } : {}),
      ...(sanitizeText(raw.director, 100) ? { director: sanitizeText(raw.director, 100) } : {}),
      ...(sanitizeText(raw.cast, 180) ? { cast: sanitizeText(raw.cast, 180) } : {}),
      ...(sanitizeText(raw.overview, 420) ? { overview: sanitizeText(raw.overview, 420) } : {}),
      ...(sanitizeTmdbImageUrl(raw.poster_url) ? { poster_url: sanitizeTmdbImageUrl(raw.poster_url) } : {}),
      ...(sanitizeTmdbImageUrl(raw.backdrop_url) ? { backdrop_url: sanitizeTmdbImageUrl(raw.backdrop_url) } : {}),
      ...(sanitizeUrl(raw.trailer_url) ? { trailer_url: sanitizeUrl(raw.trailer_url) } : {}),
      ...(sanitizeText(raw.why, 200) ? { why: sanitizeText(raw.why, 200) } : {}),
      ...(sanitizeText(raw.fan_consensus, 200) ? { fan_consensus: sanitizeText(raw.fan_consensus, 200) } : {}),
    };
  } catch {
    return null;
  }
}

export function hydrateRecommendedMovie(
  rec: SharedMovieRecommendation,
  catalog: Movie[]
): { movie: Movie; isExternal: boolean } {
  const existing = catalog.find((m) => m.id === rec.id);
  if (existing) {
    return { movie: existing, isExternal: false };
  }
  const numericScore = rec.score ? parseFloat(rec.score.replace(/[^0-9.]/g, "")) : 0;
  const movie: Movie = {
    id: rec.id,
    title: rec.title,
    year: rec.year || "",
    release_date: rec.release_date,
    is_released: true,
    score: rec.score || "",
    score_num: Number.isFinite(numericScore) ? numericScore : undefined,
    bayesian_quality: Number.isFinite(numericScore) ? Math.min(1, numericScore / 10) : 0.65,
    runtime: rec.runtime ?? null,
    lang_code: rec.lang_code || "te",
    language: rec.language,
    media_type: rec.mt,
    genres: rec.genres,
    moods: rec.moods,
    categories: rec.genres,
    platforms: rec.platforms,
    ott_access: rec.ott_access,
    is_dub: rec.is_dub,
    is_dubbed: rec.is_dub,
    dub_lang: rec.dub_lang,
    is_family_safe: rec.is_family_safe,
    director: rec.director,
    cast: rec.cast,
    overview: rec.overview,
    why: rec.why || `Shared by ${rec.from} for your taste`,
    fan_consensus: rec.fan_consensus,
    poster_url: rec.poster_url,
    backdrop_url: rec.backdrop_url,
    trailer_url: rec.trailer_url,
    actions: [],
    social: {},
    classifier: {},
  };
  return { movie, isExternal: true };
}
