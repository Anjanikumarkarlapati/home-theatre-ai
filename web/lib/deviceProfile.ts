/**
 * Automatic multi-device & multi-ecosystem detector with Smart TV auto-sensing.
 *
 * Detects Smart TVs automatically across:
 * 1. Native Android TV WebView bridge (`window.HTAndroidBridge`)
 * 2. Expanded Smart TV User-Agent fingerprints (Android TV, Google TV, Fire TV,
 *    Samsung Tizen, LG webOS, Apple TV, Roku, Hisense VIDAA, Vizio SmartCast,
 *    Opera/Vewd TV, PlayStation/Xbox living-room browsers, Xiaomi/OnePlus/Sony/TCL TVs)
 * 3. Hardware & media-query heuristics (non-touch 16:9 leanback / Android non-mobile
 *    large-screen displays with `hover: none` or `pointer: coarse`/`none` and 0 touch points)
 * 4. Runtime TV remote keycode sensing (DPAD_CENTER, Tizen/webOS/Android Back, Media keys)
 * 5. Explicit `?tv=1` / `?tv=0` URL query overrides or manual user toggle (`auto | force-on | force-off`)
 *
 * Voice routing contract:
 * - Smart TVs (`isTv === true`) -> `"phone_remote"` (Phone Mic Remote pairing + optional native Android TV mic)
 * - Phones, Tablets, Foldables, Laptops, Desktops (`isTv === false`) -> `"built_in_mic"` (Web Speech API)
 */

export type DeviceEcosystem =
  | "android-tv"
  | "google-tv"
  | "fire-tv"
  | "tizen"
  | "webos"
  | "apple-tv"
  | "roku-tv"
  | "vidaa-tv"
  | "smart-tv"
  | "ios"
  | "android-mobile"
  | "ipados"
  | "macos"
  | "windows"
  | "linux"
  | "unknown";

export type FormFactor = "tv" | "desktop" | "ultrawide" | "tablet" | "foldable" | "mobile";

export type InputModality = "dpad" | "touch" | "pointer";

export type VoiceMode = "phone_remote" | "built_in_mic";

export type TvOverrideMode = "auto" | "force-on" | "force-off";

export type TvDetectionSource =
  | "none"
  | "bridge"
  | "ua"
  | "hardware"
  | "remote-key"
  | "query"
  | "manual";

export interface DeviceProfile {
  ecosystem: DeviceEcosystem;
  formFactor: FormFactor;
  inputModality: InputModality;
  voiceMode: VoiceMode;
  isTv: boolean;
  autoDetectedTv: boolean;
  tvDetectionSource: TvDetectionSource;
  isTouch: boolean;
  isFoldable: boolean;
  isUltrawide: boolean;
  isStandalonePwa: boolean;
  overscanX: number;
  overscanY: number;
  label: string;
}

export interface DetectDeviceOptions {
  hasAndroidBridge?: boolean;
  forceTv?: boolean;
  tvOverride?: TvOverrideMode;
  remoteKeyDetected?: boolean;
  pointerCoarse?: boolean;
  pointerNone?: boolean;
  hoverNone?: boolean;
  standalone?: boolean;
  maxTouchPoints?: number;
  screenWidth?: number;
  screenHeight?: number;
  queryTvOverride?: boolean | null;
}

const TV_UA_PATTERNS: Array<{ re: RegExp; eco: DeviceEcosystem; label: string }> = [
  { re: /googletv|chromecast|crkey|sabrina|boreal/i, eco: "google-tv", label: "Google TV" },
  {
    re: /\baft[a-z0-9]{1,5}\b|silk.*fire\s*tv|fire\s*tv|amazon\s*fire\s*tv|fireos.*tv/i,
    eco: "fire-tv",
    label: "Fire TV",
  },
  { re: /web0s|webos|netcast|lg\s*browser|lgtv/i, eco: "webos", label: "LG webOS TV" },
  {
    re: /tizen|samsungbrowser.*tv|smart-tv.*samsung|maple\s*\d|samsung.*smarttv/i,
    eco: "tizen",
    label: "Samsung Tizen TV",
  },
  { re: /apple\s*tv|tvos/i, eco: "apple-tv", label: "Apple TV" },
  { re: /roku|rokuos/i, eco: "roku-tv", label: "Roku TV" },
  { re: /vidaa|hisense.*tv|hisense/i, eco: "vidaa-tv", label: "Hisense VIDAA TV" },
  {
    re: /android.*tv|androidtv|leanback|bravia|shield\s*android|nvidia\s*shield|mi\s*box|mibox|mitv|mi\s*tv|oneplus\s*tv|realmetv|vu\s*tv|tcl.*android|philips.*tv|sharp.*tv|panasonic.*tv|sony.*tv|adt-\d/i,
    eco: "android-tv",
    label: "Android TV",
  },
  {
    re: /smart-tv|smarttv|hbbtv|vizio|smartcast|vewd|opera\s*tv|omi\/|nettv|ce-html|large\s*screen|playstation|xbox|settopbox|\bstb\b/i,
    eco: "smart-tv",
    label: "Smart TV",
  },
];

/**
 * Parses `?tv=1`/`true`/`yes` (returns true), `?tv=0`/`false`/`no` (returns false),
 * or returns `null` when no explicit query override is present.
 */
export function parseTvQueryTriState(search: string): boolean | null {
  if (!search) return null;
  try {
    const params = new URLSearchParams(search);
    const raw = params.get("tv");
    if (raw === null) return null;
    const val = raw.trim().toLowerCase();
    if (val === "1" || val === "true" || val === "yes" || val === "on") return true;
    if (val === "0" || val === "false" || val === "no" || val === "off") return false;
    return null;
  } catch {
    return null;
  }
}

export function parseTvQueryOverride(search: string): boolean {
  return parseTvQueryTriState(search) === true;
}

/**
 * Hardware heuristic for Smart TVs whose browser sends a generic Linux/Android User-Agent:
 * - Zero touch points AND non-hover / coarse-or-none pointer on a landscape 16:9 screen (>= 960px wide)
 * - OR non-Mobile Android browser on a 16:9 screen with zero touch points (classic Android TV WebView)
 */
function detectHardwareTvSignal(
  ua: string,
  width: number,
  height: number,
  opts: DetectDeviceOptions
): boolean {
  const maxTouchPoints = opts.maxTouchPoints ?? 0;
  const sw = Math.max(width, opts.screenWidth ?? width);
  const sh = Math.max(height, opts.screenHeight ?? height);
  const aspect = width / Math.max(1, height);
  const screenAspect = sw / Math.max(1, sh);
  const is16x9ish =
    (aspect >= 1.55 && aspect <= 1.95) || (screenAspect >= 1.65 && screenAspect <= 1.9);

  if (maxTouchPoints > 0) return false;
  if (width < 960 || height < 540 || !is16x9ish) return false;

  const isDesktopOs = /windows nt|macintosh|mac os x|cros/i.test(ua);
  if (isDesktopOs) return false;

  // Classic Android TV WebView / Chromium without "Mobile" token and without touch hardware
  if (/android/i.test(ua) && !/mobile/i.test(ua) && (opts.hoverNone || opts.pointerNone || opts.pointerCoarse)) {
    return true;
  }

  // Generic Linux TV browser with D-pad/remote pointer (pointer: none or hover: none + pointer: coarse, 0 touch)
  if ((opts.pointerNone && opts.hoverNone) || (opts.hoverNone && opts.pointerCoarse)) {
    return true;
  }

  return false;
}

export function detectDeviceProfile(
  userAgent: string,
  viewportWidth: number,
  viewportHeight: number,
  opts: DetectDeviceOptions = {}
): DeviceProfile {
  const ua = userAgent || "";
  const width = Math.max(1, Number(viewportWidth) || 1280);
  const height = Math.max(1, Number(viewportHeight) || 720);
  const aspect = width / height;
  const maxTouchPoints = opts.maxTouchPoints ?? 0;

  let ecosystem: DeviceEcosystem = "unknown";
  let label = "Desktop Browser";
  let autoDetectedTv = false;
  let tvDetectionSource: TvDetectionSource = "none";

  // 1. Native Android TV WebView bridge
  if (opts.hasAndroidBridge) {
    autoDetectedTv = true;
    tvDetectionSource = "bridge";
    ecosystem = "android-tv";
    label = "Android TV";
  }

  // 2. Smart TV User-Agent match (also refines ecosystem if bridge is present)
  for (const entry of TV_UA_PATTERNS) {
    if (entry.re.test(ua)) {
      ecosystem = entry.eco;
      label = entry.label;
      autoDetectedTv = true;
      if (tvDetectionSource === "none") tvDetectionSource = "ua";
      break;
    }
  }

  // 3. Hardware/media-query heuristic for generic Smart TV browsers
  if (!autoDetectedTv && detectHardwareTvSignal(ua, width, height, opts)) {
    autoDetectedTv = true;
    tvDetectionSource = "hardware";
    ecosystem = /android/i.test(ua) ? "android-tv" : "smart-tv";
    label = /android/i.test(ua) ? "Android TV" : "Smart TV";
  }

  // 4. Runtime TV remote key sensing (DPAD_CENTER, Tizen/webOS Back, Media keys)
  if (!autoDetectedTv && opts.remoteKeyDetected) {
    autoDetectedTv = true;
    tvDetectionSource = "remote-key";
    ecosystem = /android/i.test(ua) ? "android-tv" : "smart-tv";
    label = "Smart TV (Remote)";
  }

  // 5. Resolve final isTv respecting explicit overrides (manual toggle > ?tv= > auto)
  let isTv = autoDetectedTv;
  if (opts.queryTvOverride === true) {
    isTv = true;
    if (tvDetectionSource === "none") tvDetectionSource = "query";
  } else if (opts.queryTvOverride === false) {
    isTv = false;
    tvDetectionSource = "query";
  }

  if (opts.tvOverride === "force-on" || opts.forceTv) {
    isTv = true;
    if (tvDetectionSource === "none" || opts.tvOverride === "force-on") {
      tvDetectionSource = opts.tvOverride === "force-on" ? "manual" : "query";
    }
  } else if (opts.tvOverride === "force-off") {
    isTv = false;
    tvDetectionSource = "manual";
  }

  if (isTv && ecosystem === "unknown") {
    ecosystem = opts.hasAndroidBridge ? "android-tv" : "smart-tv";
    label = opts.hasAndroidBridge ? "Android TV" : "Smart TV Mode";
  }

  if (!isTv) {
    const isIpad = /ipad/i.test(ua) || (/macintosh/i.test(ua) && maxTouchPoints > 1);
    const isIosPhone = /iphone|ipod/i.test(ua);
    const isAndroid = /android/i.test(ua);

    if (isIpad) {
      ecosystem = "ipados";
      label = "iPad";
    } else if (isIosPhone) {
      ecosystem = "ios";
      label = "iPhone";
    } else if (isAndroid) {
      ecosystem = "android-mobile";
      label = width >= 768 ? "Android Tablet" : "Android Phone";
    } else if (/mac os x|macintosh/i.test(ua)) {
      ecosystem = "macos";
      label = "Mac";
    } else if (/windows/i.test(ua)) {
      ecosystem = "windows";
      label = "Windows PC";
    } else if (/linux|x11|cros/i.test(ua)) {
      ecosystem = "linux";
      label = /cros/i.test(ua) ? "Chromebook" : "Linux Desktop";
    } else {
      ecosystem = "unknown";
      label = "Desktop Browser";
    }
  }

  const isFoldable =
    !isTv &&
    width >= 768 &&
    width <= 1080 &&
    aspect >= 0.95 &&
    aspect <= 1.25 &&
    (ecosystem === "android-mobile" || Boolean(opts.pointerCoarse) || maxTouchPoints > 0);

  const isUltrawide = !isTv && (width >= 2100 || (width >= 1600 && aspect >= 2.05));

  let formFactor: FormFactor;
  if (isTv) {
    formFactor = "tv";
  } else if (width < 768) {
    formFactor = "mobile";
  } else if (isFoldable) {
    formFactor = "foldable";
  } else if (
    width < 1024 ||
    ecosystem === "ipados" ||
    (ecosystem === "android-mobile" && width >= 768 && width <= 1280)
  ) {
    formFactor = "tablet";
  } else if (isUltrawide) {
    formFactor = "ultrawide";
  } else {
    formFactor = "desktop";
  }

  const isTouch =
    !isTv &&
    (Boolean(opts.pointerCoarse) ||
      maxTouchPoints > 0 ||
      formFactor === "mobile" ||
      formFactor === "tablet" ||
      formFactor === "foldable" ||
      ecosystem === "ios" ||
      ecosystem === "ipados" ||
      ecosystem === "android-mobile");

  const inputModality: InputModality = isTv ? "dpad" : isTouch ? "touch" : "pointer";

  // Critical voice routing contract:
  // Smart TV -> Phone Mic Remote pairing (TVs typically lack reliable browser mic)
  // Mobile, Tablet, Foldable, Laptop, Desktop -> Built-in device microphone
  const voiceMode: VoiceMode = isTv ? "phone_remote" : "built_in_mic";

  const overscanX = isTv ? (width >= 1920 ? 80 : 64) : width >= 1280 ? 44 : width >= 768 ? 24 : 16;
  const overscanY = isTv ? (width >= 1920 ? 60 : 36) : width >= 1280 ? 28 : width >= 768 ? 16 : 12;

  return {
    ecosystem,
    formFactor,
    inputModality,
    voiceMode,
    isTv,
    autoDetectedTv,
    tvDetectionSource,
    isTouch,
    isFoldable,
    isUltrawide,
    isStandalonePwa: Boolean(opts.standalone),
    overscanX,
    overscanY,
    label,
  };
}

/**
 * Checks whether a KeyboardEvent came from a dedicated TV remote control button
 * (Android TV DPAD_CENTER, Tizen Return, webOS Back, Media/Channel/Info keys).
 * Standard desktop keyboard arrows/Enter are intentionally excluded to avoid false positives.
 */
export function isDedicatedTvRemoteKeyEvent(key: string, keyCode?: number): boolean {
  const tvKeyNames = new Set([
    "GoBack",
    "BrowserBack",
    "ChannelUp",
    "ChannelDown",
    "MediaPlayPause",
    "MediaPlay",
    "MediaPause",
    "MediaFastForward",
    "MediaRewind",
    "MediaStop",
    "ColorF0Red",
    "ColorF1Green",
    "ColorF2Yellow",
    "ColorF3Blue",
    "Guide",
    "Info",
    "TV",
    "TVInput",
  ]);
  if (tvKeyNames.has(key)) return true;

  // Dedicated TV remote keyCodes:
  // 4 (Android Back), 23 (Android DPAD_CENTER), 461 (LG webOS Back),
  // 10009 (Samsung Tizen Return), 415 (Play), 19 (Pause), 413 (Stop), 417 (FF), 412 (RW),
  // 427 (ChannelUp), 428 (ChannelDown), 403-406 (Red/Green/Yellow/Blue)
  const tvKeyCodes = new Set([4, 23, 461, 10009, 412, 413, 415, 417, 427, 428, 403, 404, 405, 406]);
  if (typeof keyCode === "number" && tvKeyCodes.has(keyCode)) return true;

  return false;
}

const TV_OVERRIDE_SESSION_KEY = "ht_tv_override_v1";

export function loadTvOverrideMode(): TvOverrideMode {
  if (typeof window === "undefined") return "auto";
  try {
    const val = window.sessionStorage.getItem(TV_OVERRIDE_SESSION_KEY);
    if (val === "force-on" || val === "force-off" || val === "auto") return val;
  } catch {
    // ignore storage errors
  }
  return "auto";
}

export function saveTvOverrideMode(mode: TvOverrideMode): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(TV_OVERRIDE_SESSION_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

export function detectBrowserDeviceProfile(
  tvOverride: TvOverrideMode | boolean = "auto",
  opts: { remoteKeyDetected?: boolean } = {}
): DeviceProfile {
  const normalizedOverride: TvOverrideMode =
    typeof tvOverride === "boolean" ? (tvOverride ? "force-on" : "auto") : tvOverride;

  if (typeof window === "undefined") {
    return detectDeviceProfile("", 1280, 720, { tvOverride: normalizedOverride });
  }
  const hasBridge = Boolean(window.HTAndroidBridge);
  const queryTri = parseTvQueryTriState(window.location.search);
  const mq = typeof window.matchMedia === "function" ? window.matchMedia.bind(window) : null;
  const pointerCoarse = Boolean(mq && mq("(pointer: coarse)").matches);
  const pointerNone = Boolean(mq && mq("(pointer: none)").matches);
  const hoverNone = Boolean(mq && mq("(hover: none)").matches);
  const standalone =
    Boolean(mq && mq("(display-mode: standalone)").matches) ||
    Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);

  return detectDeviceProfile(window.navigator.userAgent || "", window.innerWidth, window.innerHeight, {
    hasAndroidBridge: hasBridge,
    tvOverride: normalizedOverride,
    queryTvOverride: queryTri,
    remoteKeyDetected: opts.remoteKeyDetected,
    pointerCoarse,
    pointerNone,
    hoverNone,
    standalone,
    maxTouchPoints: window.navigator.maxTouchPoints || 0,
    screenWidth: window.screen?.width || window.innerWidth,
    screenHeight: window.screen?.height || window.innerHeight,
  });
}
