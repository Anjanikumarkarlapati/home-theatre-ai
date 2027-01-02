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
  | "manoramamax"
  | "mxplayer"
  | "googleplay"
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
  allowedHosts: string[];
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
    allowedHosts: ["netflix.com"],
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
    allowedHosts: ["primevideo.com", "amazon.in", "amazon.com"],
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
    allowedHosts: ["hotstar.com", "jiocinema.com"],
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
    allowedHosts: ["aha.video"],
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
    allowedHosts: ["zee5.com"],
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
    allowedHosts: ["sonyliv.com"],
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
    allowedHosts: ["sunnxt.com"],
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
    allowedHosts: ["tv.apple.com", "apple.com"],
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
    allowedHosts: ["lionsgateplay.com"],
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
    allowedHosts: ["mubi.com"],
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
    allowedHosts: ["myvi.in", "moviesandtv.myvi.in"],
    aliases: ["vi movies & tv", "vi movies", "vi"],
    searchUrl: (q) => `https://moviesandtv.myvi.in/search?q=${enc(q)}`,
  },
  etvwin: {
    key: "etvwin",
    displayName: "ETV Win",
    shortLabel: "ETV Win",
    brandColor: "#EF4444",
    brandBg: "#260B0B",
    androidPackage: "com.etvwin.mobile",
    allowedHosts: ["etvwin.com"],
    aliases: ["etv win", "etvwin"],
    searchUrl: (q) => `https://www.etvwin.com/search?q=${enc(q)}`,
  },
  manoramamax: {
    key: "manoramamax",
    displayName: "ManoramaMAX",
    shortLabel: "ManoramaMAX",
    brandColor: "#F97316",
    brandBg: "#2A1506",
    androidPackage: "com.mmtv.manoramamax",
    allowedHosts: ["manoramamax.com"],
    aliases: ["manoramamax", "manorama max"],
    searchUrl: (q) => `https://www.manoramamax.com/search?q=${enc(q)}`,
  },
  mxplayer: {
    key: "mxplayer",
    displayName: "MX Player",
    shortLabel: "MX Player",
    brandColor: "#2563EB",
    brandBg: "#091836",
    androidPackage: "com.mxtech.videoplayer.ad",
    allowedHosts: ["mxplayer.in"],
    aliases: ["mx player", "mxplayer", "amazon mx player"],
    searchUrl: (q) => `https://www.mxplayer.in/search?q=${enc(q)}`,
  },
  googleplay: {
    key: "googleplay",
    displayName: "Google Play Movies",
    shortLabel: "Google Play",
    brandColor: "#22C55E",
    brandBg: "#082414",
    androidPackage: "com.google.android.videos",
    allowedHosts: ["play.google.com"],
    aliases: ["google play", "google play movies", "google tv"],
    searchUrl: (q) => `https://play.google.com/store/search?q=${enc(q)}&c=movies`,
  },
  youtube: {
    key: "youtube",
    displayName: "YouTube",
    shortLabel: "YouTube",
    brandColor: "#FF2E2E",
    brandBg: "#290808",
    androidPackage: "com.google.android.youtube.tv",
    allowedHosts: ["youtube.com", "youtu.be"],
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
  if (cleaned.includes("mx player") || cleaned.includes("mxplayer")) return "mxplayer";
  if (cleaned.includes("manorama")) return "manoramamax";
  if (cleaned.includes("google play") || cleaned.includes("google tv")) return "googleplay";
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

const ALL_ALLOWLISTED_OTT_HOSTS: readonly string[] = Array.from(
  new Set(Object.values(OTT_PLATFORMS).flatMap((m) => m.allowedHosts))
);

/**
 * External fallback stream link strictly gated to:
 * - Explicit opt-in via `NEXT_PUBLIC_ENABLE_YUPPOW_FALLBACK=1` (disabled by default for safety)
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
  if (process.env.NEXT_PUBLIC_ENABLE_YUPPOW_FALLBACK !== "1") return null;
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

const OPEN_REDIRECT_PARAM_KEYS = new Set([
  "redirect",
  "redirect_uri",
  "redirect_url",
  "next",
  "returnurl",
  "return_url",
  "dest",
  "destination",
  "target",
  "continue",
]);

function isIpLiteralHost(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, "");
  return (
    /^\d{1,3}(\.\d{1,3}){3}$/.test(clean) ||
    clean.includes(":") ||
    clean === "localhost"
  );
}

function getAccessPriorityScore(access?: string): number {
  const val = String(access || "").toLowerCase();
  if (!val || /flatrate|included|subscription|stream|free/.test(val)) return 2;
  if (/rent|buy|purchase/.test(val)) return 0;
  return 1;
}

/**
 * Verifies that a redirect URL belongs to the official domain of the target OTT platform.
 * Even when `key === "other"`, enforces the union of official OTT host allowlists so
 * arbitrary/aggregator/phishing HTTPS links or open-redirect query payloads can never bypass validation.
 */
export function isUrlForOttPlatform(url: string | undefined | null, key: OttPlatformKey): boolean {
  if (!isSafeHttpsUrl(url)) return false;
  const allowedHosts =
    key === "other" ? ALL_ALLOWLISTED_OTT_HOSTS : OTT_PLATFORMS[key]?.allowedHosts;
  if (!allowedHosts || allowedHosts.length === 0) return false;
  try {
    const parsed = new URL(url.trim());
    const host = parsed.hostname.toLowerCase();
    if (isIpLiteralHost(host)) return false;
    const hostAllowed = allowedHosts.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`)
    );
    if (!hostAllowed) return false;
    for (const [paramKey, paramVal] of parsed.searchParams.entries()) {
      if (
        OPEN_REDIRECT_PARAM_KEYS.has(paramKey.toLowerCase()) &&
        /^(https?:|\/\/)/i.test(paramVal.trim())
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveMovieOttActions(movie: Movie): ResolvedOttAction[] {
  const byKey = new Map<string, ResolvedOttAction>();
  const order: string[] = [];

  const pushAction = (raw: Partial<MovieAction> & { platform: string }) => {
    const key = normalizeOttKey(raw.platform);
    const dedupeKey = key === "other" ? raw.platform.trim().toLowerCase() : key;
    if (!dedupeKey) return;

    const meta = key !== "other" ? OTT_PLATFORMS[key] : null;
    const rawUrl = raw.launch_url?.trim();
    const urlMatchesPlatform = isUrlForOttPlatform(rawUrl, key);
    const safeUrl =
      urlMatchesPlatform && rawUrl
        ? rawUrl
        : buildFallbackOttUrl(raw.platform, movie.title, movie.year);

    const rawTvUrl = raw.tv_url?.trim();
    const safeTvUrl =
      isSafeTvDeepLink(rawTvUrl) &&
      (!rawTvUrl?.startsWith("https://") || isUrlForOttPlatform(rawTvUrl, key))
        ? rawTvUrl
        : safeUrl;

    const candidate: ResolvedOttAction = {
      key,
      platform: meta?.displayName || raw.platform,
      shortLabel: meta?.shortLabel || raw.platform,
      package: raw.package || meta?.androidPackage,
      tv_url: safeTvUrl,
      launch_url: safeUrl,
      is_direct: Boolean(raw.is_direct && urlMatchesPlatform),
      access: raw.access,
      brandColor: meta?.brandColor || "#e66c49",
    };

    const existing = byKey.get(dedupeKey);
    if (!existing) {
      byKey.set(dedupeKey, candidate);
      order.push(dedupeKey);
      return;
    }

    // Upgrade duplicate entry when the new entry has a verified direct link or better subscription access
    const candidateBetter =
      (candidate.is_direct && !existing.is_direct) ||
      (candidate.is_direct === existing.is_direct &&
        getAccessPriorityScore(candidate.access) > getAccessPriorityScore(existing.access));
    if (candidateBetter) {
      byKey.set(dedupeKey, {
        ...existing,
        ...candidate,
        package: candidate.package || existing.package,
        access: candidate.access || existing.access,
      });
    } else if (!existing.access && candidate.access) {
      byKey.set(dedupeKey, { ...existing, access: candidate.access });
    }
  };

  for (const act of movie.actions || []) {
    if (act?.platform) pushAction(act);
  }
  for (const plat of movie.platforms || []) {
    if (plat) pushAction({ platform: plat });
  }

  return order.map((k) => byKey.get(k)!);
}

/**
 * Picks the exact best OTT redirect action for a movie:
 * 1. User's preferredPlatform if the movie actually streams on it
 * 2. Verified direct subscription/flatrate match on user's connectedOtts
 * 3. Any match on user's connectedOtts
 * 4. First verified direct Indian subscription/flatrate OTT (non-YouTube)
 * 5. First verified direct Indian OTT link (non-YouTube)
 * 6. First available Indian OTT platform (non-YouTube)
 * 7. Any remaining available platform (e.g. YouTube)
 */
export function pickPrimaryOttAction(
  movie: Movie,
  preferredPlatform?: string | null,
  connectedOtts?: string[]
): ResolvedOttAction | null {
  const actions = resolveMovieOttActions(movie);
  if (actions.length === 0) return null;

  if (preferredPlatform && preferredPlatform !== "ALL") {
    const prefKey = normalizeOttKey(preferredPlatform);
    const exactPref = actions.find(
      (a) =>
        a.platform.toLowerCase() === preferredPlatform.trim().toLowerCase() ||
        (prefKey !== "other" && a.key === prefKey)
    );
    if (exactPref) return exactPref;
  }

  if (Array.isArray(connectedOtts) && connectedOtts.length > 0) {
    const connectedKeys = new Set<OttPlatformKey>(
      connectedOtts.map((p) => normalizeOttKey(p)).filter((k) => k !== "other")
    );
    if (connectedKeys.size > 0) {
      const directSubConnected = actions.find(
        (a) =>
          connectedKeys.has(a.key) &&
          a.is_direct &&
          getAccessPriorityScore(a.access) >= 1
      );
      if (directSubConnected) return directSubConnected;

      const anyConnected = actions.find((a) => connectedKeys.has(a.key));
      if (anyConnected) return anyConnected;
    }
  }

  const directSubNonYt = actions.find(
    (a) => a.is_direct && a.key !== "youtube" && getAccessPriorityScore(a.access) >= 1
  );
  if (directSubNonYt) return directSubNonYt;

  const directNonYt = actions.find((a) => a.is_direct && a.key !== "youtube");
  if (directNonYt) return directNonYt;

  const nonYt = actions.find((a) => a.key !== "youtube");
  if (nonYt) return nonYt;

  return actions[0] ?? null;
}
