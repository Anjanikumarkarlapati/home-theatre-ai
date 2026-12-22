# Database operations runbook

This runbook is a repository template. No backup destination, key custody, Neon plan, or restore target has been configured. The example workflow secret names are not a claim that credentials exist.

## Credential roles

1. A database owner applies reviewed migrations. Do not configure this credential in the API, CI catalog workflow, or backup job.
2. `ht_runtime` serves the API. Use `neon/operations/role_bootstrap_template.sql` as a starting point only after testing on an isolated branch. It currently grants access to user-owned tables and therefore does not provide tenant isolation. Do not roll it out as the production multi-household boundary.
3. `ht_catalog_writer` is for `backend.seed_catalog`; the weekly workflow now reads `CATALOG_DATABASE_URL`. Create a GitHub Actions secret with this name only after an owner provisions the catalog-only role. If absent, the sync remains skipped.
4. A backup identity is separate and read-only. Grant only what the chosen `pg_dump` options need; test the dump with that identity before scheduling it.

After each role change, run `python tools/audit_neon_security.py` with the intended connection URL and `neon/operations/verify_roles.sql` as an auditor. The Python tool emits sanitized metadata; never capture environment dumps or connection strings in logs. Confirm each role's flags, ownership, memberships, effective grants, and TLS mode. `sslmode=require` encrypts but does not verify the server name; use `verify-full` only after validating the deployment trust roots.

## Independent backup job

Owner decisions required before enabling: private bucket/account, encryption method and key custody, retention policy, alert destination, production project URL, and whether provider-side snapshots are affordable. Keep secrets in the hosting secret manager, outside the repository and backup bucket.

The prepared runner is `tools/backup_postgres_s3.sh`. It requires `pg_dump`, `age`, and AWS CLI v2 plus `DATABASE_URL`, `AGE_RECIPIENT`, `S3_BACKUP_URI`, and `S3_KMS_KEY_ID`. Configure AWS credentials using the approved workload identity mechanism in the scheduler; do not place long-lived access keys in the script. The script pipes the dump directly into `age`, uploads only ciphertext and a metadata manifest, and uses S3 SSE-KMS as an additional storage layer. It does not configure lifecycle retention or alerts. `tools/restore_postgres_s3.sh` verifies the encrypted object against its manifest and restores by stream into an explicitly acknowledged isolated, blank target; it never uses `--clean` or `--create`. Neither script has been run.

Suggested job contract:

- Run daily, with one encrypted custom-format `pg_dump` per database.
- Use a private destination in a separate account/provider. Encrypt locally before upload and enable object versioning; apply 30-day rolling and 12 monthly copies only after confirming storage cost and retention controls.
- Upload a manifest containing UTC timestamp, schema revision, dump byte count, SHA-256, and job status. Do not include row data, DSNs, usernames, or credentials.
- Alert on a missed schedule, dump failure, encryption failure, upload failure, or checksum mismatch.
- Keep only the minimum secret set available to the job. Do not put dumps in GitHub artifacts, repository caches, or public storage.

## Restore drill

1. Restore a selected encrypted copy to a disposable isolated PostgreSQL instance or Neon branch. Never use the production branch as a drill target.
2. Measure elapsed time and data age; verify schema objects, foreign keys, representative row counts, and an API health check.
3. If household isolation has shipped, run cross-household read/write denial checks with synthetic households.
4. Record backup timestamp, restore start/end, measured RPO/RTO, checksums, validation results, and operator. Keep the report free of personal row values and secrets.
5. Remove the disposable target after the owner reviews the evidence and confirms cleanup.

Run quarterly and before the first production household migration. Neon PITR recovery should first target a new branch for inspection; production restore is a separate owner-approved change.

## Current limitations

The owner has confirmed that all existing profiles belong to one household. `tools/report_household_backfill.py` is a read-only aggregate preflight for that mapping; run it against an isolated Neon branch and review the counts before migration design approval. It never prints profile IDs or personal row values. The current schema still has no authenticated household/member identity or device/invite lifecycle. Adding tenant columns and enforcing RLS before the API resolves a verified household for each signed-in member would either deny existing access or leave RLS context unset. No tenant migration is included or safe to run yet. The current DB URL also cannot establish separate production credentials from this checkout. These account and identity prerequisites remain blocking.