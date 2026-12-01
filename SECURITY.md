# Security Policy — Home Theatre AI (Telugu Cinema TV)

Last reviewed: 2026-12-01 (security-auditor pass, v3.3.1)

## What is stored where (and what is NOT)

| Item | Location | Secret? |
|---|---|---|
| TMDB API key | GitHub secret `TMDB_API_KEY` + local untracked `.env` | 🔒 secret |
| Gemini API key | GitHub secret `GEMINI_API_KEY` + local untracked `.env` | 🔒 secret |
| TV release keystore | GitHub secret `SIGNING_KEYSTORE_B64` (base64) — a copy also lives in the repo, which is useless without the passwords | 🔒/⚠️ |
| Keystore passwords | GitHub secrets `SIGNING_STORE_PASS` / `SIGNING_KEY_PASS` | 🔒 secret |
| Movie catalog / social scores | Public data from TMDB, Wikipedia, Reddit — no PII | public |

No API key, token, or password is committed to this repository, and a full
history scan (2026-12-01) confirmed none ever was.

## TV app threat model (WebView shell)

- The shell (`android-tv-app`) renders **only** the HTTPS GitHub Pages hub
  (`anjanikumarkarlapati.github.io`). Cleartext HTTP, mixed content, file/content
  access are disabled; SafeBrowsing is on; `allowBackup=false`.
- All `@JavascriptInterface` bridge methods (`launchOtt`, `startVoiceSearch`,
  `playClickSound`, `hasVoiceSearch`) are gated on the trusted Pages origin.
- Off-site navigation is blocked with a user-visible toast — a stray link in
  remote data can never load a phishing page inside the shell.
- OTT launches go exclusively through an allowlisted package + deep-link table
  (`tvapp://` scheme and known OTT schemes/hosts). `http` links are blocked.
- The voice transcript is injected via `JSONObject.quote()` — never eval'd.
- localStorage on the TV holds only watch-list IDs and UI preferences (no PII).

## Accepted risks

1. **Release keystore in-repo** (no password): exists purely so future CI builds
   keep a stable signature for `adb install -r` sideload updates. Useless for
   signing without the GitHub secrets. If you prefer zero keystore in the repo,
   delete `android-tv-app/tv-release.keystore`, keep `SIGNING_KEYSTORE_B64`,
   and add the file to `.gitignore`.
2. **Commit author email**: push history carries the account's personal email;
   switch to a GitHub `noreply` address to minimize metadata exposure.

## Local release builds

```bash
export SIGNING_KEYSTORE_B64="$(base64 -w0 android-tv-app/tv-release.keystore)"
export SIGNING_STORE_PASS="…"   # from your password manager
export SIGNING_KEY_PASS="…"
bash android-tv-app/build_apk.sh
```

## Reporting

Found a security issue? Open a private GitHub security advisory (Security tab →
Report a vulnerability) rather than a public issue.
