# Android TV Keystore & API Secret Rotation Runbook

## Why Rotation Is Required
`android-tv-app/tv-release.keystore` was previously committed to a public repository (see `docs/REA_APP_ANALYSIS.md`). Any signing key exposed in public git history must be treated as compromised and rotated out of the repository into encrypted CI secrets.

> **Safety Rule:** Never print, copy, base64-dump, or commit keystore bytes, key aliases, signing passwords, or API secret values into source files, logs, or pull requests.

## Android TV Keystore Rotation Procedure

1. **Generate a fresh release keystore locally (outside the git repo)**
   - Generate a new PKCS12 keystore (`upload-key.p12`) using `keytool` with RSA 4096-bit or EC P-256 keys and a unique CSPRNG password (store both in your password manager).
2. **Provision encrypted GitHub Actions Secrets**
   - In GitHub Repository Settings → **Secrets and variables** → **Actions**, add:
     - `ANDROID_TV_KEYSTORE_B64` (legacy runbook name; current `.github/workflows/build-apk.yml` and `android-tv-app/build_apk.sh` read `SIGNING_KEYSTORE_B64`): base64-encoded contents of the new `.p12` keystore.
     - `ANDROID_TV_KEYSTORE_PASSWORD` (workflow secret: `SIGNING_STORE_PASS`): keystore store password.
     - `ANDROID_TV_KEY_ALIAS`: signing key alias.
     - `ANDROID_TV_KEY_PASSWORD` (workflow secret: `SIGNING_KEY_PASS`): signing key password.
3. **Update `.github/workflows/build-apk.yml`**
   - Decode the keystore secret into a temporary path during the signing step, sign with `apksigner`, and delete the temporary file in an `if: always()` cleanup step.
4. **Remove tracked keystore from the working tree & history**
   - Remove `android-tv-app/tv-release.keystore` in a dedicated PR after CI signing is verified.
   - Keep `*.keystore`, `*.jks`, and `*.p12` rules in `.gitignore`.
   - For sideloaded TV devices: uninstall the old APK signature before installing the newly signed APK (`adb uninstall com.hometheatre.ai.tv && adb install HomeTheatreAI.apk`).
5. **Verify Signed APK**
   - Run `apksigner verify --print-certs HomeTheatreAI.apk` and confirm the SHA-256 fingerprint matches the new certificate.

---

## API Secret Rotation (`GEMINI_API_KEY_1`, `GEMINI_API_KEY_2`, `HT_JWT_SECRET`)

### Dual-Key Gemini Rotation (`GEMINI_API_KEY_1`, `GEMINI_API_KEY_2`)
1. Generate a replacement key in Google AI Studio for the slot being rotated (`_1` = interactive/voice, `_2` = ranking/decisions/vision). Rotate one slot at a time so `withGeminiKeyFailover()` keeps production online during cutover.
2. Update the value via non-echoing stdin/dashboard in:
   - **Vercel** (`home-theatre-ai` Production & Preview envs) via `vercel env add` / `vercel env rm`.
   - **GitHub Actions** repository secrets (`GEMINI_API_KEY`, `GEMINI_API_KEY_1`, `GEMINI_API_KEY_2` as used by workflows).
   - Local `.env` (git-ignored; never commit).
3. Redeploy Vercel (`vercel --prod`) and smoke-test `/api/nlp/nlu`, `/api/nlp/transcribe`, and `/api/recs/decision-rerank`.
4. Revoke the old key in Google AI Studio after confirming zero `401`/`403` errors in logs.

### JWT Signing Secret Rotation (`HT_JWT_SECRET`)
1. Generate a new 256-bit CSPRNG secret (`python -c "import secrets; print(secrets.token_hex(32))"`). Never echo or store the value in git or tickets.
2. Update `HT_JWT_SECRET` in the backend host environment and any deployment secret store.
3. Restart/redeploy the FastAPI backend. Note: rotating `HT_JWT_SECRET` invalidates existing backend-issued JWT access/refresh tokens; users will re-authenticate cleanly on their next session refresh.
4. Verify unauthenticated `/api/profile/state/` returns `401` and fresh sign-in succeeds.
