#!/usr/bin/env bash
# Restore one encrypted backup into a newly created isolated target.
# Does not drop objects or touch an existing production target intentionally.
set -euo pipefail
umask 077

: "${RESTORE_TARGET_ISOLATED:?Set RESTORE_TARGET_ISOLATED=YES only for a disposable isolated target}"
: "${RESTORE_DATABASE_URL:?RESTORE_DATABASE_URL is required}"
: "${S3_BACKUP_OBJECT:?Full S3 URI to database.dump.age is required}"
: "${AGE_IDENTITY_FILE:?Path to the separately held age private identity file is required}"
[[ "$RESTORE_TARGET_ISOLATED" == "YES" ]] || { echo "Restore refused: isolated-target acknowledgement missing" >&2; exit 2; }
[[ "$S3_BACKUP_OBJECT" == s3://* && "$S3_BACKUP_OBJECT" == */database.dump.age ]] || { echo "S3_BACKUP_OBJECT must identify a database.dump.age object" >&2; exit 2; }
[[ -r "$AGE_IDENTITY_FILE" ]] || { echo "Age identity file is unavailable" >&2; exit 2; }
for cmd in aws age pg_restore; do
  command -v "$cmd" >/dev/null || { echo "Required command unavailable: $cmd" >&2; exit 2; }
done

work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
archive="$work_dir/database.dump.age"
manifest_uri="${S3_BACKUP_OBJECT%/database.dump.age}/manifest.json"
manifest="$work_dir/manifest.json"
aws s3 cp "$S3_BACKUP_OBJECT" "$archive" --only-show-errors
aws s3 cp "$manifest_uri" "$manifest" --only-show-errors
python3 - "$archive" "$manifest" <<'PY'
import hashlib, json, pathlib, sys
archive, manifest = sys.argv[1:]
data = json.loads(pathlib.Path(manifest).read_text(encoding="utf-8"))
size = 0
digest = hashlib.sha256()
with pathlib.Path(archive).open("rb") as stream:
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        size += len(chunk)
        digest.update(chunk)
if size != data.get("encrypted_bytes"):
    raise SystemExit("Encrypted backup size does not match manifest")
if digest.hexdigest() != data.get("encrypted_sha256"):
    raise SystemExit("Encrypted backup checksum does not match manifest")
PY

# The target must be a blank disposable database. No --clean or --create flags are used.
# The encrypted archive is decrypted in memory and piped directly into pg_restore.
set +x
age --decrypt --identity "$AGE_IDENTITY_FILE" "$archive" | pg_restore --no-owner --no-acl --dbname="$RESTORE_DATABASE_URL"
echo "Restore completed to the acknowledged isolated target. Validate schema, counts, FKs, and API health before recording the drill."


