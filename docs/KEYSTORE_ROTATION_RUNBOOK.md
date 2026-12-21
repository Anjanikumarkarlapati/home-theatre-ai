# Android TV Keystore Rotation Runbook

## Why Rotation Is Required
`android-tv-app/tv-release.keystore` was previously committed to a public repository (see `docs/REA_APP_ANALYSIS.md`). Any signing key exposed in public git history must be treated as compromised and rotated out of the repository into encrypted CI secrets.

> **Safety Rule:** Never print, copy, base64-dump, or commit keystore bytes, key aliases, or signing passwords into source files, logs, or pull requests.

## Rotation Procedure

1. **Generate a fresh release keystore locally (outside the git repo)**
   - Generate a new PKCS12 keystore (`upload-key.p12`) using `keytool` with RSA 4096-bit or EC P-256 keys and a unique CSPRNG password (store both in your password manager).
2. **Provision encrypted GitHub Actions Secrets**
   - In GitHub Repository Settings → **Secrets and variables** → **Actions**, add:
     - `ANDROID_TV_KEYSTORE_B64`: base64-encoded contents of the new `.p12` keystore.
     - `ANDROID_TV_KEYSTORE_PASSWORD`: keystore store password.
     - `ANDROID_TV_KEY_ALIAS`: signing key alias.
     - `ANDROID_TV_KEY_PASSWORD`: signing key password.
3. **Update `.github/workflows/build-apk.yml`**
   - Decode `ANDROID_TV_KEYSTORE_B64` into `${{ runner.temp }}/release.p12` during the signing step, sign with `apksigner`, and delete the temporary file in an `if: always()` cleanup step.
4. **Remove tracked keystore from the working tree & history**
   - Remove `android-tv-app/tv-release.keystore` in a dedicated PR after CI signing is verified.
   - Add `*.keystore` and `*.jks` / `*.p12` rules to `.gitignore`.
   - For sideloaded TV devices: uninstall the old APK signature before installing the newly signed APK (`adb uninstall com.hometheatre.ai.tv && adb install HomeTheatreAI.apk`).
5. **Verify Signed APK**
   - Run `apksigner verify --print-certs HomeTheatreAI.apk` and confirm the SHA-256 fingerprint matches the new certificate.
