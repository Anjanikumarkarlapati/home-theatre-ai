# REA Static Analysis & Exposure Audit: `home-theatre-ai` & `ProjectivyLauncher`

> Date: 2026-12-21  
> Scope: Read-only static inspection of `HomeTheatreAI_v332.apk`, `ProjectivyLauncher-4.74.apk`, and `home-theatre-ai/index.html` (with read-only cross-checks against `android-tv-app/src/com/hometheatre/ai/tv/MainActivity.java`, `voice-config.js`, and `.gitignore` / `git ls-files`).  
> Policy note: `ProjectivyLauncher-4.74.apk` inspection was strictly limited to archive metadata, signing metadata, and binary `AndroidManifest.xml` declarations; DEX bytecode was not decompiled or disassembled.

---

## 1. Tooling Status (REA MCP & CLI Fallback)

- **`rea` MCP server:** Not registered in this session.
- **REA CLI fallback attempt:** Executed `npx -y rea-agents@latest --help` from an isolated scratch directory outside the repository (`C:\Users\anjan\.gemini\antigravity\brain\40e11f2f-282d-4652-a6ed-1f1d4f712baf\scratch`). It resolved `rea-agents@7.2.0` and exited with code `1` (duration `2m30s`):

```text
npm warn EBADENGINE Unsupported engine {
npm warn EBADENGINE   package: 'rea-agents@7.2.0',
npm warn EBADENGINE   required: { node: '^22.23.4 || ^24.22.1 || >=26.12.1' },
npm warn EBADENGINE   current: { node: 'v24.13.1', npm: '11.8.0' }
npm warn EBADENGINE }
npm warn deprecated prebuild-install@7.1.3: No longer maintained. Please contact the author of the relevant native addon; alternatives are available.
REA requires Node.js 22.x (>=22.23.4), 24.x (>=24.22.1), 26.12.1+; this process runs Node.js 24.13.1. Install a supported release, then retry.
```

- **Local Android SDK CLI tools:** `apksigner`, `keytool`, `aapt`, `aapt2`, `jarsigner`, and `openssl` were not on `PATH`.
- **Fallback inspection used:** Read-only Python scripts (`zipfile`, binary AXML chunk decoder, `cryptography` PKCS#7/X.509 parser, APK Signing Block 42 header reader, regex/JSON static scanner for HTML/JS, and `classes.dex` ASCII string inventory for `HomeTheatreAI_v332.apk` only). No REA Evidence IDs were generated or fabricated.
- **To enable REA CLI locally:** Upgrade Node.js to `24.22.1+` (or `22.23.4+` / `26.12.1+`) and re-run `npx -y rea-agents@latest <subcommand> <abs-path> --json` from outside the target repo.

---

## 2. Observations (Verified Static Facts)

### 2.1 Artifact Inventory & Integrity

| Artifact | Bytes | Entries | Uncompressed Bytes | SHA-256 |
| --- | ---: | ---: | ---: | --- |
| `home-theatre-ai\HomeTheatreAI_v332.apk` | `21,053` | `8` | `27,329` | `94fb701b6363b755dc99600627be9096534fe055b016b18493d55e8a19af3527` |
| `ProjectivyLauncher-4.74.apk` | `11,488,308` | `1,176` | `16,581,221` | `754b13d8ed9cf12d1b42c99c0e79c41a61e4516ec36d0710ce3d8f6283e509fc` |
| `home-theatre-ai\index.html` | `7,077,211` | n/a | `7,077,211` | `b024c599a62759041d459fe8a81a4de9d4635bf539a076da0ab030039543bd88` |

### 2.2 APK Signing & Certificates (Fallback Binary Parser)

| Field | `HomeTheatreAI_v332.apk` | `ProjectivyLauncher-4.74.apk` |
| --- | --- | --- |
| JAR v1 files | `META-INF/HOMETHEA.SF`, `HOMETHEA.RSA`, `MANIFEST.MF` | `META-INF/CERT.SF`, `CERT.RSA`, `MANIFEST.MF` |
| APK Sig Block 42 | Present (`cd_offset=20480`, `eocd=21031`) | Present (`cd_offset=11412724`, `eocd=11488286`) |
| Sig Block IDs | `0x7109871a` (v2, `1539 B`), `0xf05368c0` (v3, `1539 B`), `0x42726577` (verity pad, `950 B`) | `0x7109871a` (v2, `1555 B`), `0x504b4453` (dep metadata, `12238 B`), `0x42726577` (verity pad, `2523 B`) |
| Cert Subject = Issuer | `CN=Home Theatre AI,OU=TV,O=Personal,L=Local,ST=TG,C=IN` | `CN=Despesse Mickael,OU=Unknown,O=Unknown,L=Villeurbanne,ST=Unknown,C=FR` |
| Serial | `0x1246a5f090006050` | `0x4d80c6db` |
| Sig Algorithm | `sha384WithRSAEncryption` | `sha256WithRSAEncryption` |
| Validity (UTC) | `2026-11-30` to `2054-04-17` | `2012-08-21` to `2040-01-07` |
| Cert SHA-256 FP | `3507ef1bd3b8473b7df70e95f230f2a1b3bc4c243097b199b0664d064c4cb305` | `f6697bf4082ee97511e4de07863193884a015b7ab5860430321bda1042b0aadd` |

### 2.3 `HomeTheatreAI_v332.apk` Static Inspection

- **Zip layout (8 entries):** `AndroidManifest.xml` (`5,512 B`), `classes.dex` (`16,264 B`), `resources.arsc` (`844 B`), `res/drawable/ic_launcher.xml` (`972 B`), `res/drawable/tv_banner.xml` (`1,288 B`), plus the 3 `META-INF/` signature files.
- **Manifest metadata:**
  - `package="com.hometheatre.ai.tv"`, `versionCode="9"`, `versionName="3.3.2"`
  - `minSdkVersion="24"`, `targetSdkVersion="34"`, `compileSdkVersion="37"` (`DEV`)
  - `<uses-feature>`: `android.hardware.touchscreen` (`required="false"`), `android.software.leanback` (`required="false"`)
  - `<uses-permission>`: `INTERNET`, `ACCESS_NETWORK_STATE` (only 2 permissions; minimal footprint).
  - `<application>`: `allowBackup="false"`, `usesCleartextTraffic="false"`, `hardwareAccelerated="true"`, banner + icon set.
  - Single exported component: `.MainActivity` (`launchMode="2"` = `singleTask`, `exported="true"`) with `ACTION_MAIN` + `LAUNCHER` + `LEANBACK_LAUNCHER`.
  - `<queries>`: 16 explicit packages (`com.netflix.ninja`, `com.amazon.amazonvideo.livingroom`, `com.amazon.avod.thirdpartyclient`, `in.startv.hotstar`, `com.jio.media.stb.ondemand`, `com.sonyliv`, `ahaflix.tv`, `com.graymatrix.did`, `com.zee5.aosp`, `com.suntv.sunnxt`, `com.etvwin.mobile`, `com.etvwin.tv`, `com.google.android.youtube.tv`, `com.mediatek.wwtv.tvcenter`, `com.android.tv.settings`, `com.tvlauncher`) + 1 intent (`android.speech.action.RECOGNIZE_SPEECH`).
- **`classes.dex` architectural string inventory:** Confirms a single WebView wrapper loading `https://anjanikumarkarlapati.github.io/home-theatre-ai/?v=` with User-Agent suffix `HomeTheatreTV/3.3.2`, JS bridge `HTAndroidBridge` (`MainActivity$OttBridge`), and WebSettings calls for `setJavaScriptEnabled`, `setAllowFileAccess`, `setAllowContentAccess`, `setAllowFileAccessFromFileURLs`, `setAllowUniversalAccessFromFileURLs`, `setMixedContentMode`, and `setSafeBrowsingEnabled`.
- **Cross-check with local source (`android-tv-app/src/com/hometheatre/ai/tv/MainActivity.java`):**
  - Positive controls confirmed at lines `114-127`, `152-158`, `224-263`: file/content access disabled, `MIXED_CONTENT_NEVER_ALLOW`, `setSafeBrowsingEnabled(true)`, `trusted()` origin check (`https` + `PAGES_HOST`), `ALLOWED_TV_APPS` allowlist.
  - **Version drift:** Built `HomeTheatreAI_v332.apk` reports `HomeTheatreTV/3.3.2`, while `MainActivity.java:120` sets `HomeTheatreTV/3.3.3`.
  - **Missing path check in `OttBridge.trusted()` (`MainActivity.java:152-158`) and `handleUri()` (`MainActivity.java:231`):** Checks `scheme == "https"` and `host == "anjanikumarkarlapati.github.io"`, without checking path prefix `/home-theatre-ai/`.
  - **Unknown-scheme fallthrough (`MainActivity.java:262`):** `handleUri()` blocks `http` and non-allowlisted `https` URLs, but returns `false` for unrecognized schemes (leaving handling to WebView defaults).
  - **Package visibility & allowlist mismatch vs `index.html` catalog:** 4 OTT packages present in `index.html` `#ht-catalog-data` are absent from both `HomeTheatreAI_v332.apk` `<queries>` and `MainActivity.java:41-58` `ALLOWED_TV_APPS`:
    - `com.apple.atve.androidtv.appletv` (Apple TV: `30` actions)
    - `com.vodafone.vodafoneplay` (Vi Movies & TV: `12` actions)
    - `com.mubi` (MUBI: `3` actions)
    - `com.lionsgateplay.tv` (Lionsgate Play: `2` actions)
    - Total affected catalog actions: **`47`** (`3.4%` of `1,383` OTT actions).
- **Repository release-key hygiene (`git ls-files` + `.gitignore`):**
  - `android-tv-app/tv-release.keystore` (`2,738 B`) **is tracked in Git** (confirmed at `HEAD` `ebbedb9`; `.gitignore:13` contains `!android-tv-app/tv-release.keystore` intentionally for CI update continuity).
  - `HomeTheatreAI*.apk` and `.env` are git-ignored (`.gitignore:1`, `.gitignore:16-17`); 6 local APK artifacts exist in the working directory (`HomeTheatreAI.apk`, `HomeTheatreAI_signed_secrets.apk`, `HomeTheatreAI_v33.apk`, `HomeTheatreAI_v331.apk`, `HomeTheatreAI_v331b.apk`, `HomeTheatreAI_v332.apk`).

### 2.4 `ProjectivyLauncher-4.74.apk` Static Metadata & Manifest Comparison

- **Build & inventory:** `package="com.spocky.projengmenu"`, `versionCode="101"`, `versionName="4.74"`, `minSdkVersion="23"`, `targetSdkVersion="37"`, `compileSdkVersion="37"`, `AGP 9.5.2`, `META-INF/version-control-info.textproto` git revision `4cd400ffef8cc3109defa0f663b000135abdd7b1`.
  - Code/native footprint: `classes.dex` (`3.77 MB`), `classes2.dex` (`3.63 MB`), `classes3.dex` (`0.54 MB`), 12 `.so` files across 4 ABIs (`libanimation-decoder-gif.so`, `libdatastore_shared_counter.so`, `libptutils.so`).
  - Media/theme footprint: `838` XML, `177` PNG, `24` MP4, `15` WebP, `7` Lottie, `4` `.pltheme`, `4` TTF.
- **Manifest component counts:** `59` `<activity>`, `41` `<intent-filter>`, `29` `<meta-data>`, `21` `<uses-permission>`, `16` `<receiver>`, `14` `<package>` (`<queries>`), `13` `<service>`, `9` `<intent>` (`<queries>`), `4` `<provider>`.
- **TV launcher, channel/rail, card, and deep-link declarations:**
  - **HOME launcher registration (`MainActivity`):** `ACTION_MAIN` with categories `DEFAULT`, `LAUNCHER`, `LEANBACK_LAUNCHER`, `HOME`, `LAUNCHER_APP`, `MONKEY`, `fireos.intent.category.MAIN_HOME`, plus `<meta-data android.app.shortcuts>`.
  - **Channels, categories, profiles & side panels:** `ManageChannelsActivity`, `ManageCategoriesActivity`, `CategoryContentSidePanelActivity`, `AllAppsSidePanelActivity`, `NotificationsSidePanelActivity`, `ProfilePickerActivity`.
  - **TV provider / EPG & shortcut permissions:** `READ_TV_LISTINGS`, `com.android.providers.tv.permission.READ_EPG_DATA`, `com.android.providers.tv.permission.WRITE_EPG_DATA`, `com.android.launcher.permission.INSTALL_SHORTCUT`.
  - **Custom intents & plugin surface:**
    - `tv.projectivy.SETTINGS`, `tv.projectivy.NOTIFICATIONS`, `tv.projectivy.ALL_APPS`, `android.intent.action.ALL_APPS`, `tv.projectivy.APPLY_ICONPACK`
    - `android.content.pm.action.CONFIRM_PIN_SHORTCUT` (`PinShortcutActivity`)
    - `<queries>` intent `tv.projectivy.plugin.WALLPAPER_PROVIDER` + exported receiver `WallpaperProviderUpdateReceiver` (`tv.projectivy.plugin.action.WALLPAPER_PROVIDER_UPDATED`)
    - `<queries>` intents for `HOME`, `LAUNCHER`, `LEANBACK_LAUNCHER`, `ACTION_PICK_ICON`, `OPEN_SMART_HOME`
  - **Direct hardware/source shortcuts (disabled by default via `enabled="false"`):** `SourceHDMI1..4Activity`, `SourceAVActivity`, `SourcePopupActivity`, `MediaExplorerActivity`.
  - **Config/theme import deep links:** `VIEW` + `BROWSABLE` filters for `*.plbackup` and `*.pltheme` (`file`/`content`).
- **Security-posture contrast:** `ProjectivyLauncher` declares `usesCleartextTraffic="true"` (with `networkSecurityConfig`), `allowBackup="true"`, custom permission `tv.projectivy.plugin.permission.SEND_WALLPAPER_UPDATE` (`protectionLevel="0x0"` / normal), `REQUEST_INSTALL_PACKAGES`, `BIND_ACCESSIBILITY_SERVICE`, `BIND_NOTIFICATION_LISTENER_SERVICE`, `AD_ID`, and `WallpaperProviderUpdateReceiver` exported without a receiver permission attribute. `HomeTheatreAI_v332.apk` has a substantially smaller attack surface.

### 2.5 `home-theatre-ai/index.html` Composition & Release-Exposure Audit

- **Size & byte breakdown (`7,077,211 B`, `7,058,473` chars, `13,099` lines):**
  - Pre-rendered HTML/SVG/DOM outside `<script>`/`<style>`: **`3,210,179` chars** (`1,547` `<article>`, `11,073` `<span>`, `8,059` `<div>`, `3,172` `<a>`, `1,701` `<button>`, `1,487` `<img>`, `78` `<svg>`).
  - `#ht-catalog-data` JSON: **`3,240,477` chars** (`1,302` titles, `year` range `2000-2026`, `0` titles `< 2000`, `267` items with no OTT actions, `1,383` total actions).
  - Inline JS (`script[5]` `349,319` + `script[6]` `24,376`): **`373,753` chars** extracted to scratch for sink audit.
  - Inline `<style>`: **`119,246` chars**.
  - `#ht-classifier-model` JSON: **`113,508` chars** (keys: `moods`, `labels`, `keywords`, `genre_names`, `genre_priors`, `vocab`, `idf`, `weights`, `intercept`, `stats`).
  - `#ht-menu-data` JSON: **`735` chars** (`11` mood/category pills).
  - `<script type="importmap">`: **`324` chars** (`react@19`, `react-dom@19`, `three@0.169.0`, `@react-three/fiber@9` via `esm.sh`).
  - External script tag: `<script src="voice-config.js">`.
- **Catalog URL schemes vs client validator:**
  - Embedded `#ht-catalog-data` schemes: `web_url:https` (`1,383`), `launch_url:https` (`1,383`), `tv_url:https` (`1,056`), `tv_url:hotstar` (`264`), `tv_url:sunnxt` (`63`).
  - `isSafeHttpsUrl()` enforces `/^https:\/\/[^\s]+$/i`.
  - `isSafeTvUrl()` enforces `/^(https|hotstar|sonyliv|aha|zee5|sunnxt|etvwin):\/\/[^\s]+$/i` — covers all catalog schemes.
- **Secret & credential scan (`index.html` + `voice-config.js`, redacted):**
  - `index.html`: **`0`** matches for Google `AIza...`, OpenAI `sk-...`, literal `Bearer` tokens, GitHub `gh*`, AWS `AKIA`, PEM private keys, `api_key=...`, `?key=...`, hardcoded `localhost`/LAN IPs, or non-TLS `http://` URLs (excluding `www.w3.org`).
  - `voice-config.js` (`2,214 B`, tracked in Git): `supabaseUrl`, `supabaseKey`, `remoteUrl`, `hotlineNumber`, `fixedCode`, `apiBaseUrl`, and `apiToken` are all **empty (`len=0`)**; only `projectId` (`len=21`, non-placeholder) is populated under `HT_NEON_CONFIG`.
- **DOM / JS sink & hardening counts (`index_inline.js`):**
  - `innerHTML` assignments: **`12`** — `10` assign `""` (container clears); `2` assign hardcoded SVG constants (`OTT_ICONS[plat]`, `RATE_STAR_SVG`). No user/catalog HTML interpolation found.
  - `outerHTML`, `document.write`, `insertAdjacentHTML`, `eval`, `new Function`, string `setTimeout`, `postMessage`, `addEventListener("message")`, `dangerouslySetInnerHTML`, `window.open`: **`0`** each.
  - `location.href =`: **`4`** (`3` OTT deep-link/`intent://` launches with `encodeURIComponent`, `1` `"remote.html"`).
  - `fetch()`: **`1`** (`base + "/api/v1/events/batch"` with optional Bearer token from `accessToken || cfg.apiToken`).
  - `localStorage`: **`51`** refs (`13` versioned `KEY` constants + `4` literal keys).
  - `rel="noopener"`: **`3,171`** matches; `target="_blank"`: **`0`** in static HTML.
  - Inline HTML event handler: **`1`** (`<link ... media="print" onload="this.media='all'">` async Google Fonts pattern).
  - **Missing web hardening controls:**
    - `Content-Security-Policy` `<meta>` tag: **`0`**.
    - Subresource Integrity (`integrity=`): **`0`** on dynamically loaded CDN scripts (`qrcode@1.5.4`, unpinned `@supabase/supabase-js@2` on `cdn.jsdelivr.net`) and `<script type="importmap">` (`esm.sh`).
- **Phone-as-mic pairing (`index_inline.js:13548-13696`):**
  - `newPairCode()` generates a **4-digit code using `Math.random()`** (10,000 combinations, non-CSPRNG) for Supabase Realtime broadcast channel `"ht-voice-" + code`, with a 15-minute freshness check and 120-char length cap.
- **Unique external hosts (`19`):** `app.primevideo.com`, `cdn.jsdelivr.net`, `esm.sh`, `fonts.googleapis.com`, `fonts.gstatic.com`, `image.tmdb.org` (`w342`: `2,786`, `w780`: `1,197`), `lionsgateplay.com`, `moviesandtv.myvi.in`, `mubi.com`, `tv.apple.com`, `www.aha.video`, `www.hotstar.com`, `www.netflix.com`, `www.primevideo.com`, `www.sonyliv.com`, `www.sunnxt.com`, `www.w3.org`, `www.youtube.com`, `www.zee5.com`.
- **Static rail inventory:** `26` `<h2>` headings in `index.html` (e.g., `Movies for your taste`, `Continue Watching`, `Just Added · New This Week`, `New Telugu OTT Releases`, `December 2026 Spotlight`, `Trending on X, Instagram Reels & r/tollywood`, mood rails, `Hidden Gems`, `2000s Golden Telugu Classics`, `Your Library`, `Recommended for your taste`, `2026 Monthly Telugu Releases`, `All Titles`, `Profiles & Add / Rate`).

---

## 3. Inferences (Architectural & UX Mapping)

- **Why Projectivy feels native on Android TV vs a WebView shell:** Projectivy integrates directly with Android TV system surfaces (`HOME` category, `READ_EPG_DATA`/`WRITE_EPG_DATA` TV channels, `android.app.shortcuts`, `CONFIRM_PIN_SHORTCUT`, and dedicated `ManageChannelsActivity`/`ManageCategoriesActivity` side panels). `home-theatre-ai` already replicates the visual rail concept in HTML (`26` headings, `11` mood keys, D-pad `intent://` deep linking), but cannot currently project "Continue Watching" or "Movies for your taste" onto the TV home screen outside the app.
- **Double-payload overhead in `index.html`:** Because `index.html` ships both `3.24 MB` of JSON (`#ht-catalog-data`) and `3.21 MB` of pre-rendered `<article>` DOM cards for the same `1,302` titles, low-RAM (`1.5-2 GB`) Android TV WebViews must parse and lay out ~7 MB on cold start. Externalizing or lazy-rendering cards from `#ht-catalog-data` (keeping only above-the-fold hero + top 2 rails SSR'd) would materially cut WebView parse/memory cost.
- **Catalog-to-APK coupling drift:** The catalog expanded to `12` OTT platforms (`Apple TV`, `Vi Movies & TV`, `MUBI`, `Lionsgate Play`) after `HomeTheatreAI_v332.apk`'s `<queries>` and `MainActivity.ALLOWED_TV_APPS` were frozen at `16` packages, causing Android 11+ package-visibility filtering to block direct app checks/launches for those 47 actions.
- **Voice-pairing brute-force window:** A 4-digit `Math.random()` code with a 15-minute TTL on a public-by-code broadcast channel is fine for a casual living-room demo when unconfigured, but once Supabase Realtime is enabled, switching to a 6-digit `crypto.getRandomValues()` code (with rate limiting / single-use session token) removes accidental collision and injection risk.
- **Commit-in-repo keystore trade-off:** Keeping `android-tv-app/tv-release.keystore` in Git solves CI update continuity (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`), but any clone of a public or shared repository inherits the signing key identity. Moving it to a base64-encoded GitHub Actions secret preserves update continuity without exposing the keystore in Git history.

---

## 4. Unknowns / Limitations

- **No REA Evidence IDs / binary CFG:** Because `rea-agents@7.2.0` exited on the Node `24.13.1` version check, automated REA analyzers (control-flow, taint, release-exposure scoring) did not run.
- **No runtime verification:** No APK was installed, launched, or exercised on an Android TV emulator/device; actual OTT app deep-link resolution on Fire TV / Google TV / Android TV firmware is unverified.
- **No cryptographic signature verification:** APK Sig Block 42 structures and X.509 certificate metadata were parsed, but digest verification over APK chunks (what `apksigner verify` performs) was not executed because `apksigner`/`keytool`/`openssl` are unavailable locally.
- **No Projectivy DEX inspection:** Projectivy's runtime `TvContract` Preview Channels / Watch Next SQLite writes, accessibility behaviors, and wallpaper plugin IPC validation were not inspected.
- **No remote backend/policy audit:** `voice-config.js` is currently unconfigured (`supabaseUrl`/`apiBaseUrl` empty), so live Supabase RLS policies, Realtime broadcast authorization, and FastAPI/Neon server-side auth could not be audited.
- **No `remote.html` or `generate_feed.py` deep audit:** Out of scope for this report (only `index.html`, `HomeTheatreAI_v332.apk`, and `ProjectivyLauncher-4.74.apk` were targeted).

---

## 5. Actionable Improvements for `home-theatre-ai`

### Security & Release Exposure (Prioritized)

1. **[High] Move `android-tv-app/tv-release.keystore` out of Git (if repo is public/shared):** Store the keystore in CI secrets (e.g., `KEYSTORE_BASE64` + password secrets in `.github/workflows/build-apk.yml`), remove it from tracking, add it to `.gitignore`, and evaluate whether key rotation is warranted before wider distribution.
2. **[Medium] Sync OTT allowlists & rebuild APK:** Add the 4 missing packages (`com.apple.atve.androidtv.appletv`, `com.vodafone.vodafoneplay`, `com.mubi`, `com.lionsgateplay.tv`) to both `android-tv-app/AndroidManifest.xml` `<queries>` and `MainActivity.ALLOWED_TV_APPS`, then rebuild so the shipped APK matches `MainActivity.java` (`3.3.3` vs `3.3.2`).
3. **[Medium] Pin & protect CDN scripts with SRI + add CSP:** Pin `@supabase/supabase-js@2` to an exact patch version (e.g., `2.x.y`), add `integrity` + `crossOrigin="anonymous"` to `qrcode@1.5.4`, `supabase-js`, and `esm.sh` assets (or self-host the two small scripts), and add a `Content-Security-Policy` `<meta>` header allowlisting only required origins (`image.tmdb.org`, `fonts.googleapis.com`, `fonts.gstatic.com`, `cdn.jsdelivr.net`, `esm.sh`, configured Supabase/API host).
4. **[Medium] Harden phone-pairing code entropy:** Replace `Math.random()` 4-digit pairing in `newPairCode()` with a 6-digit `crypto.getRandomValues()` code, shorter TTL (e.g., 5 min), and optional per-session HMAC/nonce check before enabling `voice-config.js` in production.
5. **[Low] Tighten WebView origin & unknown-scheme checks (`MainActivity.java`):** Require `path.startsWith("/home-theatre-ai/")` in `OttBridge.trusted()` and `handleUri()` (shared `github.io` host hygiene), and return `true` (block) instead of `false` on unrecognized URI schemes at `MainActivity.java:262`.
6. **[Low] Audit `voice-config.js` `HT_NEON_CONFIG.projectId` & keep secrets server-side:** Never commit populated `apiToken` or privileged keys into `voice-config.js` (it is loaded client-side by `index.html`). Keep `GEMINI_API_KEY` and DB credentials strictly in backend environment variables.

### TV Launcher UX & Recommendation Surfaces (Inspired by Projectivy Comparison)

1. **Android TV Home-Screen Preview Channels (`TvContractCompat`):** Once moving beyond a pure WebView wrapper, register 2–3 leanback Preview Channels (`Movies for your taste`, `Continue Watching`, `New Telugu OTT Releases`) plus Watch Next entries so recommendations surface directly on the Google TV / Android TV home row without launching the app first.
2. **User-editable rails & pinned categories (like `ManageChannelsActivity` / `ManageCategoriesActivity`):** Add a lightweight TV settings side panel letting each profile reorder, show/hide, or pin favorite mood/OTT rails instead of displaying all `26` static `<h2>` sections in fixed order.
3. **App Shortcuts & Quick Actions (`android.app.shortcuts`):** Expose 3–4 launcher shortcuts (e.g., `Surprise Me`, `Continue Watching`, `Voice Search`, `My Library`) so long-pressing or pinning `HomeTheatreAI` behaves like a native TV citizen.
4. **Cut `index.html` cold-start payload (~50% reduction):** Keep SSR markup only for the hero + first 2 rails (for instant TV first paint) and lazily render the remaining `1,302` `<article>` cards from `#ht-catalog-data` (removing ~`3 MB` of duplicated HTML nodes for faster WebView startup on low-RAM TVs).
5. **Single source of truth for OTT packages:** Generate `AndroidManifest.xml` `<queries>` and `MainActivity.ALLOWED_TV_APPS` (and verify `isSafeTvUrl` schemes) from the same catalog platform registry in a pre-build check so newly added OTT platforms never silently break Android 11+ launches.
6. **Optional Profile Picker & Ambient Motion polish:** Projectivy ships dedicated `ProfilePickerActivity` and lightweight Lottie/theme resources; adding a clean startup profile switcher overlay (per-profile cold-start & taste weights) and subtle focus-card transitions without bloating WebView memory aligns directly with the multi-model personal RecSys pipeline.
