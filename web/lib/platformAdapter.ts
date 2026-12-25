/**
 * Cross-platform device capability adapter for Home Theatre AI.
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

export function detectDevicePlatform(userAgent?: string): DevicePlatform {
  const ua = (
    userAgent ??
    (typeof navigator !== "undefined" ? navigator.userAgent : "")
  ).toLowerCase();

  if (!ua) return "web";
  if (ua.includes("tizen") || ua.includes("smart-tv") || ua.includes("samsungbrowser") && ua.includes("tv")) {
    return "tizen";
  }
  if (ua.includes("webos") || ua.includes("web0s") || ua.includes("netcast")) {
    return "webos";
  }
  if (ua.includes("aft") || ua.includes("firetv") || ua.includes("vegaos") || ua.includes("silk") && ua.includes("tv")) {
    return "fire_tv";
  }
  if (ua.includes("appletv") || ua.includes("tvos")) {
    return "tvos";
  }
  if (ua.includes("android") && (ua.includes("tv") || ua.includes("googletv") || ua.includes("bravia") || ua.includes("shield"))) {
    return "android_tv";
  }
  if (ua.includes("iphone") || ua.includes("ipad") || ua.includes("ipod")) {
    return "ios";
  }
  if (ua.includes("android")) {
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
}): PlatformCapabilities {
  const platform = detectDevicePlatform(opts?.userAgent);
  const isTenFootTv =
    platform === "android_tv" ||
    platform === "tizen" ||
    platform === "webos" ||
    platform === "fire_tv" ||
    platform === "tvos";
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
