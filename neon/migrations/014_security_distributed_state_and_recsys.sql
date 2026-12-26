-- Migration 014: Security invariants, distributed LLM quota/cooldown state,
-- per-profile event uniqueness, movie_open event type, and per-surface recommendation PK.
-- Forward-only and idempotent. Review and apply on a scratch branch before production.

BEGIN;

-- 1. Distributed rate-limit & LLM key-hash cooldown backing store (Tier 2 behind Redis/Upstash)
CREATE TABLE IF NOT EXISTS public.llm_distributed_state (
  state_key   TEXT PRIMARY KEY,
  counter_val BIGINT NOT NULL DEFAULT 0,
  meta_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at  TIMESTAMPTZ NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_llm_distributed_state_expires_at
  ON public.llm_distributed_state (expires_at);

-- 2. Prevent non-Google profiles from holding email-shaped IDs (closes Google pre-hijack)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_profiles_no_email_for_non_google'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_no_email_for_non_google
      CHECK (COALESCE(account_type, 'household') = 'google' OR position('@' in id) = 0)
      NOT VALID;
  END IF;
END $$;

-- 3. Align user_events event_type check with client events (adds movie_open)
DO $$
DECLARE
  chk_name TEXT;
BEGIN
  SELECT conname INTO chk_name
  FROM pg_constraint
  WHERE conrelid = 'public.user_events'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%event_type%';

  IF chk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.user_events DROP CONSTRAINT %I', chk_name);
  END IF;

  ALTER TABLE public.user_events
    ADD CONSTRAINT chk_user_events_event_type
    CHECK (event_type IN (
      'rate', 'like', 'unlike', 'dislike', 'undislike',
      'watch', 'unwatch', 'ignore', 'unignore', 'dismiss',
      'watchlist_add', 'watchlist_remove', 'ott_launch',
      'search', 'skip', 'movie_open', 'profile_info_update'
    ))
    NOT VALID;
END $$;

-- 4. Scope client_event_id uniqueness per profile (prevents cross-tenant suppression oracle)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.user_events'::regclass
      AND conname = 'user_events_client_event_id_key'
  ) THEN
    ALTER TABLE public.user_events DROP CONSTRAINT user_events_client_event_id_key;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_events_profile_client_event
  ON public.user_events (profile_id, client_event_id)
  WHERE client_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_events_profile_type
  ON public.user_events (profile_id, event_type);

-- 5. Per-surface recommendation primary key + explicit MMR rank ordering
ALTER TABLE public.profile_recommendations
  ADD COLUMN IF NOT EXISTS rank INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'profile_recommendations'
      AND column_name = 'surface'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.profile_recommendations'::regclass
        AND contype = 'p'
        AND pg_get_constraintdef(oid) NOT LIKE '%surface%'
    ) THEN
      ALTER TABLE public.profile_recommendations DROP CONSTRAINT profile_recommendations_pkey;
      ALTER TABLE public.profile_recommendations
        ADD CONSTRAINT profile_recommendations_pkey PRIMARY KEY (profile_id, surface, tmdb_id);
    END IF;
  END IF;
END $$;

COMMIT;
