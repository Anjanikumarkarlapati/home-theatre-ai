# Database Security and Recovery Plan

**Status:** Local hardening in progress; Neon recovery inspected; role isolation remains pending  
**Scope:** FastAPI, Neon Postgres, migration workflow, credentials, backups and recovery  
**Audit mode:** Repository inspection plus a read-only SQL metadata audit through the local `DATABASE_URL`. The database branch was not independently verified. No customer/profile rows were queried, and no backup, restore, migration, or configuration change was performed.

## Executive summary

The project has useful safeguards already: parameterized psycopg queries, short-lived signed access tokens, refresh-token rotation, password hashing with Argon2id migration, API-level profile checks, generic database errors, and a body-size limit. Local changes in this pass also removed the public profile-list route, reduced the health response, and made production settings reject DB connection strings without required TLS. These safeguards do not yet create a secure multi-household database boundary, and the backend changes are not deployed.

The database schema has no household or member ownership columns. Most personal records are keyed by `profile_id`; therefore the current server can distinguish profiles but cannot prove that a profile belongs to a particular household. `GET /api/v1/auth/profiles` is unauthenticated and returns every profile name and ID. Some profile-management operations use a profile-scoped token but create/list against global profile counts and ordering. PostgreSQL row-level security is not enabled in the Neon schema, and the only app-role hardening instructions are commented manual SQL granting broad CRUD on all public tables.

The read-only Neon metadata audit found a runtime DB role with `BYPASSRLS`, `CREATEROLE`, and `CREATEDB`; RLS is disabled on all 15 public tables, there are zero public policies, and the role has SELECT/INSERT/UPDATE/DELETE on all 15 tables. The local connection negotiated TLS and uses `sslmode=require&channel_binding=require`; Neon recommends `verify-full` for certificate and hostname verification. This role can bypass RLS even after policies are added, so the app must move to a separate runtime role before RLS can protect data.

The owner’s Neon Console was inspected read-only. Project `home-theatre-ai` is on the Free plan in AWS Asia Pacific (Singapore), with one `main` branch, six-hour history retention, no snapshot, and no schedule. The Backup & Restore page showed “Upgrade for schedules” and its manual `Create` control was disabled. The official plan matrix currently lists six-hour history and one manual snapshot on Free; the project UI did not allow creation during this check. Therefore there is no verified usable snapshot or independent backup at present. No snapshot, restore, role, project, or billing setting was changed.

No encrypted independent backup destination, restore procedure, or restore-drill evidence was found in the repository. Neon's history is useful for short-window recovery but is not an independent backup. Scheduled backups require a paid plan in the currently viewed console. A separate encrypted `pg_dump` backup job and isolated restore drill remain necessary for longer recovery and provider-account failure scenarios.

**Recommendation:** treat this as a production-readiness blocker for household data. First establish owner-controlled recovery and credentials, then implement database-enforced tenant isolation and prove it with cross-household tests before enabling multi-household writes.

## Confirmed findings

| Area | Evidence in this checkout | Result |
|---|---|---|
| Tenant model | `neon/schema.sql` defines `profiles` and personal tables using `profile_id`; no `households`, `members`, or `household_id` columns exist. | No database-level household boundary. |
| Public enumeration | `backend/routers/auth.py`, `GET /auth/profiles`, selects all profile IDs, names, primary status and password-presence flags without an auth dependency. | Profile metadata can be enumerated unauthenticated. |
| Profile authorization | `backend/auth_deps.py` and `backend/routers/profiles.py` bind most routes to `principal.profile_id`; `create_profile` has no household identity and computes counts globally. | API profile checks exist, but they cannot enforce household ownership. |
| RLS and DB roles | No Neon RLS policies or app-role migration found. `neon/schema.sql` lines around the final comments contain optional manual `CREATE ROLE`/GRANT notes, including broad CRUD on all tables. | Current protection relies on API code and unspecified Neon credentials/role privileges. |
| SQL construction | Most route queries use psycopg `%s` parameters. Profile update builds a column assignment string, but column names are selected from a fixed allowlist. | No obvious user-controlled SQL identifier injection in the reviewed code; keep the allowlist invariant. |
| Connection handling | `backend/db.py` uses a pool with `max_size=8`, `connect_timeout=10`, and no explicit `sslmode` validation. | Need verify TLS mode in the server-side `DATABASE_URL` and configure pool limits for deployment scale. Never expose this URL. |
| Backups | No backup workflow, pg_dump runbook, backup location, restore drill, or retention record found. | Backup status is unknown; code does not currently provide an independent recovery path. |
| Neon recovery | Read-only Console inspection: Free plan, six-hour history, no snapshots, no schedule; snapshot Create control was disabled. | The account currently has no confirmed snapshot. Scheduled snapshots require upgrade; no plan or billing change was made. |
| Scheduled DB writer | `.github/workflows/weekly-update.yml` can use the repository `DATABASE_URL` secret to sync catalog data. | This automation should receive a catalog-only writer credential, never the broad runtime/migration credential. |
| Cleanup | Migration comments describe deleting expired sessions, pairing codes and rate-limit rows, but no scheduled cleanup job was found. | Define bounded retention and automate cleanup after confirming revocation and audit requirements. |
| Rate-limit/cache fallback | `backend/cache.py` warns when production Redis uses `redis://` and falls back to process-local memory when Redis is unavailable. | If Redis-backed limits are used in production, require TLS and alert/fail closed or use a verified shared DB limiter; local fallback must not silently weaken auth limits. |
| Previous plan accuracy | Existing `docs/PLAN.md` says `/api/v1/auth/open-session` exists; current route declarations in `backend/routers/auth.py` do not contain that endpoint. | Do not base a removal change on the stale claim. Preserve password login only until the Google/household replacement is implemented and tested. |
| Error/log handling | `backend/main.py` returns generic DB errors and logs SQLSTATE plus exception class, not the DSN or SQL. | Good baseline; add request correlation and audit events without tokens, codes, or full email addresses. |
| Health endpoint | `backend/routers/health.py` returns table count, primary profile name and ID. | Unnecessary schema/profile details are exposed by an unauthenticated operational endpoint. Reduce to a minimal liveness result and keep detailed checks private. |
| Secrets in Git | Root `.env` exists and contains a `DATABASE_URL` assignment; the value was not read or printed. `.env` and `web/.env.local` are not tracked by Git and are ignored. | Positive finding; retain this policy and add secret scanning in CI. |
| Live Neon role and RLS | Read-only catalog query through the local DB URL found `BYPASSRLS=true`, `CREATEROLE=true`, `CREATEDB=true`, 15 public tables, zero RLS-enabled/forced tables, zero policies, and CRUD privileges on all 15. | Critical: a separate runtime role and tenant RLS migration are required; do not enable RLS while the app still uses this bypass role. |
| Live Neon TLS | Client-side libpq reported TLS in use. The connection uses `sslmode=require` and `channel_binding=require`; `sslmode=require` does not verify hostname/CA. | Encrypted connection confirmed. Test `verify-full` with the deployment runtime and certificate roots before switching the production connection URL. |
| Neon Admin access | Neon MCP was installed globally but no Neon tools are exposed in this session. The Neon CLI is not installed. | Account plan, branch identity, history-window setting and project membership remain unverified. |
| Local changes | Removed public `GET /api/v1/auth/profiles`, made `/health` return only `{status}`, and added production TLS validation for `DATABASE_URL`. | Local only; not deployed. Focused unit tests pass (reported separately). |
| Repeatable metadata audit | Added `tools/audit_neon_security.py`; it loads the URL without displaying it and executes only read-only catalog queries. | Run it after changing DB roles/RLS and retain only its sanitized output. |
| Migration automation | CI runs tests and deploy gates; no Neon migration execution or database backup job was found. | Production migration should remain a reviewed owner-run action with pre-change recovery evidence. |

## Security target

### Data and access boundary

1. Add `households`, `members`, `devices`, `device_codes`, and `invites`. Add `household_id` to profiles and every user-owned record that needs direct filtering, or use composite foreign keys through profiles where that is the safer schema choice.
2. Store the verified household on the server principal. Never accept the tenant boundary from request JSON, query parameters, or a client-selected profile ID.
3. Use composite constraints such as `(household_id, profile_id)` so a child row cannot reference a profile belonging to another household. Add indexes beginning with `household_id` for tenant reads and deletion/retention operations.
4. Enable PostgreSQL RLS for all household-owned tables. The backend must set a transaction-local tenant context only after it resolves and validates the signed-in member, and the application role must not own tables or have `BYPASSRLS`. Use `FORCE ROW LEVEL SECURITY` where compatible with migrations and maintenance. Keep a separately controlled migration owner role.
5. Keep shared catalog and model-registry data separate from household-owned data. Do not accidentally enable tenant policies that break public catalog reads.
6. Remove public profile enumeration. Profile picker metadata must be returned only after valid account/device authorization and be scoped to the caller’s household.
7. Add authorization tests for every personal-data endpoint proving household A cannot read, create, update, delete, export, list, or guess household B’s profiles, ratings, lists, events, recommendations, devices, invites, or sessions.

### Database credentials and network

- Use a dedicated runtime role with only the minimum operations required by the API. It must not be a superuser, schema owner, or `BYPASSRLS` role. The migration role is separate and used only by an owner-controlled migration process.
- Confirm the Neon connection uses TLS and certificate verification according to Neon’s current connection guidance. Do not set or print a connection URL in source control, build output, test logs, issue text, or chat.
- Restrict Neon project membership and API keys to the smallest set of owner accounts. Require MFA for owner identities, review integrations, remove unused keys, and rotate keys after suspected exposure.
- Keep development, CI, preview and production databases on separate Neon branches/projects and credentials. CI must never receive production `DATABASE_URL`.
- Run `python tools/audit_neon_security.py` before and after role/RLS work. It reports TLS status, role flags, public-table RLS counts and effective CRUD table counts without printing the username or connection string.
- Add safe pool configuration bounds for the chosen host and verify capacity under concurrent load. Do not use unbounded connection creation as a fallback.
- Give catalog ingestion its own role restricted to catalog tables; scheduled CI must never use a migration-owner credential or a role with access to household records.

### Backups and recovery

Use two recovery layers:

1. **Neon history/PITR:** confirm the production project’s history window and plan in the Neon Console. Set the longest affordable window that meets the chosen recovery objective. Treat PITR as rapid recovery, not as the only independent backup.
2. **Independent logical backup:** once per day, create a compressed custom-format `pg_dump` using a read-only/backup credential, encrypt before upload, and store it in a private bucket/account separate from Neon. Retain a rolling 30 days and monthly copies for 12 months as the initial proposal. Store encryption keys separately from the backup objects. Alert on missed or failed jobs. Never store dumps in Git, build artifacts, or public buckets.

Proposed initial targets, to be checked against actual plan and cost:

- **RPO:** 24 hours maximum from independent backups; within the configured Neon history window for PITR.
- **RTO:** restore a tested backup into an isolated Neon project/branch and validate core API data within 4 hours.
- **Restore drill:** quarterly, and before the first production household migration. Restore into an isolated target, validate row counts, foreign keys, tenant isolation and app health, record duration, then destroy the temporary target after owner review.
- **Pre-migration snapshot:** create and verify a recoverable restore point immediately before every production schema/data migration. A snapshot is not permission to run a migration; the migration still requires explicit owner approval.

The plan/retention values above are proposals, not claims about the current Neon account. Neon’s current docs state that history windows vary by plan; the docs currently describe 6 hours on Free, 1 day on paid defaults, and longer configurable windows on higher tiers. Restore replaces all databases on the selected branch and temporarily interrupts connections, so use a recovery branch first when feasible and confirm the target twice.

### Application security and monitoring

- Preserve parameterized SQL and strict schema validation. Add SQL tests for any generated identifier, sort key or filter.
- Remove `GET /api/v1/auth/profiles` or make it authenticated and household-scoped as part of the account migration.
- Return only `{"status":"ok"}` from public liveness checks. Put dependency diagnostics behind internal monitoring or an authenticated readiness endpoint.
- Ensure session revocation occurs immediately when a member/device is removed, with database checks on each request or short-lived revocation state.
- Log security events using internal IDs and event types only. Never log refresh/access tokens, device/invite codes, full emails, database URLs, password material, or raw request bodies/audio.
- Configure alerting for repeated auth failure, rate-limit saturation, unusual exports/deletions, DB connection failures, and backup failures. Keep application logs free of query parameters that may carry user input.
- Namespace any future shared cache entries containing household-specific results by immutable household ID and profile ID. Keep shared catalog cache entries separate from personal recommendation/session entries and test that cache hits cannot cross tenants.
- Add scheduled cleanup for expired sessions, consumed/expired one-time codes and rate-limit buckets with a defined audit retention window; use small batches and report deleted counts without printing identifiers or tokens.
- Add dependency, secret, and migration checks to CI. Pin third-party actions by full commit SHA in a separate hardening change after confirming update policy.

## Phased execution

### Phase 1: Owner-controlled recovery and credential inventory

- Console inspection established the project and branch above, but did not inspect member/API-key lists. Do not use the Neon CLI OAuth flow that requests organization/project deletion privileges for a read-only audit. Use the Console or a narrowly scoped Neon API key if API access becomes necessary.
- Confirm owner account MFA and remove unused access. Rotate any credential believed exposed.
- Owner decision: select and approve any paid Neon plan change. Current Free plan has six-hour history and the UI showed scheduled snapshots unavailable.
- Create/confirm a dedicated runtime DB role and separate migration/backup roles; do not apply role changes to production until the migration has been tested on an isolated branch.
- Configure an independent encrypted backup destination, daily backup cadence, 30-day retention, failure alerting, and quarterly isolated restore drill. Proposed initial objectives: RPO <= 24 hours and RTO <= 4 hours; confirm these objectives before selecting storage and paying for any service.

### Backup and restore runbook (not yet configured)

1. Keep Neon history enabled for quick recovery, but treat it as a short-window convenience only. The current project shows six hours.
2. For independent backups, run `pg_dump` at least daily from a dedicated read-only backup role. Encrypt the dump before upload using a key kept outside GitHub and outside the backup bucket. Use a private bucket with object versioning, lifecycle retention of 30 days, and an immutable retention period if available. Never put a database URL, dump, or encryption key in Git.
3. Store separate credentials for the app, migration runner, and backup job. The app role must not own schema objects, create roles/databases, or bypass RLS. The backup role receives only the read privileges required by `pg_dump`.
4. Alert on missed jobs and failed uploads. Record backup timestamp, schema revision, byte count, checksum, and job result; logs must exclude database URLs and personal row contents.
5. Quarterly, decrypt a copy into a disposable isolated Neon branch or isolated Postgres instance; verify schema and row-count checksums, then remove the restored test copy under the retention policy. Measure RPO/RTO and record evidence.
6. For Neon PITR, restore to a new branch for inspection first. A restore overwrites the selected branch timeline and interrupts its connections; do not select `Restore` on production during a drill. Promote/repoint only after validating data and receiving the production change approval.

### Phase 2: Local schema and API hardening

- Design a new forward-only migration and a documented rollback boundary. Do not modify or rewrite old migration history.
- Add household/member/device/invite tables, tenant keys, composite FKs and RLS policies. Add a dry-run backfill report for current rows; do not infer which Google identity owns data from email alone.
- Remove public profile listing; minimize health data; ensure API-level ownership checks and RLS both reject cross-household IDs.
- Add a role/bootstrap script with placeholders only, secure grants for current tables and default privileges, and a verification SQL report that checks effective grants and RLS flags.
- Add tests for database isolation, unauthenticated enumeration, revocation, migration idempotency, and rollback preconditions.

### Phase 3: Branch validation and production readiness

- Create a Neon development branch and test migration/backfill there using synthetic household fixtures.
- Run unit, API, SQL authorization and restore tests. Compare row counts and query plans before/after the migration.
- Review the exact production migration and restore point. Owner runs it only after approving the migration, backup evidence, timing and rollback plan.
- Verify effective runtime role, RLS, tenant isolation and monitoring in production using two test households. Do not use real household data for adversarial tests.

## Required owner inputs/actions

These cannot be inferred from this checkout and must be completed in the Neon/hosting account:

1. Neon plan and configured history window; target RPO/RTO and acceptable backup cost.
2. Private backup destination and separate encryption-key custody.
3. Whether a valid pre-existing owner identity can be mapped to current profile records; otherwise choose a safe explicit claim/import path.
4. A maintenance window and an explicit approval before any live database migration, role/credential change, restore, deletion or deployment.

No production data migration, role changes, PITR restore, backup export, DNS change, or deployment is authorized by this document.

## Verification checklist

- [ ] `git ls-files` contains no `.env`, local env files, database exports or backup archives.
- [ ] Secret scanner and dependency checks pass without printing secret values.
- [ ] Runtime credential cannot create/drop schema objects or bypass RLS.
- [ ] RLS enabled and forced for every household table; policy tests pass for both reads and writes.
- [ ] No public route returns household/member/profile data or database structure.
- [ ] Household A cannot access any Household B object by ID, guessed ID, list, export or nested route.
- [ ] User-controlled SQL values are parameterized; dynamic identifiers come only from explicit allowlists.
- [ ] Backup job reports success/failure and objects are private and encrypted.
- [ ] Restore drill succeeds on an isolated target and documents measured RPO/RTO.
- [ ] Neon project has a verified recovery point or scheduled snapshot, confirmed in the Console.
- [ ] Migration tested on a Neon branch; rollback limits and data backfill counts reviewed.
- [ ] Production changes were explicitly approved, then validated with synthetic test households.

## References

- [Neon branching, history window and restore overview](https://neon.com/docs/introduction/branching)
- [Neon instant restore and its effects](https://neon.com/docs/postgres/backup-restore/branch-restore)
- [Neon plans and history-window differences](https://neon.com/docs/introduction/plans)
- [Neon instant restore behavior and branch effects](https://neon.com/docs/postgres/backup-restore/branch-restore)
- [Neon connection security and SSL](https://neon.com/docs/connect/connect-securely)
- [PostgreSQL privileges](https://www.postgresql.org/docs/current/ddl-priv.html)
- [PostgreSQL row-level security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- [PostgreSQL `pg_dump` behavior and limits](https://www.postgresql.org/docs/current/app-pgdump.html)
- [OWASP Database Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Database_Security_Cheat_Sheet.html)
