/**
 * Android TV WebView bridge (`window.HTAndroidBridge`), D-pad keycode normalization,
 * 3-tier Smart Back, viewport zoom calibration, and Web Crypto CSPRNG pairing code.
 */

export interface HTAndroidBridge {
  launchOtt?: (platform: string, pkg: string, tvUrl: string, webUrl: string) => boolean | void;
  startVoiceSearch?: () => void;
  hasVoiceSearch?: () => boolean;
}

declare global {
  interface Window {
    HTAndroidBridge?: HTAndroidBridge;
    htOnVoiceResult?: (query: string) => void;
    htRestoreFocus?: () => void;
  }
}

export const TV_CONFIRM_KEYCODES = new Set([13, 23, 66, 160]);
export const TV_BACK_KEYCODES = new Set([4, 27, 8, 461, 10009]);

export function hasAndroidBridge(): boolean {
  return typeof window !== "undefined" && Boolean(window.HTAndroidBridge);
}

export function hasNativeVoiceSearch(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return Boolean(window.HTAndroidBridge?.hasVoiceSearch?.());
  } catch {
    return false;
  }
}

export function startNativeVoiceSearch(): boolean {
  if (typeof window === "undefined" || !window.HTAndroidBridge?.startVoiceSearch) {
    return false;
  }
  try {
    window.HTAndroidBridge.startVoiceSearch();
    return true;
  } catch {
    return false;
  }
}

const SAFE_TV_SCHEME_RE =
  /^(https|netflix|primevideo|hotstar|aha|zee5|sonyliv|sunnxt|intent|vnd\.youtube):/i;

export function isSafeTvDeepLink(url: string | undefined | null): boolean {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  return Boolean(trimmed) && SAFE_TV_SCHEME_RE.test(trimmed);
}

export function launchOttDeepLink(
  platform: string,
  pkg: string | undefined,
  tvUrl: string | undefined,
  webUrl: string
): boolean {
  const cleanedWebUrl = (webUrl || "").trim();
  if (!cleanedWebUrl || !/^https:\/\//i.test(cleanedWebUrl)) return false;
  const safeTvUrl = isSafeTvDeepLink(tvUrl) ? tvUrl!.trim() : "";

  if (typeof window !== "undefined" && window.HTAndroidBridge?.launchOtt) {
    try {
      window.HTAndroidBridge.launchOtt(platform || "", pkg || "", safeTvUrl, cleanedWebUrl);
      return true;
    } catch {
      // fall through to browser navigation
    }
  }
  if (typeof window !== "undefined" && typeof window.open === "function") {
    try {
      const opened = window.open(cleanedWebUrl, "_blank", "noopener,noreferrer");
      if (opened !== null) return true;
    } catch {
      // fall through to anchor click fallback
    }
  }
  if (typeof document !== "undefined" && document.body) {
    const a = document.createElement("a");
    a.href = cleanedWebUrl;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  }
  return false;
}

export type NormalizedKeyAction =
  | { type: "confirm" }
  | { type: "back" }
  | { type: "up" | "down" | "left" | "right" }
  | { type: "shortcut"; digit: number }
  | { type: "none" };

export function normalizeTvKey(key: string, keyCode?: number): NormalizedKeyAction {
  if (key === "Enter" || key === " " || (keyCode !== undefined && TV_CONFIRM_KEYCODES.has(keyCode))) {
    return { type: "confirm" };
  }
  if (key === "Escape" || key === "Back" || key === "GoBack" || (keyCode !== undefined && TV_BACK_KEYCODES.has(keyCode))) {
    return { type: "back" };
  }
  if (key === "ArrowUp" || keyCode === 38) return { type: "up" };
  if (key === "ArrowDown" || keyCode === 40) return { type: "down" };
  if (key === "ArrowLeft" || keyCode === 37) return { type: "left" };
  if (key === "ArrowRight" || keyCode === 39) return { type: "right" };
  if (/^[1-9]$/.test(key)) {
    return { type: "shortcut", digit: Number(key) };
  }
  return { type: "none" };
}

export interface SmartBackHandlers {
  hasOpenModal: () => boolean;
  closeModal: () => void;
  hasActiveFilter: () => boolean;
  resetFilters: () => void;
  isScrolledDown: () => boolean;
  scrollToTop: () => void;
}

/**
 * 3-tier Smart Back:
 * 1) Close open modal/drawer
 * 2) Clear active search/filters
 * 3) Return to top of home view
 */
export function handleSmartBack(handlers: SmartBackHandlers): "modal" | "filters" | "top" | "noop" {
  if (handlers.hasOpenModal()) {
    handlers.closeModal();
    return "modal";
  }
  if (handlers.hasActiveFilter()) {
    handlers.resetFilters();
    return "filters";
  }
  if (handlers.isScrolledDown()) {
    handlers.scrollToTop();
    return "top";
  }
  return "noop";
}

/**
 * Calibrate CSS zoom factor on Android TV WebViews & Smart TVs so 1080p/4K TVs map cleanly
 * to the 1280px logical TV design grid without overflowing.
 */
export function calibrateTvZoom(isTv?: boolean): number {
  if (typeof window === "undefined") return 1;
  const tvActive = isTv ?? hasAndroidBridge();
  if (!tvActive) return 1;
  const w = window.innerWidth;
  if (w >= 3840) return 1.5;
  if (w >= 1920) return 1.25;
  return 1;
}

/**
 * Cryptographically strong 4-digit pairing code using Web Crypto CSPRNG.
 */
export function newPairCode(): string {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  const code = 1000 + (buf[0] % 9000);
  return String(code);
}

/**
 * Register native Android TV voice result & focus recovery callbacks.
 */
export function registerAndroidCallbacks(opts: {
  onVoiceResult: (query: string) => void;
  onRestoreFocus?: () => void;
}): () => void {
  if (typeof window === "undefined") return () => {};
  const prevVoice = window.htOnVoiceResult;
  const prevFocus = window.htRestoreFocus;

  window.htOnVoiceResult = (query: string) => {
    if (typeof query === "string" && query.trim()) {
      opts.onVoiceResult(query.trim());
    }
  };
  window.htRestoreFocus = () => {
    opts.onRestoreFocus?.();
  };

  return () => {
    window.htOnVoiceResult = prevVoice;
    window.htRestoreFocus = prevFocus;
  };
}
