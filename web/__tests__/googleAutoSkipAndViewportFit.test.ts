import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findOrCreateGoogleProfile } from "@/lib/neonAuth";
import {
  clearGoogleOfflineCache,
  createGuestProfile,
  getRememberedGoogleProfileId,
  getUnlockedProfileId,
  loadProfiles,
  resolveInitialUnlockedProfileId,
  saveProfiles,
  setRememberedGoogleProfileId,
  setUnlockedProfileId,
} from "@/lib/profileStore";

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => map.clear(),
    key: (idx: number) => Array.from(map.keys())[idx] ?? null,
    get length() {
      return map.size;
    },
  };
}

const ORIGINAL_WINDOW = globalThis.window;

describe("Google auto-skip login gate & multi-device viewport fit", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: {
        localStorage: createMemoryStorage(),
        sessionStorage: createMemoryStorage(),
      },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: ORIGINAL_WINDOW,
      configurable: true,
      writable: true,
    });
  });

  it("auto-skips ProfileGate on new tab or browser restart once signed into Google without storing tokens", () => {
    const guest = createGuestProfile("Guest Viewer");
    const google = findOrCreateGoogleProfile([], {
      id: "google_uid_42",
      email: "cinema@gmail.com",
      name: "Cinema Fan",
    }).profile;

    saveProfiles([guest, google]);
    setRememberedGoogleProfileId(google.id);
    // Simulate closing the browser / opening a fresh tab (empty sessionStorage)
    window.sessionStorage.clear();

    const reloaded = loadProfiles();
    const initialId = resolveInitialUnlockedProfileId(reloaded);

    expect(initialId).toBe(google.id);
    expect(getUnlockedProfileId()).toBe(google.id);
    expect(getRememberedGoogleProfileId()).toBe(google.id);

    // Ensure zero JWTs or secret tokens are persisted in Web Storage
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i) || "";
      const v = window.localStorage.getItem(k) || "";
      expect(v).not.toMatch(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    }
  });

  it("auto-restores an already cached Google profile even before remembered key existed", () => {
    const guest = createGuestProfile("Local Guest");
    const google = findOrCreateGoogleProfile([], {
      id: "google_uid_legacy",
      email: "returning@gmail.com",
      name: "Returning User",
    }).profile;

    saveProfiles([guest, google]);
    window.sessionStorage.clear();
    expect(getRememberedGoogleProfileId()).toBeNull();

    const initialId = resolveInitialUnlockedProfileId(loadProfiles());
    expect(initialId).toBe(google.id);
    expect(getRememberedGoogleProfileId()).toBe(google.id);
  });

  it("shows ProfileGate again after explicit Sign Out / Switch Account", () => {
    const guest = createGuestProfile("Local Guest");
    const google = findOrCreateGoogleProfile([], {
      id: "google_uid_signout",
      email: "signout@gmail.com",
      name: "Sign Out User",
    }).profile;

    saveProfiles([guest, google]);
    setRememberedGoogleProfileId(google.id);
    setUnlockedProfileId(google.id);

    // Explicit Sign Out / Switch Account sequence
    clearGoogleOfflineCache();
    setUnlockedProfileId(null);

    expect(getRememberedGoogleProfileId()).toBeNull();
    expect(getUnlockedProfileId()).toBeNull();
    expect(resolveInitialUnlockedProfileId(loadProfiles())).toBeNull();
  });

  it("respects an explicit Guest selection already unlocked in the active tab", () => {
    const guest = createGuestProfile("Active Tab Guest");
    const google = findOrCreateGoogleProfile([], {
      id: "google_uid_tab",
      email: "tab@gmail.com",
      name: "Tab User",
    }).profile;

    saveProfiles([guest, google]);
    setRememberedGoogleProfileId(google.id);
    setUnlockedProfileId(guest.id);

    expect(resolveInitialUnlockedProfileId(loadProfiles())).toBe(guest.id);
  });

  it("keeps ProfileGate compact and safe from flex top-clipping on laptops and phones", () => {
    const gateSrc = readFileSync(path.resolve(process.cwd(), "components/ProfileGate.tsx"), "utf8");
    expect(gateSrc).toContain("h-dvh w-full flex-col items-center overflow-x-hidden overflow-y-auto");
    expect(gateSrc).not.toContain('isTv ? "py-6" : "justify-center py-10"');
    expect(gateSrc).not.toContain("sm:h-32 sm:w-32");
    expect(gateSrc).toContain("lg:h-[84px] lg:w-[84px]");
  });

  it("defines height-aware dvh hero clamps and short-laptop / compact-phone viewport rules", () => {
    const cssSrc = readFileSync(path.resolve(process.cwd(), "app/globals.css"), "utf8");
    expect(cssSrc).toContain("@media (max-width: 375px)");
    expect(cssSrc).toContain("@media (min-width: 768px) and (max-height: 800px)");
    expect(cssSrc).toContain("@media (min-width: 768px) and (max-height: 660px)");
    expect(cssSrc).toContain("min-height: 100dvh;");
    expect(cssSrc).toContain("clamp(244px, 41dvh, 328px)");
  });
});
