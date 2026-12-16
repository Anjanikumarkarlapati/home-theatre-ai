# Home Theatre AI — Working State

- **Last Updated**: 2026-12-16 (home "Movies for your taste" shelf)

## 2026-12-16 — Home "Movies for your taste" shelf (rating-driven, live)

Added `#section-taste-home` between the hero and the rail stack in `generate_feed.py` + rebuilt `index.html`:

1. **Cold start stays clean** — the shelf ships `hidden` and appears only once the viewer rates, likes or marks a title watched; the existing Pick 3 onboarding stays the zero-signal state.
2. **Live taste profile** — `buildTasteModel` + `tasteHomeScore` blend ratings (5★ strongest positive, 4★ positive, 3★ mild, 1–2★ explicit steer-away), likes, watched titles, decade, language, launch history and in-progress OTT affinity. Low ratings also cancel the implied interest of a like/watch on the same title.
3. **Spotlight + ranked rail** — the top unseen pick gets a backdrop spotlight with a personal match %, a reason anchored to the latest rating/like/watch, Play on the preferred OTT, Details, and Not for me. The next 12 picks render as a compact rail with personalised match pills (`data-taste-match`) and evidence lines; already rated/liked/watched/ignored/in-progress titles never resurface.
4. **Taste DNA strip** — top mood, top genre, era, home OTT and an optional "Less of" cell, each with share bars derived from the viewer's own signals.
5. **Live everywhere** — rating in the modal, saving likes via Tune taste, changing language/OTT/Family filters, switching moods, launching a title or dismissing with Not for me all re-rank the shelf; D-pad enters it from the hero actions without changing the existing rail-order contract.
6. **Verification** — `tests/test_taste_home_build.py` + `tests/test_taste_home.py` (cold start, 5★ vs 1★ steering, profile/filter/tune/dismiss, TV D-pad + daily-edit cue + launch hand-off, mobile fit, daily top-pick rotation, relevance-band clamping, live 60s IST-midnight rollover). Full `pytest tests -q` (184 passed), `py_compile`, workflow YAML validation, `git diff --check`, and `sloplint.mjs` (1 pre-existing waived FAIL) all verified.
7. **Daily edit & CI/CD** — picks re-rank at IST midnight via `tasteDailyKey`/`tasteDailyHash`: a bounded deterministic boost shuffles only titles inside a relevance band (`bandWidth = 0.15`), so 5★ affinity still wins and low-rated moods stay suppressed. The railhead shows “Daily edit · 16 Dec · …”, the shelf carries `data-taste-daily`, and a 60s rollover check re-renders long-lived TV sessions. `weekly-update.yml` gates on the taste shelf surviving the rebuild, and `pages-smoke.yml` runs a live Playwright check asserting `#section-taste-home` visibility, ≥5 picks, `data-taste-daily`, and the `Daily edit · ` label.
8. **Stitch & Git state** — `.stitch` does not exist in this repo and StitchMCP tools are not loaded in this session (Stitch baton inapplicable). `main` branch protection is not enabled (`HTTP 404`); pre-existing stashes (`stash@{0}`–`stash@{2}`) preserved untouched.

## 2026-12-15 — Recommendation experience upgrade (Agent Reach + gstack)

Research re-run through Agent Reach 1.6.1 `web` channel (Exa search + Jina/Exa reader): Netflix Tech Blog Foundation Model + FM-Intent (2025), JustWatch × Enjins (2026), Tubi, HBO Max onboarding, Accedo, Fora Soft 2026 UX playbook, Cine.pick, Jellyfin Reco+, and 2025 explanation studies. `reddit`/`twitter` channels returned `NEED_SETUP` (OpenCLI extension missing); community posts were gathered via Exa `site:reddit.com` queries. Full research + sources: `docs/RECOMMENDATION_RESEARCH.md` §6; plan: `docs/plans/2026-12-15-recommendation-experience-upgrade.md`.

Shipped in `generate_feed.py` + rebuilt `index.html`:

1. **Continue Watching shelf** (`ht_in_progress_v1`) — records OTT launches (card quick-play, modal Play, hero Play, MediaPlay/Pause), newest first capped at 20, renders up to 12 cards above Just Added only when qualifying titles exist; respects language/OTT/profile/mood filters; cleared by Mark Watched and Not for me. Honest launch-based reason (“Continue on <OTT> · not marked watched”) because playback is external.
2. **Pick 3 cold-start onboarding** — non-blocking `#ht-taste-onboard` card shows only with zero taste signals and no dismissal (`ht_taste_onboard_v1`), routes into the existing likes picker with “Pick 3 you like” copy; never auto-opens an overlay or steals TV focus.
3. **Taste-ordered discovery rails** — pinned editorial rows (`continue_watching`, `new_arrivals`, `fresh_ott`, `nov_spotlight`, `social_trending`) keep order; mood rails plus Hidden Gems and 2000s Classics sort by taste affinity; Library always last; no-signal state restores `data-base-order`.
4. **Per-card evidence anchors** — `tasteSignalList` + `bestTasteAnchor` feed `forYouReason` so every For You card cites a liked/rated/watched anchor (“Like X” / “More like X”) plus at most one secondary reason; first card keeps the existing lead phrase; fallback “matches your taste”.

Verification: build tests 4 passed; new Playwright suite 8 passed (TV/desktop/mobile); targeted existing suites 59 passed; sloplint unchanged (1 waived FAIL — real title); CI suite lists + Pages smoke greps updated for the new static invariants.

- **Previous update**: 2026-12-01 10:05 IST
- **Active Goal**: v3.3.2 (versionCode 9) live on the TV — full live-test suite passed, mark-watched focus flow fixed end-to-end.

## Live Test Suite (2026-12-01, real TV 192.168.1.12, evidence in docs/shots/LT*.png + FIN*.png)

| # | Test | Result |
|---|---|---|
| LT1 | Cold launch: initial focus on Hero Play, helper dock, grid fit, Voice button, `[1]–[9]` badges, OTT logos | ✅ `LT1_cold` |
| LT2a | Rail card OK → movie modal opens | ✅ `LT2a_modal` |
| LT2b | Modal ArrowRight: Play → Watch Trailer (no bottom teleport, 2D visual-row nav) | ✅ `LT2b_right` |
| LT2c | Modal ArrowDown: enters "More like this" preserving the column | ✅ `LT2c_down` |
| LT3 | **Mark Watched → focus recovery** — two live-found bugs fixed: (1) hidden pre-modal card couldn't take focus back → `restoreFocusAfterModalClose()`; (2) restore ran during the 300ms exit animation while modal buttons were still visible → deferred into `finish()`; (3) re-landing preferred the header controls → now prefers the **same rail** | ✅ `FIN2_markwatched_focus` (focus on next card in the same rail) |
| LT4 | A+ Easy Mode toggle via D-pad (My Taste → A+ Easy) + enlarged UI | ✅ `LT4e_easy_on` |
| LT5 | Number key `3` → Thriller rail + first-card focus + prompt | ✅ `LT5_thriller_jump` |
| LT6 | Smart Back tier-3 (deep scroll → top) — verified; the TV firmware then auto-launched Netflix (its own OTT-source watcher, documented quirk) | ✅ `LT7_return` |
| LT7 | Return from Netflix → `htRestoreFocus` restores visible focus | ✅ `LT7_return` |

**New root cause fixed during testing**: TV WebView serves a 10-minute-cached hub (`LOAD_DEFAULT`), so mid-test deploys were invisible. Permanent fix: the shell now loads `START_URL?v=<versionName>` (per-release cache-buster, same origin → localStorage preserved). v3.3.2/versionCode 9 built by CI from `cb3b1a3`, installed `Success`.

**Also noted**: parallel session's `test_voice_pairing.py` briefly failed asserting `service_role` not in the hub JS — verified **zero** occurrences in local + deployed hub (no leak); their tests now pass (29/29).

## GitHub Actions signing via secrets (2026-12-01 14:00 IST)

**Symptom**: after `adb install -r` + cold start (and after returning from Netflix),
the hub rendered unzoomed (left half of the 1080p design, no dock/focus ring) and
only a TV **reboot** fixed it.

**Root cause**: `calibrateTvZoom()` measured the viewport **once** at page load.
The AI PONT firmware reports pre-resize / stale viewport metrics during install
and resume transitions (window animation window), so `zoom` locked in at 1.0
forever — and a `resize` event never arrived to correct it.

**Fix** (`4acf890`, live on the TV, `docs/shots/v332_recal_final.png`):
- `calibrateTvZoom` → `applyScale()` re-measures on a **debounced resize** listener
  (skipped when the user has set a `ht_tv_zoom` override).
- Two startup re-measures at +1.2s and +3.2s catch stale first measurements even
  if no resize event ever fires.
- 23/23 tests pass; Pages deployed `4acf890`.

## GitHub Actions signing via secrets (2026-12-01 14:00 IST)

- GitHub secrets created: `SIGNING_KEYSTORE_B64`, `SIGNING_STORE_PASS`, `SIGNING_KEY_PASS` (alongside `TMDB_API_KEY`, `GEMINI_API_KEY`).
- `build_apk.sh` no longer contains any password — it reads the three env vars and fails with a clear message if unset (local builds: `export` the same vars).
- `build-apk.yml` injects the secrets; verified end-to-end: CI built `HomeTheatreAI.apk` with the secrets (release `v3.3`, asset 08:59 UTC) → `adb install -r` **Success** on the TV (same stable signature, versionCode 8).
- One CI failure en route: a duplicated `cd` block in `build_apk.sh` (my edit) — fixed in `41e7776`, run green.
- `SECURITY.md` added documenting the full posture + local-build recipe.
- **Residual**: the plaintext password remains in pre-2026-12-01 git history. Full remediation requires rotating the keystore + a history purge + one forced uninstall/reinstall on the TV — needs the parallel session to be idle; awaiting the go-ahead.

## Security Audit (2026-12-01, security-auditor pass)

**GitHub leak check — CLEAN:**
- Full git history (all branches): no TMDB keys (32-hex), no Google/Gemini `AIza…` keys, no `sk-` tokens ever committed.
- `.env` (TMDB + GEMINI keys) is gitignored and was never committed; CI reads them from GitHub encrypted secrets (`secrets.TMDB_API_KEY` / `secrets.GEMINI_API_KEY`).
- Deployed GitHub Pages page scanned: no embedded keys or tokens.
- Workflows use default `contents: write` (needed for release commits); no `pull_request_target`, no secret echoing.
- Tracked files: no personal emails/phones; "Made by ANJANI KUMAR" is intentional branding; commit author email is standard git metadata.
- Local TV IP (`192.168.1.12:5555`) appears only in `working.md`/shots — RFC1918 private address, harmless outside the home LAN.

**Accepted risks (documented, optional hardening):**
- ~~`tv-release.keystore` + plaintext password~~ **(fixed 2026-12-01)**: keystore passwords moved to GitHub Secrets (`SIGNING_STORE_PASS` / `SIGNING_KEY_PASS` / `SIGNING_KEYSTORE_B64`); `build_apk.sh` no longer contains any password. Residual: the plaintext password remains in **old git history** (pre-2026-12-01 commits) — see "history purge decision" below.
- Commit author email is the personal Gmail; switching to a GitHub noreply address would reduce metadata exposure.

**TV app hardening shipped (v3.3.1, versionCode 8):**
- `handleUri()`: unknown HTTPS links no longer navigate the WebView to off-site pages (phishing surface closed) — blocked with a toast; OTT launches only via the allowlisted package/deep-link table; `http` blocked; `tvapp://` package allowlist.
- All `@JavascriptInterface` methods origin-gated: `launchOtt`, `startVoiceSearch`, `playClickSound` enforce `trusted()` (https + PAGES_HOST); `hasVoiceSearch` returns a startup-cached boolean (StrictMode: no binder calls on the JS-bridge thread).
- Voice transcript injected via `JSONObject.quote()` (no eval path).
- Existing defenses verified in code: HTTPS-only pinned start URL, cleartext blocked (manifest + `MIXED_CONTENT_NEVER_ALLOW`), file/content access off, SafeBrowsing on, `allowBackup=false`, minSdk 24 (no `addJavascriptInterface` pre-17 RCE), localStorage holds only watch-list IDs + UI prefs (no PII).
- Live-verified on 192.168.1.12: cold launch, Voice button visible, no StrictMode/FATAL in logcat; evidence `docs/shots/v331b_final.png`.

**Race notes for future sessions:** the weekly CI commits `chore: update Telugu OTT moods…` can land between your push and CI's — if a push is rejected, `git pull --rebase --autostash origin main` then push again (autostash preserves the parallel session's unstaged work).

---

# Previous: v3.3 Every-Age One-Press (13:35 IST)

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

## v3.3.2 — Phone-as-mic voice search (TV mic hardware is dead)
- Root cause: this TV's mic hardware (remote/far-field) never captures audio; the existing RecognizerIntent path can hear nothing. Fix follows the industry pattern (Sony/Google companion-app answer + Wispr Flow near-mic principle): the phone is the mic, the TV renders the result.
- remote.html: phone companion — 4-digit pairing code, push-to-talk webkitSpeechRecognition (te-IN/en-IN/hi-IN), typed-text fallback, presence to the TV status dot.
- Hub (generate_feed.py template): ht-pair-overlay (QR + code + Shuffle), Phone buttons beside both Voice buttons, Supabase Realtime broadcast client (lazy-loaded), incoming msg -> window.htOnVoiceResult, stale>15min guard, Back-key closes overlay, shell hook htVoiceUnavailable when RecognizerIntent cannot run.
- voice-config.js: Supabase URL + anon key (placeholders; Phone button hides until configured; no tables/RLS, broadcast only).
- MainActivity: catches ActivityNotFoundException on startVoiceSearch and calls window.htVoiceUnavailable() (page offers phone pairing); version 3.3.2 (code 9), UA bumped.
- tests/test_voice_pairing.py pins the contract across hub/companion/config; CI-safe (no network).

## v3.3.2b — AgentPhone call-the-TV hotline (wired, awaiting credentials)
- Design confirmed with user: AgentPhone number -> streaming STT -> Supabase Edge Function webhook -> same ht-voice-<code> broadcast channel the hub already listens on; voice webhook replies with spoken confirmation; SMS bodies relay too.
- supabase/functions/agentphone-webhook/index.ts: shared-secret gate (?secret=), channel=voice/sms handling, 120-char + freshness gates, broadcast relay, JSON voice reply. Needs secrets: AGENTPHONE_WEBHOOK_SECRET, HT_PAIRING_CODE (matches fixedCode).
- tools/setup_agentphone.py: guided setup, DRY-RUN by default, --execute to mutate, --buy-number requires interactive BUY confirmation; key only ever sent to api.agentphone.to, never printed.
- Hub template: fixedCode -> subscribe at page load (hotline works with overlay never opened), Shuffle hidden in fixed-code mode, hotline number shown in pair overlay; \\d escape fix.
- tests/test_agentphone_relay.py: 3 contract tests (edge function, setup-safety, hotline wiring) - 32 tests total pass, node --check clean.
