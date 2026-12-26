/**
 * Canonical OTT platform registry, brand color metadata, alias normalization,
 * and safe deep-link / web-fallback URL resolver for all Indian & global streaming services.
 */

import type { Movie, MovieAction } from "./types";

export type OttPlatformKey =
  | "netflix"
  | "prime"
  | "jiohotstar"
  | "aha"
  | "zee5"
  | "sonyliv"
  | "sunnxt"
  | "appletv"
  | "lionsgate"
  | "mubi"
  | "vimovies"
  | "etvwin"
  | "youtube"
  | "other";

export type KnownOttKey = Exclude<OttPlatformKey, "other">;

export interface OttPlatformMeta {
  key: KnownOttKey;
  displayName: string;
  shortLabel: string;
  brandColor: string;
  brandBg: string;
  androidPackage?: string;
  aliases: string[];
  searchUrl: (query: string) => string;
}

export interface ResolvedOttAction {
  key: OttPlatformKey;
  platform: string;
  shortLabel: string;
  package?: string;
  tv_url?: string;
  launch_url: string;
  is_direct: boolean;
  access?: string;
  brandColor: string;
}

export function formatAccessType(access?: string): string | null {
  const value = (access || "").trim().toLowerCase().replace(/[\s_-]+/g, " ");
  if (!value) return null;
  const labels: string[] = [];
  if (/free.*ads|ads.*free|ad supported/.test(value)) labels.push("Free with ads");
  else if (/free/.test(value)) labels.push("Free");
  if (/included|subscription|stream/.test(value)) labels.push("Subscription");
  if (/rent/.test(value)) labels.push("Rent");
  if (/buy|purchase/.test(value)) labels.push("Buy");
  if (/live/.test(value)) labels.push("Live");
  return labels.length ? labels.join(" · ") : null;
}

export function getOttActionLabel(action: Pick<ResolvedOttAction, "is_direct" | "shortLabel">): string {
  return action.is_direct ? `Open ${action.shortLabel}` : `Search ${action.shortLabel}`;
}

const enc = (q: string) => encodeURIComponent(q.trim());

export const OTT_PLATFORMS: Record<Exclude<OttPlatformKey, "other">, OttPlatformMeta> = {
  netflix: {
    key: "netflix",
    displayName: "Netflix",
    shortLabel: "Netflix",
    brandColor: "#E50914",
    brandBg: "#210709",
    androidPackage: "com.netflix.ninja",
    aliases: ["netflix"],
    searchUrl: (q) => `https://www.netflix.com/search?q=${enc(q)}`,
  },
  prime: {
    key: "prime",
    displayName: "Amazon Prime Video",
    shortLabel: "Prime Video",
    brandColor: "#00A8E1",
    brandBg: "#061C26",
    androidPackage: "com.amazon.amazonvideo.livingroom",
    aliases: ["amazon prime video", "prime video", "amazon prime", "prime"],
    searchUrl: (q) => `https://www.primevideo.com/search/ref=atv_nb_sr?phrase=${enc(q)}`,
  },
  jiohotstar: {
    key: "jiohotstar",
    displayName: "JioHotstar",
    shortLabel: "JioHotstar",
    brandColor: "#2684FF",
    brandBg: "#0A1A30",
    androidPackage: "in.startv.hotstar",
    aliases: ["jiohotstar", "hotstar", "disney+ hotstar", "disney hotstar", "jiocinema"],
    searchUrl: (q) => `https://www.hotstar.com/in/explore?search_query=${enc(q)}`,
  },
  aha: {
    key: "aha",
    displayName: "aha",
    shortLabel: "aha",
    brandColor: "#FF6B00",
    brandBg: "#291405",
    androidPackage: "ahaflix.tv",
    aliases: ["aha", "aha video", "aha telugu"],
    searchUrl: (q) => `https://www.aha.video/search?q=${enc(q)}`,
  },
  zee5: {
    key: "zee5",
    displayName: "ZEE5",
    shortLabel: "ZEE5",
    brandColor: "#A855F7",
    brandBg: "#1F1130",
    androidPackage: "com.graymatrix.did",
    aliases: ["zee5", "zee 5"],
    searchUrl: (q) => `https://www.zee5.com/search?q=${enc(q)}`,
  },
  sonyliv: {
    key: "sonyliv",
    displayName: "SonyLIV",
    shortLabel: "SonyLIV",
    brandColor: "#38BDF8",
    brandBg: "#0A202E",
    androidPackage: "com.sonyliv",
    aliases: ["sonyliv", "sony liv"],
    searchUrl: (q) => `https://www.sonyliv.com/search?q=${enc(q)}`,
  },
  sunnxt: {
    key: "sunnxt",
    displayName: "Sun NXT",
    shortLabel: "Sun NXT",
    brandColor: "#F5A623",
    brandBg: "#291C07",
    androidPackage: "com.suntv.sunnxt",
    aliases: ["sun nxt", "sunnxt"],
    searchUrl: (q) => `https://www.sunnxt.com/search?q=${enc(q)}`,
  },
  appletv: {
    key: "appletv",
    displayName: "Apple TV",
    shortLabel: "Apple TV",
    brandColor: "#F0EBE1",
    brandBg: "#1E1D1B",
    androidPackage: "com.apple.atve.androidtv.appletv",
    aliases: ["apple tv", "apple tv+", "appletv"],
    searchUrl: (q) => `https://tv.apple.com/in/search?term=${enc(q)}`,
  },
  lionsgate: {
    key: "lionsgate",
    displayName: "Lionsgate Play",
    shortLabel: "Lionsgate",
    brandColor: "#E8B923",
    brandBg: "#241D07",
    androidPackage: "com.lionsgateplay.videoapp",
    aliases: ["lionsgate play", "lionsgate"],
    searchUrl: (q) => `https://lionsgateplay.com/en/search?q=${enc(q)}`,
  },
  mubi: {
    key: "mubi",
    displayName: "MUBI",
    shortLabel: "MUBI",
    brandColor: "#3B82F6",
    brandBg: "#0A1733",
    androidPackage: "com.mubi",
    aliases: ["mubi"],
    searchUrl: (q) => `https://mubi.com/en/search?query=${enc(q)}`,
  },
  vimovies: {
    key: "vimovies",
    displayName: "Vi Movies & TV",
    shortLabel: "Vi Movies",
    brandColor: "#EE2737",
    brandBg: "#26090D",
    androidPackage: "com.vodafone.vodafoneplay",
    aliases: ["vi movies & tv", "vi movies", "vi"],
    searchUrl: (q) => `https://moviesandtv.myvi.in/search?q=${enc(q)}`,
  },
  etvwin: {
    key: "etvwin",
    displayName: "ETV Win",
    shortLabel: "ETV Win",
    brandColor: "#EF4444",
    brandBg: "#260B0B",
    androidPackage: "com.etvwin.android",
    aliases: ["etv win", "etvwin"],
    searchUrl: (q) => `https://www.etvwin.com/search?q=${enc(q)}`,
  },
  youtube: {
    key: "youtube",
    displayName: "YouTube",
    shortLabel: "YouTube",
    brandColor: "#FF2E2E",
    brandBg: "#290808",
    androidPackage: "com.google.android.youtube.tv",
    aliases: ["youtube", "youtube movies", "trailer"],
    searchUrl: (q) => `https://www.youtube.com/results?search_query=${enc(q)}`,
  },
};

export const FILTER_PLATFORMS: string[] = [
  "ALL",
  "Netflix",
  "Prime Video",
  "JioHotstar",
  "aha",
  "ZEE5",
  "SonyLIV",
  "Sun NXT",
  "Apple TV",
  "YouTube",
];

const ALIAS_INDEX = new Map<string, Exclude<OttPlatformKey, "other">>();
for (const meta of Object.values(OTT_PLATFORMS)) {
  ALIAS_INDEX.set(meta.key, meta.key);
  ALIAS_INDEX.set(meta.displayName.toLowerCase(), meta.key);
  ALIAS_INDEX.set(meta.shortLabel.toLowerCase(), meta.key);
  for (const alias of meta.aliases) {
    ALIAS_INDEX.set(alias.toLowerCase(), meta.key);
  }
}

export function normalizeOttKey(name: string | undefined | null): OttPlatformKey {
  if (!name) return "other";
  const cleaned = name.trim().toLowerCase();
  if (!cleaned) return "other";
  const exact = ALIAS_INDEX.get(cleaned);
  if (exact) return exact;
  if (cleaned.includes("prime") || /\bamazon\b/.test(cleaned)) return "prime";
  if (cleaned.includes("netflix")) return "netflix";
  if (cleaned.includes("hotstar") || cleaned.includes("jiocinema")) return "jiohotstar";
  if (cleaned.includes("zee5") || cleaned.includes("zee 5")) return "zee5";
  if (cleaned.includes("sony")) return "sonyliv";
  if (cleaned.includes("sun nxt") || cleaned.includes("sunnxt")) return "sunnxt";
  if (cleaned.includes("apple")) return "appletv";
  if (cleaned.includes("lionsgate")) return "lionsgate";
  if (cleaned.includes("mubi")) return "mubi";
  if (cleaned.includes("etv")) return "etvwin";
  if (cleaned.includes("youtube")) return "youtube";
  if (/\baha\b/.test(cleaned)) return "aha";
  if (cleaned.includes("vi movies")) return "vimovies";
  return "other";
}

export function getOttMeta(name: string | undefined | null): OttPlatformMeta | null {
  const key = normalizeOttKey(name);
  if (key === "other") return null;
  return OTT_PLATFORMS[key];
}

/**
 * Matches a movie's platforms list against the selected platform filter using canonical keys,
 * so "Prime Video" matches "Amazon Prime Video", "Hotstar" matches "JioHotstar", etc.
 */
export function matchPlatformFilter(moviePlatforms: string[], activePlatform: string): boolean {
  if (!activePlatform || activePlatform === "ALL") return true;
  const targetKey = normalizeOttKey(activePlatform);
  const targetLower = activePlatform.trim().toLowerCase();
  return moviePlatforms.some((p) => {
    if (p.trim().toLowerCase() === targetLower) return true;
    const key = normalizeOttKey(p);
    return targetKey !== "other" && key === targetKey;
  });
}

const ALLOWED_TV_SCHEMES = new Set([
  "https:",
  "hotstar:",
  "sunnxt:",
  "netflix:",
  "primevideo:",
  "zee5:",
  "sonyliv:",
  "aha:",
  "etvwin:",
  "lionsgateplay:",
  "mubi:",
  "appletv:",
  "vnd.youtube:",
]);

export function isSafeHttpsUrl(url: string | undefined | null): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function isSafeTvDeepLink(url: string | undefined | null): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_TV_SCHEMES.has(parsed.protocol)) return false;
    if (parsed.protocol === "https:" && (parsed.username || parsed.password)) return false;
    return true;
  } catch {
    return false;
  }
}

export function buildFallbackOttUrl(platform: string, title: string, year?: string): string {
  const meta = getOttMeta(platform);
  const cleanTitle = title.trim();
  // Streaming OTT search bars perform best with the bare movie title (including year breaks matches).
  if (meta && meta.key !== "youtube") return meta.searchUrl(cleanTitle);
  const q = year ? `${cleanTitle} ${year}` : cleanTitle;
  if (meta) return meta.searchUrl(q);
  return `https://www.google.com/search?q=${enc(`${q} watch online ${platform}`)}`;
}

export function resolveTrailerUrl(movie: Movie): string {
  if (isSafeHttpsUrl(movie.trailer_url)) {
    return movie.trailer_url.trim();
  }
  const langLabel =
    movie.lang_code === "te" ? "Telugu" : movie.lang_code === "hi" ? "Hindi" : "Official";
  return OTT_PLATFORMS.youtube.searchUrl(`${movie.title} ${movie.year} ${langLabel} trailer`);
}

/**
 * Resolves all playable OTT actions for a movie:
 * - Preserves direct `movie.actions` with validated `https://` URLs and Android TV packages/deep links.
 * - Synthesizes safe fallback search URLs for any listed platform missing from `movie.actions`.
 * - Deduplicates by canonical OTT platform key.
 */
export interface ExternalFallbackAction {
  url: string;
  label: string;
  providerName: string;
  langCode: "en" | "hi";
}

const DEFAULT_EXTERNAL_FALLBACK_BASE = "https://yuppow.app";

/**
 * External fallback stream link strictly gated to:
 * - Laptops, Desktops, Tablets & Phones ONLY (`isTv === false`)
 * - English (`en`) & Hindi (`hi`) movies ONLY (never Telugu or regional languages)
 * - Unavailable on Indian OTT OR user explicitly indicates no subscription to the OTT.
 */
export function resolveExternalFallbackAction(opts: {
  movie: Movie;
  availableInIndia: boolean;
  isTv: boolean;
  userLacksOttAccess?: boolean;
}): ExternalFallbackAction | null {
  if (opts.isTv) return null;
  const orig = String(opts.movie.original_language || opts.movie.lang_code || "")
    .trim()
    .toLowerCase();
  if (orig !== "en" && orig !== "hi") return null;
  if (opts.availableInIndia && !opts.userLacksOttAccess) return null;

  const rawBase = (
    process.env.NEXT_PUBLIC_EXTERNAL_FALLBACK_BASE_URL || DEFAULT_EXTERNAL_FALLBACK_BASE
  )
    .trim()
    .replace(/\/+$/, "");
  const safeBase = isSafeHttpsUrl(rawBase) ? rawBase : DEFAULT_EXTERNAL_FALLBACK_BASE;
  const q = `${opts.movie.title || ""} ${opts.movie.year || ""}`.trim();
  const url = `${safeBase}/?s=${encodeURIComponent(q)}&lang=${orig}`;
  if (!isSafeHttpsUrl(url)) return null;

  return {
    url,
    label: `Find "${opts.movie.title}" on Yuppow`,
    providerName: "Yuppow",
    langCode: orig,
  };
}

export function resolveMovieOttActions(movie: Movie): ResolvedOttAction[] {
  const seen = new Set<string>();
  const resolved: ResolvedOttAction[] = [];

  const pushAction = (raw: Partial<MovieAction> & { platform: string }) => {
    const key = normalizeOttKey(raw.platform);
    const dedupeKey = key === "other" ? raw.platform.trim().toLowerCase() : key;
    if (!dedupeKey || seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    const meta = key !== "other" ? OTT_PLATFORMS[key] : null;
    const rawUrl = raw.launch_url?.trim();
    const safeUrl = isSafeHttpsUrl(rawUrl)
      ? rawUrl
      : buildFallbackOttUrl(raw.platform, movie.title, movie.year);

    const safeTvUrl = isSafeTvDeepLink(raw.tv_url) ? raw.tv_url.trim() : safeUrl;

    resolved.push({
      key,
      platform: meta?.displayName || raw.platform,
      shortLabel: meta?.shortLabel || raw.platform,
      package: raw.package || meta?.androidPackage,
      tv_url: safeTvUrl,
      launch_url: safeUrl,
      is_direct: Boolean(raw.is_direct && isSafeHttpsUrl(rawUrl)),
      access: raw.access,
      brandColor: meta?.brandColor || "#e66c49",
    });
  };

  for (const act of movie.actions || []) {
    if (act?.platform) pushAction(act);
  }
  for (const plat of movie.platforms || []) {
    if (plat) pushAction({ platform: plat });
  }

  return resolved;
}
