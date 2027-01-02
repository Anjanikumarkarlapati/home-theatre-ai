/**
 * Centralized CineQ TV frontend feature configuration — single source of truth
 * for OTT providers, 1–4 Mood Theatre presets, language filters, voice/pairing
 * timing, flagship product highlights, and cross-device layout rules.
 */

export interface OttProviderConfig {
  id: "sun-nxt" | "prime-video" | "aha" | "jiohotstar" | "netflix" | "zee5";
  name: string;
  catalogKey: string;
  deepLinkScheme: string;
  webFallbackUrl: string;
  badgeColor: string;
  supportedRegions: string[];
}

export const OTT_PROVIDERS: readonly OttProviderConfig[] = [
  {
    id: "sun-nxt",
    name: "Sun NXT",
    catalogKey: "Sun NXT",
    deepLinkScheme: "sunnxt://",
    webFallbackUrl: "https://www.sunnxt.com/",
    badgeColor: "#F59E0B",
    supportedRegions: ["IN", "US", "UK", "SG", "AE"],
  },
  {
    id: "prime-video",
    name: "Prime Video",
    catalogKey: "Prime Video",
    deepLinkScheme: "primevideo://",
    webFallbackUrl: "https://www.primevideo.com/",
    badgeColor: "#00A8E1",
    supportedRegions: ["IN", "US", "UK", "CA", "AU", "SG"],
  },
  {
    id: "aha",
    name: "Aha",
    catalogKey: "Aha",
    deepLinkScheme: "aha://",
    webFallbackUrl: "https://www.aha.video/",
    badgeColor: "#FF6A00",
    supportedRegions: ["IN", "US", "UK", "AU"],
  },
  {
    id: "jiohotstar",
    name: "JioHotstar",
    catalogKey: "JioHotstar",
    deepLinkScheme: "hotstar://",
    webFallbackUrl: "https://www.hotstar.com/in",
    badgeColor: "#2563EB",
    supportedRegions: ["IN"],
  },
  {
    id: "netflix",
    name: "Netflix",
    catalogKey: "Netflix",
    deepLinkScheme: "nflx://",
    webFallbackUrl: "https://www.netflix.com/",
    badgeColor: "#E50914",
    supportedRegions: ["IN", "US", "UK", "CA", "AU", "SG", "AE"],
  },
  {
    id: "zee5",
    name: "ZEE5",
    catalogKey: "ZEE5",
    deepLinkScheme: "zee5://",
    webFallbackUrl: "https://www.zee5.com/",
    badgeColor: "#A855F7",
    supportedRegions: ["IN", "US", "UK", "AE"],
  },
] as const;

export interface MoodPresetConfig {
  id: "late-night-thriller" | "feel-good-family" | "mind-bending-scifi" | "weekend-mass-action";
  shortcutKey: 1 | 2 | 3 | 4;
  label: string;
  shortLabel: string;
  aiPromptTag: string;
  accentGlow: string;
  matchGenres: readonly string[];
  matchMoods: readonly string[];
  matchKeywords: readonly string[];
}

export const MOOD_PRESETS: readonly MoodPresetConfig[] = [
  {
    id: "late-night-thriller",
    shortcutKey: 1,
    label: "Late Night Thriller",
    shortLabel: "Thriller",
    aiPromptTag: "gripping late-night thriller with plot twists",
    accentGlow: "rgba(230, 184, 76, 0.24)",
    matchGenres: ["thriller", "crime", "mystery", "horror"],
    matchMoods: ["gripping", "twisty", "suspense", "dark", "intense", "thriller", "edge_of_seat"],
    matchKeywords: ["investigation", "detective", "twist", "murder", "crime", "mystery"],
  },
  {
    id: "feel-good-family",
    shortcutKey: 2,
    label: "Feel-Good Family",
    shortLabel: "Family",
    aiPromptTag: "warm feel-good family movie for living room",
    accentGlow: "rgba(56, 201, 118, 0.22)",
    matchGenres: ["family", "comedy", "romance", "drama"],
    matchMoods: ["feel-good", "warm", "heartwarming", "uplifting", "light", "family", "funny", "comedy", "romance"],
    matchKeywords: ["family", "friendship", "heartwarming", "wedding", "comfort", "feel-good"],
  },
  {
    id: "mind-bending-scifi",
    shortcutKey: 3,
    label: "Mind-Bending Sci-Fi",
    shortLabel: "Sci-Fi",
    aiPromptTag: "mind-bending sci-fi or high-concept cerebral cinema",
    accentGlow: "rgba(96, 165, 250, 0.22)",
    matchGenres: ["science fiction", "sci-fi", "fantasy", "mystery"],
    matchMoods: ["cerebral", "mind-bending", "sci-fi", "twisty", "thought-provoking", "edge_of_seat"],
    matchKeywords: ["time", "future", "space", "ai", "simulation", "dream", "parallel", "sci-fi"],
  },
  {
    id: "weekend-mass-action",
    shortcutKey: 4,
    label: "Weekend Mass Action",
    shortLabel: "Mass Action",
    aiPromptTag: "big-screen weekend mass action spectacle",
    accentGlow: "rgba(245, 158, 11, 0.24)",
    matchGenres: ["action", "adventure", "war"],
    matchMoods: ["adrenaline", "epic", "mass", "action", "heroic", "spectacle", "adventure"],
    matchKeywords: ["action", "revenge", "epic", "heist", "battle", "warrior", "chase"],
  },
] as const;

export interface LanguageFilterConfig {
  id: "all" | "te" | "hi" | "ta" | "ml" | "en";
  label: string;
  shortLabel: string;
}

export const LANGUAGE_FILTERS: readonly LanguageFilterConfig[] = [
  { id: "all", label: "All", shortLabel: "All" },
  { id: "te", label: "Telugu", shortLabel: "Telugu" },
  { id: "hi", label: "Hindi", shortLabel: "Hindi" },
  { id: "ta", label: "Tamil", shortLabel: "Tamil" },
  { id: "ml", label: "Malayalam", shortLabel: "Malayalam" },
  { id: "en", label: "English", shortLabel: "English" },
] as const;

export const VOICE_AND_PAIRING_CONFIG = {
  pairingCodeLength: 6,
  qrRefreshIntervalSec: 60,
  sampleVoiceQueries: [
    "Telugu thriller with plot twists under 2 hours",
    "Feel-good family comedy on Prime Video",
    "Mind-bending sci-fi rated above 8",
    "Weekend mass action on Netflix or JioHotstar",
    "Like Drishyam in Telugu or Malayalam",
    "Acclaimed Hindi drama without dark trauma",
  ],
  wsEndpoint: "/api/remote/relay/",
  pairingChannel: "cineq-tv-remote-v1",
} as const;

export function formatPairingCode(raw: string): string {
  const clean = (raw || "").replace(/[^A-Z0-9]/gi, "").toUpperCase().slice(0, 6);
  if (clean.length <= 3) return clean;
  return `${clean.slice(0, 3)} · ${clean.slice(3)}`;
}

export interface ProductHighlightConfig {
  id: "ai-mood-fit" | "cinema-mic-qr" | "four-app-deeplink" | "all-screen-sync";
  iconKey: "sparkles" | "mic" | "play" | "devices";
  metric: string;
  eyebrow: string;
  title: string;
  benefit: string;
  actionLabel: string;
  targetAction: "choose" | "mic-qr" | "similar" | "sync";
}

export const PRODUCT_HIGHLIGHTS: readonly ProductHighlightConfig[] = [
  {
    id: "ai-mood-fit",
    iconKey: "sparkles",
    metric: "96%",
    eyebrow: "AI Mood Fit",
    title: "True-Taste Anti-Hype",
    benefit: "Explainable mood matching tuned to your ratings—never paid OTT banners.",
    actionLabel: "Open Picker →",
    targetAction: "choose",
  },
  {
    id: "cinema-mic-qr",
    iconKey: "mic",
    metric: "60s",
    eyebrow: "Cinema Mic QR",
    title: "Phone-to-TV Voice",
    benefit: "Pair any Smart TV via QR or 6-digit code for living-room voice search.",
    actionLabel: "Pair TV & Mic →",
    targetAction: "mic-qr",
  },
  {
    id: "four-app-deeplink",
    iconKey: "play",
    metric: "4+ Apps",
    eyebrow: "4-App Deep-Link",
    title: "Direct OTT Launch",
    benefit: "Jump straight into Sun NXT, Prime Video, Aha, JioHotstar, or Netflix.",
    actionLabel: "Explore Similar →",
    targetAction: "similar",
  },
  {
    id: "all-screen-sync",
    iconKey: "devices",
    metric: "15+",
    eyebrow: "All-Screen Sync",
    title: "Phone · Tab · TV",
    benefit: "Ratings, My List, and imported OTT history stay synced in real time.",
    actionLabel: "Import & Sync →",
    targetAction: "sync",
  },
] as const;

export const DEVICE_LAYOUT_CONFIG = {
  breakpoints: {
    phoneMaxPx: 767,
    tabletMinPx: 768,
    tabletMaxPx: 1023,
    laptopMinPx: 1024,
    tvMinPx: 1280,
  },
  gridColumns: {
    phone: 2,
    tablet: 3,
    laptop: 4,
    tv: 5,
  },
  minTargetsPx: {
    touch: 44,
    tv: 48,
  },
  spatialKeys: {
    navigation: ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const,
    confirm: ["Enter", " "] as const,
    dismiss: ["Escape", "Back", "GoBack"] as const,
    moodShortcuts: ["1", "2", "3", "4"] as const,
  },
} as const;

export function matchesMoodPreset(
  movie: {
    genres?: string[];
    moods?: string[];
    keywords?: string[];
    overview?: string;
    why?: string;
  },
  preset: MoodPresetConfig
): boolean {
  const genres = (movie.genres || []).map((g) => g.toLowerCase());
  const moods = (movie.moods || []).map((m) => m.toLowerCase());
  const keywords = (movie.keywords || []).map((k) => k.toLowerCase());
  const text = `${movie.overview || ""} ${movie.why || ""}`.toLowerCase();

  if (preset.matchGenres.some((g) => genres.some((mg) => mg.includes(g)))) {
    return true;
  }
  if (preset.matchMoods.some((m) => moods.some((mm) => mm.includes(m)))) {
    return true;
  }
  return preset.matchKeywords.some((k) => keywords.includes(k) || text.includes(k));
}

export function getMoodPresetByKey(key: number): MoodPresetConfig | null {
  return MOOD_PRESETS.find((p) => p.shortcutKey === key) ?? null;
}

export function computeMovieMoodFitPct(
  movie: { score_num?: number; bayesian_quality?: number; genres?: string[]; moods?: string[] },
  activeMoodId?: string | null
): number {
  const baseQuality = Number(movie.bayesian_quality || movie.score_num || 7.4);
  let pct = Math.round(74 + Math.min(18, Math.max(0, (baseQuality - 6.0) * 6.5)));
  if (activeMoodId) {
    const preset = MOOD_PRESETS.find((p) => p.id === activeMoodId);
    if (preset && matchesMoodPreset(movie, preset)) {
      pct += 5;
    }
  }
  return Math.max(78, Math.min(99, pct));
}
