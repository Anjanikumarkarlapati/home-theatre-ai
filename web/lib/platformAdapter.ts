/**
 * Cross-platform device capability adapter for CineQ.
 *
 * Isolates runtime detection across:
 * - iOS / iPadOS (Safari / WebKit — no Web Share Target; recommend Shortcuts or Capacitor Share Extension)
 * - Android Mobile / Tablet (Chrome PWA `share_target` + Intent.ACTION_SEND)
 * - Smart TVs (Android TV / Google TV, Samsung Tizen, LG webOS, Fire TV / Vega OS, Apple tvOS)
 * - Desktop (Windows / macOS / Linux + optional Tauri 2.0)
 */

import { isTvBackKeyEvent } from "./spatialNav";

export type DevicePlatform =
  | "ios"
  | "android"
  | "android_tv"
  | "tizen"
  | "webos"
  | "fire_tv"
  | "tvos"
  | "roku_tv"
  | "vidaa_tv"
  | "smart_tv"
  | "desktop"
  | "web";

export type ShareEntryFlow = "web_share_target" | "ios_shortcut_or_native" | "paste_or_qr";

export interface PlatformCapabilities {
  platform: DevicePlatform;
  isTenFootTv: boolean;
  isMobile: boolean;
  supportsWebShareApi: boolean;
  supportsWebShareTarget: boolean;
  supportsBroadcastChannel: boolean;
  recommendedShareFlow: ShareEntryFlow;
}

export function detectDevicePlatform(
  userAgent?: string,
  opts?: { maxTouchPoints?: number }
): DevicePlatform {
  const ua = (
    userAgent ??
    (typeof navigator !== "undefined" ? navigator.userAgent : "")
  ).toLowerCase();
  const maxTouchPoints =
    opts?.maxTouchPoints ??
    (typeof navigator !== "undefined" ? navigator.maxTouchPoints || 0 : 0);

  if (!ua) return "web";
  if (ua.includes("tizen") || (ua.includes("samsungbrowser") && ua.includes("tv")) || /\bmaple\s*\d/.test(ua)) {
    return "tizen";
  }
  if (ua.includes("webos") || ua.includes("web0s") || ua.includes("netcast") || ua.includes("lgtv")) {
    return "webos";
  }
  if (/\baft[a-z0-9]{1,5}\b/.test(ua) || ua.includes("firetv") || ua.includes("fire tv") || ua.includes("vegaos") || (ua.includes("silk") && ua.includes("tv"))) {
    return "fire_tv";
  }
  if (ua.includes("appletv") || ua.includes("apple tv") || ua.includes("tvos")) {
    return "tvos";
  }
  if (ua.includes("roku")) {
    return "roku_tv";
  }
  if (ua.includes("vidaa") || ua.includes("hisense")) {
    return "vidaa_tv";
  }
  if (
    /android.*tv|androidtv|googletv|chromecast|\bcrkey\b|\bsabrina\b|\bboreal\b|bravia|shield|mibox|mi\s*box|mitv|oneplus\s*tv|realmetv|vu\s*tv|tcl.*android/.test(
      ua
    )
  ) {
    return "android_tv";
  }
  if (/smart-tv|smarttv|hbbtv|vizio|smartcast|vewd|opera\s*tv|omi\/|nettv|ce-html|playstation|xbox|settopbox|\bstb\b/.test(ua)) {
    return "smart_tv";
  }
  if (ua.includes("iphone") || ua.includes("ipad") || ua.includes("ipod") || (ua.includes("macintosh") && maxTouchPoints > 1)) {
    return "ios";
  }
  if (ua.includes("android") || ua.includes("harmonyos")) {
    return "android";
  }
  if (ua.includes("windows") || ua.includes("macintosh") || ua.includes("linux") || ua.includes("cros")) {
    return "desktop";
  }
  return "web";
}

export function getPlatformCapabilities(opts?: {
  userAgent?: string;
  hasNavigatorShare?: boolean;
  hasBroadcastChannel?: boolean;
  maxTouchPoints?: number;
}): PlatformCapabilities {
  const platform = detectDevicePlatform(opts?.userAgent, { maxTouchPoints: opts?.maxTouchPoints });
  const isTenFootTv =
    platform === "android_tv" ||
    platform === "tizen" ||
    platform === "webos" ||
    platform === "fire_tv" ||
    platform === "tvos" ||
    platform === "roku_tv" ||
    platform === "vidaa_tv" ||
    platform === "smart_tv";
  const isMobile = platform === "ios" || platform === "android";

  const supportsWebShareApi =
    opts?.hasNavigatorShare ??
    (typeof navigator !== "undefined" && typeof navigator.share === "function");
  const supportsBroadcastChannel =
    opts?.hasBroadcastChannel ?? typeof BroadcastChannel !== "undefined";

  // WebKit on iOS/iPadOS never implemented manifest `share_target` reception.
  const supportsWebShareTarget = platform === "android" || platform === "desktop";
  const recommendedShareFlow: ShareEntryFlow =
    platform === "ios"
      ? "ios_shortcut_or_native"
      : platform === "android"
        ? "web_share_target"
        : "paste_or_qr";

  return {
    platform,
    isTenFootTv,
    isMobile,
    supportsWebShareApi,
    supportsWebShareTarget,
    supportsBroadcastChannel,
    recommendedShareFlow,
  };
}

export { isTvBackKeyEvent };

export interface CrossTabSyncMessage<T = unknown> {
  profileId: string;
  type: string;
  payload: T;
  ts: number;
}

/**
 * Zero-latency same-origin BroadcastChannel wrapper with clean fallback no-op
 * on runtimes without BroadcastChannel (older WebViews / SSR).
 */
export function createCrossTabSyncChannel<T = unknown>(
  channelName = "ht_profile_sync_v1",
  onMessage?: (msg: CrossTabSyncMessage<T>) => void
): { post: (msg: CrossTabSyncMessage<T>) => void; close: () => void } {
  if (typeof BroadcastChannel === "undefined") {
    return {
      post: () => {},
      close: () => {},
    };
  }
  const ch = new BroadcastChannel(channelName);
  if (onMessage) {
    ch.onmessage = (event: MessageEvent) => {
      const data = event.data as CrossTabSyncMessage<T> | null;
      if (data && typeof data.profileId === "string" && typeof data.type === "string") {
        onMessage(data);
      }
    };
  }
  return {
    post: (msg) => {
      try {
        ch.postMessage(msg);
      } catch {
        // Ignore closed-channel errors during teardown
      }
    },
    close: () => ch.close(),
  };
}
