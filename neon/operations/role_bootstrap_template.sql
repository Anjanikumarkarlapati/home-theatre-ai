-- Neon role bootstrap template. Owner-run only on an isolated branch first.
-- Replace both placeholders with unique names; supply passwords through the Neon Console
-- or a secret manager, never by committing this file with values filled in.
-- Existing objects must remain owned by the migration role. Do not grant membership in
-- the owner role to either service role.

-- Run as the current schema owner / Neon role administrator.
CREATE ROLE ht_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
CREATE ROLE ht_catalog_writer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO ht_runtime, ht_catalog_writer;

-- Current API needs user-data access. This role has no DDL or ownership rights.
-- Keep disabled until the API runs with this credential and tenant RLS is ready;
-- without RLS, table grants alone do not isolate households.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.profiles, public.profile_addons, public.profile_movie_lists,
  public.profile_recommendations, public.user_events, public.impressions,
  public.profile_sessions, public.pairing_codes, public.profile_model_state,
  public.custom_items, public.profile_ratings, public.auth_rate_limits,
  public.profile_in_progress, public.profile_pending_shares,
  public.profile_share_history, public.shared_link_cache,
  public.llm_distributed_state
TO ht_runtime;
GRANT SELECT ON
  public.catalog_movies, public.catalog_embeddings,
  public.catalog_visual_embeddings, public.model_registry
TO ht_runtime;
-- Note: profile_state_audit_log and schema_migrations remain owner-only (no ht_runtime SELECT/DELETE).

-- Scheduled feed sync can write only shared catalog tables.
GRANT SELECT, INSERT, UPDATE ON
  public.catalog_movies, public.catalog_embeddings, public.catalog_visual_embeddings
TO ht_catalog_writer;

-- Verify before placing either URL into hosting/GitHub secrets:
-- SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls FROM pg_roles
-- WHERE rolname IN ('ht_runtime', 'ht_catalog_writer');
-- Neither role may own public tables or have membership in an owner role.
-- Run neon/operations/verify_roles.sql as the schema owner and retain sanitized output.
