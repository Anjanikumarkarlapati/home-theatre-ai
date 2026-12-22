#!/usr/bin/env bash
# Daily independent database backup. Requires pg_dump, age, and AWS CLI v2.
# Environment values are read without printing. Raw dump data is piped directly to age;
# only the encrypted temporary file is written to disk.
set -euo pipefail
umask 077

: "${DATABASE_URL:?DATABASE_URL is required}"
: "${AGE_RECIPIENT:?AGE_RECIPIENT is required}"
: "${S3_BACKUP_URI:?S3_BACKUP_URI (s3://bucket/prefix) is required}"
: "${S3_KMS_KEY_ID:?S3_KMS_KEY_ID is required}"

if [[ "$S3_BACKUP_URI" != s3://* || "$S3_BACKUP_URI" == *$'\n'* ]]; then
  echo "S3_BACKUP_URI must be an s3:// URI" >&2
  exit 2
fi
for cmd in pg_dump age aws sha256sum; do
  command -v "$cmd" >/dev/null || { echo "Required command unavailable: $cmd" >&2; exit 2; }
done

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
archive="$work_dir/database.dump.age"
manifest="$work_dir/manifest.json"

# Do not enable shell tracing. libpq and child-process errors must not echo conninfo.
pg_dump --format=custom --compress=6 --no-owner --no-acl --dbname="$DATABASE_URL" \
  2>"$work_dir/pg_dump.stderr" | age --encrypt --recipient "$AGE_RECIPIENT" --output "$archive"

bytes="$(wc -c < "$archive" | tr -d ' ')"
checksum="$(sha256sum "$archive" | cut -d ' ' -f 1)"
revision="${SCHEMA_REVISION:-unknown}"
python3 - "$manifest" "$stamp" "$revision" "$bytes" "$checksum" <<'PY'
import json, pathlib, sys
path, timestamp, revision, byte_count, checksum = sys.argv[1:]
pathlib.Path(path).write_text(json.dumps({
    "created_at_utc": timestamp,
    "schema_revision": revision,
    "encrypted_bytes": int(byte_count),
    "encrypted_sha256": checksum,
    "format": "pg_dump-custom+age",
}, sort_keys=True) + "\n", encoding="utf-8")
PY

base="${S3_BACKUP_URI%/}/$stamp"
aws s3 cp "$archive" "$base/database.dump.age" --only-show-errors \
  --sse aws:kms --sse-kms-key-id "$S3_KMS_KEY_ID"
aws s3 cp "$manifest" "$base/manifest.json" --only-show-errors \
  --sse aws:kms --sse-kms-key-id "$S3_KMS_KEY_ID"
echo "Encrypted database backup uploaded; timestamp=$stamp bytes=$bytes sha256=$checksum"
