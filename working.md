# Home Theatre AI — Working State

- **Last Updated**: 2026-12-01 13:35 IST
- **Active Goal**: v3.3 "Every-Age One-Press" shipped, CI-built, installed on the real TV (192.168.1.12), and live-verified with screencaps.

- **Commits on `origin/main`** (this session):
  - `2961849`: **feat(tv v3.3): Every-Age One-Press** — 2D visual-row modal navigation (ArrowRight no longer teleports to the bottom of "More like this"); remote-key normalizer (Enter/Select/Accept/Space/DPAD_CENTER = keys 13/23/66/160, Play/Pause = 1-tap direct OTT launch, Search key, Ch± rail jump, 0–9 mood shortcuts with `[1]–[9]` badges); 350ms double-launch guard + `e.repeat` guard; native `RecognizerIntent` voice search (`HTAndroidBridge.startVoiceSearch()` → `window.htOnVoiceResult()`; Voice buttons auto-shown when the shell confirms `hasVoiceSearch()`); 3-tier Smart Back (overlay → top menu + "Back again to exit" → background app); `recoverFocus()` on every filter/watch transition + `window.htRestoreFocus()` from `onResume()`; 3-cue focus (4px gold outline + 2px dark inner rim + elevation, zero GPU blur); `ht-input-dpad` vs `ht-input-pointer` modality (D-pad mode shows the clean "OK · Open & Play on [OTT]" card prompt, pointer mode gets ≥44px (48px touch) targets); **A+ Easy Mode** (`html.ht-easy`, persisted `ht_easy_mode`: ≥62px buttons, larger print, AI/social charts hidden, simplified modal); live Bottom Remote Helper Dock inside the 5% overscan safe zone; labeled Search pill; monthly search + Clear wrapped in `data-tv-row="controls"` with ArrowRight→Clear and 1-tap quick-search chips (Comedy/Family/Thriller/Edge/2000s/Netflix/Prime/ZEE5); mood-pill OK lands focus straight on the first card of that rail; bigger OTT brand logos (card chips 24px, buttons 26px, modal primary 30px, ×1.25 in Easy Mode); header overflow edge-fades only when a row actually overflows.
  - `098c95d`: fix(tv): zoom-safe Smart Back threshold (viewport-relative `innerHeight*0.5` instead of fixed 480px — CSS `zoom` scales scrollY on TV panels).
  - Manifest bumped `versionCode=7 / versionName=3.3`; MainActivity UA `HomeTheatreTV/3.3`; `<queries>` gained `android.speech.action.RECOGNIZE_SPEECH` (targetSdk 34 requirement, no RECORD_AUDIO).
  - Tests: `pytest -q` → **19 passed** (18 existing invariants + new `test_v33_every_age_one_press_features_rendered`).

- **CI**: "Build Android TV APK" run succeeded on `2961849`; release asset `HomeTheatreAI.apk` re-published to tag `v3.2` (v3.3 build, installed from it). Pages deployed `098c95d`.

- **Live-verified on the real TV (AI PONT, 192.168.1.12:5555)** with `docs/shots/*.png`:
  - `v33_cold_launch`: cold launch — labeled Search pill, Voice button, `[1]–[5]` mood badges, OTT brand logos on filter pills, `A+ Easy` toggle, filter divider, helper dock ("OK · Launch Netflix"), hero Play focused, **grid fits the panel (5 cards + peek, no clipping)**.
  - `v33_modal` / `v33_modal_right`: card OK → modal; **ArrowRight moved Play → Watch Trailer (no bottom teleport)** ✅
  - `v33_modal_down`: ArrowDown → first "More like this" card ✅
  - `v33_back_close`: Back closed the modal, app stayed (`mCurrentFocus=com.hometheatre.ai.tv`), focus recovered on the card, D-pad prompt "OK · Open & Play on Amazon P…" + helper dock live ✅
  - `v33_easy_on` / `v33_easy_persist`: **A+ Easy Mode ON** (toast, ≥62px targets, thicker ring) and **persisted across reload**; number key `3` jumped focus straight to the first Thriller card (Athadu) ✅
  - `v33_back_fixed`: **3-tier Smart Back** — BACK while scrolled deep jumped to top + "Back again to exit" toast + focus on the "All Telugu [1]" pill, app stayed; second BACK backgrounded the app (tier-4) ✅
  - `v33_final_cold` + one-tap OK on Hero Play → **Netflix launched in one press** (`mCurrentFocus=com.netflix.ninja`) ✅; return → `htRestoreFocus` brought back visible focus ✅
  - `v33_reboot_app2`: after TV reboot — full layout fitting, Voice button visible (`hasVoiceSearch()` true on the new v3.3 shell, versionCode=7 installed).

- **TV quirks recorded** (not app bugs):
  - The AI PONT firmware auto-launches Netflix (`LEANBACK_LAUNCHER` intent from uid 10094) a few seconds after our app backgrounds — seen twice in logcat; unrelated to our BACK handling.
  - `adb exec-out` stdout on this TV is polluted with "Init wrapper sys mutex successful / open mma dev failed" lines before binary data — when capturing via exec-out, strip everything before the PNG signature.
  - `screencap` can wedge system-wide (0-byte files) while a hardware video layer is on screen; a TV reboot cleared it.

- **Remaining / Optional**:
  - Easy-Mode card OK keeps the simplified modal (approved); Play/Pause key is the zero-modal 1-tap path.
  - Weekly cron refreshes the catalog; the current `index.html` includes the December 2026 catalog (rules engine in CI, `Classifier · rules`).
  - Consider a Playwright E2E suite codifying the live-verified flows (modal 2D nav, Smart Back, Easy Mode) into CI.
