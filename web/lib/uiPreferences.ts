/**
 * Persisted Apple TV Navigation Bar, Artwork & Motion Preferences.
 * Safe for both signed-in accounts and browser-local Guest sessions.
 */

export type NavLayoutMode = "auto" | "top" | "drawer";
export type ContinueWatchingArtStyle = "still" | "poster";
export type TextScaleMode = "standard" | "large" | "easy";

export interface UiPreferences {
  navLayout: NavLayoutMode;
  autoMinimizeBar: boolean;
  continueWatchingArt: ContinueWatchingArtStyle;
  textScale: TextScaleMode;
  pinnedOtts: string[];
  connectedOtts?: string[];
  autoPlayHero: boolean;
  reduceTransparency: boolean;
  reduceMotion: boolean;
  seasonalOverride: string;
}

export const DEFAULT_PINNED_OTTS = [
  "Netflix",
  "Prime Video",
  "JioHotstar",
  "Aha",
  "ZEE5",
  "SonyLIV",
  "Sun NXT",
];

const VALID_SEASONAL_KEYS = new Set([
  "auto",
  "off",
  "christmas",
  "sankranthi",
  "holi",
  "ugadi",
  "eid",
  "diwali",
  "halloween",
  "summer",
  "monsoon",
]);

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  navLayout: "auto",
  autoMinimizeBar: true,
  continueWatchingArt: "still",
  textScale: "standard",
  pinnedOtts: [...DEFAULT_PINNED_OTTS],
  connectedOtts: [],
  autoPlayHero: true,
  reduceTransparency: false,
  reduceMotion: false,
  seasonalOverride: "auto",
};

const STORAGE_PREFIX = "ht_ui_prefs_v1_";

function storageKey(profileId?: string | null): string {
  const safe = (profileId || "default").replace(/[^a-z0-9_-]/gi, "_");
  return `${STORAGE_PREFIX}${safe}`;
}

export function normalizeUiPreferences(raw: unknown): UiPreferences {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_UI_PREFERENCES, pinnedOtts: [...DEFAULT_PINNED_OTTS] };
  const obj = raw as Partial<UiPreferences>;
  const navLayout: NavLayoutMode =
    obj.navLayout === "top" || obj.navLayout === "drawer" || obj.navLayout === "auto"
      ? obj.navLayout
      : "auto";
  const continueWatchingArt: ContinueWatchingArtStyle =
    obj.continueWatchingArt === "poster" ? "poster" : "still";
  const textScale: TextScaleMode =
    obj.textScale === "large" || obj.textScale === "easy" ? obj.textScale : "standard";
  const pinnedOtts =
    Array.isArray(obj.pinnedOtts) && obj.pinnedOtts.length > 0
      ? obj.pinnedOtts.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 10)
      : [...DEFAULT_PINNED_OTTS];
  const connectedOtts = Array.isArray(obj.connectedOtts)
    ? obj.connectedOtts.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 12)
    : [];
  const rawSeason = typeof obj.seasonalOverride === "string" ? obj.seasonalOverride.trim().toLowerCase() : "auto";
  const seasonalOverride = VALID_SEASONAL_KEYS.has(rawSeason) ? rawSeason : "auto";

  return {
    navLayout,
    autoMinimizeBar: typeof obj.autoMinimizeBar === "boolean" ? obj.autoMinimizeBar : true,
    continueWatchingArt,
    textScale,
    pinnedOtts,
    connectedOtts,
    autoPlayHero: typeof obj.autoPlayHero === "boolean" ? obj.autoPlayHero : true,
    reduceTransparency: Boolean(obj.reduceTransparency),
    reduceMotion: Boolean(obj.reduceMotion),
    seasonalOverride,
  };
}

export function loadUiPreferences(profileId?: string | null): UiPreferences {
  if (typeof window === "undefined") return { ...DEFAULT_UI_PREFERENCES, pinnedOtts: [...DEFAULT_PINNED_OTTS] };
  try {
    const raw = window.localStorage.getItem(storageKey(profileId));
    if (!raw) return { ...DEFAULT_UI_PREFERENCES, pinnedOtts: [...DEFAULT_PINNED_OTTS] };
    return normalizeUiPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_UI_PREFERENCES, pinnedOtts: [...DEFAULT_PINNED_OTTS] };
  }
}

export function saveUiPreferences(profileId: string | null | undefined, prefs: UiPreferences): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(profileId), JSON.stringify(normalizeUiPreferences(prefs)));
  } catch {
    // ignore storage quota errors
  }
}

export function applyUiPreferencesToDocument(prefs: UiPreferences): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.textScale = prefs.textScale;
  root.dataset.reduceTransparency = prefs.reduceTransparency ? "true" : "false";
  root.dataset.reduceMotion = prefs.reduceMotion ? "true" : "false";
  root.dataset.navLayout = prefs.navLayout;
  root.classList.toggle("easy-mode", prefs.textScale === "easy");
}
