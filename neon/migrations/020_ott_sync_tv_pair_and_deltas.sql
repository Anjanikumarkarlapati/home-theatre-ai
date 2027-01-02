-- Migration 020: Durable TV QR Pairing, Real-Time Sync Delta Ledger, OTT Connections & Remote Command Relay
-- Additive, idempotent migration safe to apply on Neon Postgres 17.
-- Hardened with ENABLE + FORCE Row-Level Security matching migration 019.

BEGIN;

-- 1. Durable TV QR pairing sessions (replaces volatile L1 in-memory fallback across serverless instances)
CREATE TABLE IF NOT EXISTS public.tv_pair_sessions (
    code               TEXT PRIMARY KEY,
    poll_secret_hash   TEXT NOT NULL,
    status             TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'approved', 'claimed', 'expired')),
    auth_provider      TEXT
                       CHECK (auth_provider IS NULL OR auth_provider IN ('google', 'local')),
    profile_id         TEXT REFERENCES public.profiles(id) ON DELETE CASCADE,
    approved_payload   JSONB,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    approved_at        TIMESTAMPTZ,
    claimed_at         TIMESTAMPTZ,
    expires_at         TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tv_pair_sessions_expires
    ON public.tv_pair_sessions (expires_at);

-- 2. Monotonic sync revision counter on profiles for instant SSE delta catch-up
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS sync_rev BIGINT NOT NULL DEFAULT 0;

-- 3. Idempotent cross-device profile delta ledger (powers SSE real-time push + HLC merge)
CREATE TABLE IF NOT EXISTS public.profile_sync_deltas (
    seq                BIGSERIAL PRIMARY KEY,
    profile_id         TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    client_event_id    TEXT NOT NULL,
    device_id          TEXT NOT NULL DEFAULT 'unknown',
    hlc_ts             TEXT NOT NULL,
    op_type            TEXT NOT NULL
                       CHECK (op_type IN (
                           'rate', 'like', 'unlike', 'dislike', 'undislike',
                           'watch', 'unwatch', 'watchlist_add', 'watchlist_remove',
                           'ignore', 'unignore', 'abandoned', 'progress',
                           'ott_import_batch', 'profile_patch', 'pref_update'
                       )),
    payload            JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (profile_id, client_event_id)
);

CREATE INDEX IF NOT EXISTS idx_profile_sync_deltas_profile_seq
    ON public.profile_sync_deltas (profile_id, seq);

-- 4. Compliant OTT import & connected tracker provenance (zero OTT passwords stored)
CREATE TABLE IF NOT EXISTS public.profile_ott_connections (
    profile_id             TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    provider               TEXT NOT NULL
                           CHECK (provider IN (
                               'trakt', 'letterboxd', 'netflix_export',
                               'prime_export', 'jiohotstar_export', 'appletv_export',
                               'imdb_export', 'companion_helper'
                           )),
    external_handle        TEXT,
    encrypted_tokens_json  TEXT,
    import_summary         JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_synced_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, provider)
);

-- 5. Short-TTL server-backed TV remote command relay (works cross-device without Supabase Realtime)
CREATE TABLE IF NOT EXISTS public.remote_command_queue (
    id                 BIGSERIAL PRIMARY KEY,
    pair_code          TEXT NOT NULL,
    command_id         TEXT NOT NULL,
    command_type       TEXT NOT NULL CHECK (command_type IN ('voice_query', 'share_link', 'nav_action')),
    payload            JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at         TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '60 seconds'),
    acknowledged_at    TIMESTAMPTZ,
    UNIQUE (pair_code, command_id)
);

CREATE INDEX IF NOT EXISTS idx_remote_command_queue_code_id
    ON public.remote_command_queue (pair_code, id);

-- 6. Guarantee idempotent impressions upsert index exists
CREATE UNIQUE INDEX IF NOT EXISTS uq_impressions_profile_client_id
    ON public.impressions (profile_id, client_impression_id)
    WHERE (client_impression_id IS NOT NULL);

-- 7. Enforce ENABLE + FORCE Row-Level Security across all 4 new tables (matching migration 019)
ALTER TABLE public.tv_pair_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tv_pair_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tv_pair_sessions_service_manage ON public.tv_pair_sessions;
CREATE POLICY tv_pair_sessions_service_manage
    ON public.tv_pair_sessions
    FOR ALL
    USING (
        current_user IN ('neondb_owner', 'ht_runtime')
        OR current_setting('app.bypass_rls', true) = 'on'
    )
    WITH CHECK (
        current_user IN ('neondb_owner', 'ht_runtime')
        OR current_setting('app.bypass_rls', true) = 'on'
    );

ALTER TABLE public.profile_sync_deltas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profile_sync_deltas FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS profile_sync_deltas_tenant_isolation ON public.profile_sync_deltas;
CREATE POLICY profile_sync_deltas_tenant_isolation
    ON public.profile_sync_deltas
    FOR ALL
    USING (
        current_user = 'neondb_owner'
        OR current_setting('app.bypass_rls', true) = 'on'
        OR NULLIF(current_setting('app.profile_id', true), '') = profile_id
    )
    WITH CHECK (
        current_user = 'neondb_owner'
        OR current_setting('app.bypass_rls', true) = 'on'
        OR NULLIF(current_setting('app.profile_id', true), '') = profile_id
    );

ALTER TABLE public.profile_ott_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profile_ott_connections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS profile_ott_connections_tenant_isolation ON public.profile_ott_connections;
CREATE POLICY profile_ott_connections_tenant_isolation
    ON public.profile_ott_connections
    FOR ALL
    USING (
        current_user = 'neondb_owner'
        OR current_setting('app.bypass_rls', true) = 'on'
        OR NULLIF(current_setting('app.profile_id', true), '') = profile_id
    )
    WITH CHECK (
        current_user = 'neondb_owner'
        OR current_setting('app.bypass_rls', true) = 'on'
        OR NULLIF(current_setting('app.profile_id', true), '') = profile_id
    );

ALTER TABLE public.remote_command_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.remote_command_queue FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS remote_command_queue_service_manage ON public.remote_command_queue;
CREATE POLICY remote_command_queue_service_manage
    ON public.remote_command_queue
    FOR ALL
    USING (
        current_user IN ('neondb_owner', 'ht_runtime')
        OR current_setting('app.bypass_rls', true) = 'on'
    )
    WITH CHECK (
        current_user IN ('neondb_owner', 'ht_runtime')
        OR current_setting('app.bypass_rls', true) = 'on'
    );

COMMIT;
