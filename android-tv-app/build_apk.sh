#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# --- Signing material (v3.3.1 security hardening) ---
# Nothing secret is stored in the repo. CI injects the signing secrets:
#   SIGNING_KEYSTORE_B64  base64(tv-release.keystore)  (GitHub secret)
#   SIGNING_STORE_PASS    keystore password            (GitHub secret)
#   SIGNING_KEY_PASS      key password                 (GitHub secret)
# Local builds: export the same three variables before running this script.
: "${SIGNING_STORE_PASS:?Set SIGNING_STORE_PASS (export locally, or a GitHub secret in CI)}"
: "${SIGNING_KEY_PASS:?Set SIGNING_KEY_PASS (export locally, or a GitHub secret in CI)}"

if [[ -n "${SIGNING_KEYSTORE_B64:-}" ]]; then
  printf '%s' "$SIGNING_KEYSTORE_B64" | base64 -d > tv-release.keystore
elif [[ ! -f tv-release.keystore ]]; then
  echo "ERROR: no keystore. Set SIGNING_KEYSTORE_B64 or place tv-release.keystore here." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

SDK_ROOT="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-/usr/local/lib/android/sdk}}"
BUILD_TOOLS="$(ls -1d "$SDK_ROOT"/build-tools/* | sort -V | tail -n 1)"
PLATFORM="$(ls -1d "$SDK_ROOT"/platforms/android-* | sort -V | tail -n 1)"
ANDROID_JAR="$PLATFORM/android.jar"

echo "Using build-tools: $BUILD_TOOLS"
echo "Using platform: $PLATFORM"

rm -rf build
mkdir -p build/compiled build/gen build/classes build/dex

"$BUILD_TOOLS/aapt2" compile --dir res -o build/compiled/res.zip
"$BUILD_TOOLS/aapt2" link \
  --manifest AndroidManifest.xml \
  -I "$ANDROID_JAR" \
  --java build/gen \
  --auto-add-overlay \
  -o build/unaligned.apk \
  build/compiled/res.zip

javac --release 8 -cp "$ANDROID_JAR" -d build/classes \
  build/gen/com/hometheatre/ai/tv/R.java \
  src/com/hometheatre/ai/tv/MainActivity.java

CLASS_FILES=()
while IFS= read -r -d '' f; do
  CLASS_FILES+=("$f")
done < <(find build/classes -name '*.class' -print0)

"$BUILD_TOOLS/d8" --min-api 24 --lib "$ANDROID_JAR" --output build/dex "${CLASS_FILES[@]}"

(cd build/dex && zip -q -r ../unaligned.apk classes.dex)
"$BUILD_TOOLS/zipalign" -f -p 4 build/unaligned.apk build/aligned.apk

"$BUILD_TOOLS/apksigner" sign \
  --ks tv-release.keystore \
  --ks-pass "pass:$SIGNING_STORE_PASS" \
  --key-pass "pass:$SIGNING_KEY_PASS" \
  --out HomeTheatreAI.apk \
  build/aligned.apk

"$BUILD_TOOLS/apksigner" verify --print-certs HomeTheatreAI.apk
ls -lh HomeTheatreAI.apk
