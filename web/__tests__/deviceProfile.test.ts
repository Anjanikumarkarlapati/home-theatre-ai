import { describe, expect, it } from "vitest";
import {
  detectDeviceProfile,
  isDedicatedTvRemoteKeyEvent,
  parseTvQueryOverride,
  parseTvQueryTriState,
} from "../lib/deviceProfile";
import { detectDevicePlatform, getPlatformCapabilities } from "../lib/platformAdapter";

describe("deviceProfile multi-ecosystem detection & voiceMode routing", () => {
  it("classifies Smart TV ecosystems and routes voice through phone_remote", () => {
    const tvCases: Array<[string, string, number, number]> = [
      ["Mozilla/5.0 (Linux; Android 12; BRAVIA 4K) AppleWebKit/537.36", "android-tv", 1920, 1080],
      ["Mozilla/5.0 (Linux; Android 12; Chromecast GoogleTV) AppleWebKit/537.36", "google-tv", 1920, 1080],
      ["Mozilla/5.0 (Linux; Android 9; AFTMM Build/NS6281) AppleWebKit/537.36", "fire-tv", 1280, 720],
      ["Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36", "tizen", 1920, 1080],
      ["Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36", "webos", 3840, 2160],
      ["Mozilla/5.0 (AppleTV14,1; CPU OS 17_0 like Mac OS X) tvOS", "apple-tv", 1920, 1080],
    ];

    for (const [ua, expectedEco, w, h] of tvCases) {
      const profile = detectDeviceProfile(ua, w, h);
      expect(profile.ecosystem).toBe(expectedEco);
      expect(profile.isTv).toBe(true);
      expect(profile.formFactor).toBe("tv");
      expect(profile.inputModality).toBe("dpad");
      expect(profile.voiceMode).toBe("phone_remote");
      expect(profile.overscanX).toBe(w >= 1920 ? 80 : 64);
      expect(profile.overscanY).toBe(w >= 1920 ? 60 : 36);
    }
  });

  it("supports ?tv=1 query override and Android bridge flag", () => {
    expect(parseTvQueryOverride("?tv=1")).toBe(true);
    expect(parseTvQueryOverride("?foo=bar&tv=true")).toBe(true);
    expect(parseTvQueryOverride("?tv=0")).toBe(false);

    const viaQuery = detectDeviceProfile("Mozilla/5.0 (Windows NT 10.0)", 1280, 720, { forceTv: true });
    expect(viaQuery.isTv).toBe(true);
    expect(viaQuery.voiceMode).toBe("phone_remote");

    const viaBridge = detectDeviceProfile("Mozilla/5.0", 1920, 1080, { hasAndroidBridge: true });
    expect(viaBridge.isTv).toBe(true);
    expect(viaBridge.ecosystem).toBe("android-tv");
    expect(viaBridge.voiceMode).toBe("phone_remote");
  });

  it("classifies mobile phones, tablets, foldables, laptops, and ultrawides with built_in_mic voiceMode", () => {
    const iphone = detectDeviceProfile(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
      390,
      844,
      { pointerCoarse: true }
    );
    expect(iphone.ecosystem).toBe("ios");
    expect(iphone.formFactor).toBe("mobile");
    expect(iphone.isTv).toBe(false);
    expect(iphone.voiceMode).toBe("built_in_mic");

    const androidPhone = detectDeviceProfile(
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36",
      360,
      800,
      { pointerCoarse: true }
    );
    expect(androidPhone.ecosystem).toBe("android-mobile");
    expect(androidPhone.formFactor).toBe("mobile");
    expect(androidPhone.voiceMode).toBe("built_in_mic");

    const ipad = detectDeviceProfile(
      "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
      768,
      1024,
      { pointerCoarse: true }
    );
    expect(ipad.ecosystem).toBe("ipados");
    expect(ipad.formFactor).toBe("tablet");
    expect(ipad.voiceMode).toBe("built_in_mic");

    const foldable = detectDeviceProfile(
      "Mozilla/5.0 (Linux; Android 14; SM-F946B) AppleWebKit/537.36",
      960,
      840,
      { pointerCoarse: true, maxTouchPoints: 5 }
    );
    expect(foldable.formFactor).toBe("foldable");
    expect(foldable.isFoldable).toBe(true);
    expect(foldable.voiceMode).toBe("built_in_mic");

    const macLaptop = detectDeviceProfile(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      1440,
      900
    );
    expect(macLaptop.ecosystem).toBe("macos");
    expect(macLaptop.formFactor).toBe("desktop");
    expect(macLaptop.inputModality).toBe("pointer");
    expect(macLaptop.voiceMode).toBe("built_in_mic");

    const ultrawide = detectDeviceProfile(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      2560,
      1080
    );
    expect(ultrawide.ecosystem).toBe("windows");
    expect(ultrawide.formFactor).toBe("ultrawide");
    expect(ultrawide.isUltrawide).toBe(true);
    expect(ultrawide.voiceMode).toBe("built_in_mic");
  });

  it("auto-detects Roku, VIDAA, generic hardware Smart TVs, remote keys, and respects force-off override", () => {
    const roku = detectDeviceProfile("Roku/DVP-12.5 (12.5.0.4178-CR)", 1920, 1080);
    expect(roku.isTv).toBe(true);
    expect(roku.ecosystem).toBe("roku-tv");
    expect(roku.tvDetectionSource).toBe("ua");

    const vidaa = detectDeviceProfile("Mozilla/5.0 (Linux; VIDAA 6.0; Hisense)", 3840, 2160);
    expect(vidaa.isTv).toBe(true);
    expect(vidaa.ecosystem).toBe("vidaa-tv");
    expect(vidaa.autoDetectedTv).toBe(true);

    // Generic Android TV Chromium without "TV" or "Mobile" in UA, 0 touch points, hover: none, 16:9
    const genericHardwareTv = detectDeviceProfile(
      "Mozilla/5.0 (Linux; Android 12; Build/STTE) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
      1920,
      1080,
      { maxTouchPoints: 0, hoverNone: true, pointerCoarse: true }
    );
    expect(genericHardwareTv.isTv).toBe(true);
    expect(genericHardwareTv.autoDetectedTv).toBe(true);
    expect(genericHardwareTv.tvDetectionSource).toBe("hardware");
    expect(genericHardwareTv.voiceMode).toBe("phone_remote");

    // Runtime TV remote key sensing switches a generic desktop browser into TV Mode unless force-off
    const remoteSensed = detectDeviceProfile(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
      1920,
      1080,
      { remoteKeyDetected: true }
    );
    expect(remoteSensed.isTv).toBe(true);
    expect(remoteSensed.tvDetectionSource).toBe("remote-key");

    // Manual force-off overrides auto-detected TV cleanly
    const forcedOff = detectDeviceProfile(
      "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36",
      1920,
      1080,
      { tvOverride: "force-off" }
    );
    expect(forcedOff.autoDetectedTv).toBe(true);
    expect(forcedOff.isTv).toBe(false);
    expect(forcedOff.tvDetectionSource).toBe("manual");

    expect(parseTvQueryTriState("?tv=0")).toBe(false);
    expect(parseTvQueryTriState("?tv=1")).toBe(true);
    expect(parseTvQueryTriState("?lang=te")).toBeNull();

    expect(isDedicatedTvRemoteKeyEvent("GoBack")).toBe(true);
    expect(isDedicatedTvRemoteKeyEvent("Unidentified", 23)).toBe(true); // Android DPAD_CENTER
    expect(isDedicatedTvRemoteKeyEvent("Unidentified", 10009)).toBe(true); // Tizen Return
    expect(isDedicatedTvRemoteKeyEvent("Unidentified", 461)).toBe(true); // webOS Back
    expect(isDedicatedTvRemoteKeyEvent("ArrowDown", 40)).toBe(false); // Normal desktop arrow shouldn't false-trigger
    expect(isDedicatedTvRemoteKeyEvent("Enter", 13)).toBe(false);
  });

  it("keeps platformAdapter in parity across Roku, VIDAA, consoles, HarmonyOS, and iPadOS desktop UA", () => {
    expect(detectDevicePlatform("Roku/DVP-12.5")).toBe("roku_tv");
    expect(getPlatformCapabilities({ userAgent: "Roku/DVP-12.5" }).isTenFootTv).toBe(true);
    expect(detectDevicePlatform("Mozilla/5.0 (Linux; VIDAA 6.0; Hisense)")).toBe("vidaa_tv");
    expect(detectDevicePlatform("Mozilla/5.0 (PlayStation 5/8.0)")).toBe("smart_tv");
    expect(getPlatformCapabilities({ userAgent: "Mozilla/5.0 (Xbox; Xbox One)" }).isTenFootTv).toBe(true);
    expect(detectDevicePlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", { maxTouchPoints: 5 })).toBe("ios");
    expect(getPlatformCapabilities({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 }).recommendedShareFlow).toBe("ios_shortcut_or_native");
    expect(detectDevicePlatform("Mozilla/5.0 (Linux; HarmonyOS 4.0; HUAWEI)")).toBe("android");

    const surface = detectDeviceProfile("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 1440, 960, { maxTouchPoints: 10 });
    expect(surface.isTouch).toBe(true);
    expect(surface.voiceMode).toBe("built_in_mic");
  });
});
