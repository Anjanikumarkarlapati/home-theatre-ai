# Cross-Platform & Universal Device Architecture Research

> Grounded against `Anjanikumarkarlapati/home-theatre-ai` (`c978b42`) and sources ingested into the **Research** NotebookLM workspace (`notebooks/c378d730-701a-4956-9f96-d109304d1b64`).

## 1. Executive Summary

Home Theatre AI currently runs as a Next.js 16 App Router app (`web/`) with dual static-export / server-route support, a FastAPI backend (`backend/`), Neon Postgres (`neon/schema.sql`), and a minimal PWA (`web/app/manifest.ts`, `web/public/sw.js`).

To run reliably across **every major device ecosystem** (iOS, iPadOS, Android phones/tablets, Windows/macOS/Linux desktops, Android TV/Google TV, Samsung Tizen, LG webOS, Fire TV/Vega OS, and Apple tvOS), the project should **not** rewrite its UI per platform. Instead, keep the single React/TypeScript core in `web/` and wrap it behind thin, platform-specific shells where OS sandboxes block pure PWAs:

1. **Web & Desktop (Chrome/Edge/Safari/Firefox + Tauri 2.0 optional)**: Keep the responsive Next.js PWA as Tier 1. Add Tauri 2.0 only if native desktop tray/shortcuts/deep-link handling is needed.
2. **Mobile (Android + iOS)**: Keep the PWA for instant zero-install access, and add a thin **Capacitor (v8+)** shell for App Store / Play Store distribution and native **iOS Share Extension** + **Android Intent Filter** support (critical for social-link capture on iOS).
3. **Smart TVs (10-foot UI)**: Split into two runtime tracks:
   - **Web-engine TVs** (Samsung Tizen 10+, LG webOS 26+, VIDAA): Package the static web export with strict D-pad spatial navigation and reduced DOM/animation budgets.
   - **Native TV outliers** (Android TV / Google TV, Fire TV / Vega OS, Apple tvOS): Keep thin native launcher/shell wrappers for hardware DRM, voice mic, and OS-level remote key handling.

---

## 2. Device & Ecosystem Compatibility Matrix (2026)

| Platform | Runtime / Engine | Installable PWA? | Incoming Share Sheet? | Input Model | Recommended Packaging |
| --- | --- | --- | --- | --- | --- |
| **Android Mobile / Tablet** | Chrome / Blink | Yes | Yes (`share_target` GET & POST multipart) | Touch + voice | PWA (Tier 1) + Capacitor wrapper (optional) |
| **iOS / iPadOS** | Safari / WebKit (mandatory engine) | Partial (Add to Home Screen) | **No** (WebKit does not support `share_target`) | Touch + voice | **Capacitor v8+** + Swift Share Extension (or Apple Shortcuts fallback) |
| **Desktop (Win / macOS / Linux)** | Chrome, Edge, Safari, Firefox | Yes | Limited (OS-dependent) | Mouse, keyboard, trackpad | PWA (Tier 1) + optional Tauri 2.0 |
| **Samsung Tizen (10+)** | Chromium-based (M130+) | No standard browser PWA flow | N/A | D-pad (`VK_*` keys) + remote | Packaged Tizen Web App (`.wgt`) |
| **LG webOS (26+)** | Chromium-based (132+) | No standard browser PWA flow | N/A | D-pad + Magic Remote pointer | Packaged webOS Web App (`.ipk`) |
| **Android TV / Google TV** | Android OS / WebView (sparingly) | No | N/A | D-pad + Back + Voice mic | Thin Kotlin / Jetpack Compose wrapper (or WebView shell) |
| **Amazon Fire TV** | Legacy Fire OS (Android) migrating to **Vega OS** | No | N/A | D-pad + Alexa/Voice | Fire OS APK (legacy) / React Native + W3C Media API (Vega OS) |
| **Apple tvOS** | tvOS (restricted WebKit) | No | N/A | Siri Remote focus engine | Thin Swift / SwiftUI client |

---

## 3. Native Wrapper Comparison: Capacitor vs React Native vs Tauri 2.0

| Criterion | Capacitor (v8+) | React Native (New Arch) | Tauri 2.0 |
| --- | --- | --- | --- |
| **Reuses `web/` Next.js UI** | **Yes (100%)** | No (requires UI rewrite) | **Yes (100%)** |
| **iOS & Android Mobile** | First-class | First-class | Supported (newer mobile plugin ecosystem) |
| **Desktop (Win/macOS/Linux)** | Secondary / community | Secondary / fragile | **First-class (tiny binary, Rust core)** |
| **iOS Share Extension** | Native Swift target + App Groups | Native Swift target + App Groups (avoid booting Hermes in extension) | Native Swift target + App Groups via plugin |
| **Bundle / Memory Overhead** | Small-medium (system WebView) | Medium-large (bundles Hermes + native bridge) | Very small (system WebView + Rust) |
| **Best Fit for Home Theatre AI** | **Best for Mobile (iOS/Android)** | Not recommended (duplicates UI) | **Best for Desktop companion app** |

> **Key architectural invariant for iOS Share Extensions**: iOS runs Share Extensions in a separate sandboxed process (~120 MB RAM limit) with no direct access to the main app WebView. Always write the Share Extension in lightweight **Swift** using **App Groups (`UserDefaults` / shared container)** to queue incoming URLs/screenshots, then drain the queue on main-app launch or via a background API POST.

---

## 4. 10-Foot Smart TV & D-Pad Engineering Standards

1. **Spatial Navigation Without Focus Traps**:
   - Compute nearest-neighbor focus strictly among visible, interactive DOM nodes on `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Enter`/`Select`, and `Back`/`Escape`.
   - Maintain a focus restoration stack when opening/closing modals, filters, and detail drawers so users never drop to `document.body`.
   - Support both standard `KeyboardEvent.key` values and legacy Smart TV `keyCode` constants (`37`–`40`, `13`, `10009` Tizen Back, `461` webOS Back).
2. **Performance on Low-End TV SoCs**:
   - Keep active rail DOM nodes virtualized or windowed; avoid large unmounted-yet-rendered grids.
   - Prefer GPU-composited `transform`/`opacity` animations over `filter: blur()` or `backdrop-filter` loops on older Tizen/webOS TVs.
3. **Accessibility Compliance**:
   - Ensure high-contrast focus rings (`>= 3:1` against `#141414`), ARIA landmarks, `prefers-reduced-motion` support, and full keyboard/D-pad reachability for every control (aligned with modern accessibility regulations such as the European Accessibility Act).
4. **Decoupled Platform Adapter Layer**:
   - Isolate storage (`localStorage` vs Capacitor Preferences / App Groups), deep-linking (`https://` OTT links vs Android intents / TV schemes), haptic/audio cues, and back-button handling behind a single typed interface (`web/lib/platformAdapter.ts`).

---

## 5. Implementation Status vs Research Matrix (`5673503`)

| Area | Current State (`5673503`) | Remaining / Future Step |
| --- | --- | --- |
| **Device & Ecosystem Detection** (`deviceProfile.ts` + `platformAdapter.ts`) | **Shipped.** Covers Android TV, Google TV, Fire TV, Samsung Tizen, LG webOS, Apple TV, Roku TV, Hisense VIDAA, PlayStation/Xbox/Vizio/SmartCast, iOS/iPadOS (incl. desktop-mode UAs), Android/HarmonyOS phones & foldables, and Windows/macOS/Linux/ChromeOS (incl. touch 2-in-1s). | Native store shells where OS sandboxes block PWAs. |
| **PWA Manifest & Safe Areas** (`manifest.ts`, `layout.tsx`, `globals.css`) | **Shipped.** `viewportFit: "cover"`, `colorScheme: "dark"`, `formatDetection` disabled, landscape `env(safe-area-inset-left/right)`, `touch-action: manipulation`, GET `share_target`. | Optional `POST` `multipart/form-data` `params.files` (`image/*`) handler in `sw.js` for direct Android screenshot sharing. |
| **Service Worker** (`web/public/sw.js`) | **Shipped.** `ht-pwa-shell-v2` + `ht-pwa-data-v2` stale-while-revalidate for split `/data/*.json` catalogs. | Optional Background Sync queue flush for offline mutations. |
| **iOS Share Sheet** | Paste/Shortcuts guidance in UI (`ios_shortcut_or_native`). | **Capacitor v8+** + Swift Share Extension (App Groups) for native App Store distribution. |
| **Smart TV Packaging** | `android-tv-app/` restored (APK workflow green); `spatialNav.ts` handles Tizen `10009`, webOS `461`, Android `4`/`GoBack`. | Package static export as `.wgt` (Tizen) / `.ipk` (webOS) if storefront distribution is wanted. |
| **Device Matrix QA** | `deviceProfile.test.ts`, `spatialNav.test.ts`, `test_nextjs_parity.py` (`390x844`, `768x1024`, `1024x768`, `1280x720`, `1440x900`, `2560x1080` + `.ht-tv-mode` zero-blur), and `CD (live smoke)`. | Real-hardware checks on physical Tizen/webOS/Fire TV/iPhone/iPad devices. |

---

## 6. Phased Implementation Roadmap

- **Phase 1 (Zero Native Code, Immediate)**: Upgrade `web/public/sw.js` (catalog SWR + offline fallback), add `platformAdapter.ts` (TV Back keyCodes + capability detection), and publish an **Apple Shortcuts** share recipe for iOS users.
- **Phase 2 (Native Mobile Share Sheet)**: Wrap `web/` static export with **Capacitor v8+** (`ios/` + `android/`), implement Swift Share Extension + App Groups on iOS and `ACTION_SEND` intent filter on Android for both URLs and screenshots.
- **Phase 3 (Desktop & Smart TV Storefronts)**: Optional **Tauri 2.0** desktop build for Win/macOS/Linux; package static export for **Samsung Tizen** / **LG webOS**; keep thin native wrappers for **Android TV / Fire TV (Vega OS)** and **tvOS** as needed.

---

## 7. Primary Sources & References

- [MDN Web Docs — `share_target` Manifest Member](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/share_target)
- [Apple Developer — App Extension Programming Guide: Share Extensions](https://developer.apple.com/library/archive/documentation/General/Conceptual/ExtensibilityPG/Share.html)
- [Android Developers — TV Navigation & D-pad Focus](https://developer.android.com/training/tv/start/navigation)
- [Tauri v2 Documentation — Mobile & Desktop Overview](https://v2.tauri.app/start/)
- [web.dev — Web Share API](https://web.dev/articles/web-share)
- [Capacitor Documentation — Cross-Platform Web-to-Native Runtime](https://capacitorjs.com/docs)

## 8. 2026-12-26 Primary-Source Verification Addendum

- **NotebookLM MCP Check:** `gemini-notebook` (`notebooks/c378d730-701a-4956-9f96-d109304d1b64`) returned `Unauthorized` (expired `ya29.` OAuth token; `ask_notebook` gated). No unverified NotebookLM claims were added.
- **Primary-Source Web Check (W3C Web Share Target, Dec 2026):**
  - **Chrome for Android & Samsung Internet:** Full `share_target` support (HTTPS + installed PWA required).
  - **Safari / iOS & iPadOS:** **No** Web Share Target support (outgoing `navigator.share` only; incoming share sheet requires Capacitor + Swift Share Extension or Apple Shortcuts).
  - **LG webOS & Samsung Tizen:** **No** standard Chromium PWA Web Share Target support; packaged `.ipk`/`.wgt` wrappers do not expose OS-level share sheets.
  - **Android TV WebView:** Embedder-dependent; keep `android-tv-app/` focused on HTTPS-only D-pad browsing + OTT intent launches.
- **Research vs Tested Boundary:** The table above summarizes primary documentation only; physical iPhone, Android share-sheet, LG webOS, Samsung Tizen, and Android TV hardware tests are tracked separately as `NOT_RUN` in [FULL_STATE_VERIFICATION_MATRIX.md](FULL_STATE_VERIFICATION_MATRIX.md).
