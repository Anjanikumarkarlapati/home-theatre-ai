-- Migration 002: RFC 8725 JWT Profile Auth, Refresh Token Rotation, Pairing Codes & Idempotent Impressions
-- Safe, idempotent migration for Neon Lakebase Postgres 17.

-- 1. Track per-profile token version so password updates immediately revoke old access JWTs
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;

-- 2. Refresh token sessions with family-based replay detection and 5s grace window
CREATE TABLE IF NOT EXISTS public.profile_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id UUID NOT NULL,
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  previous_token_hash TEXT,
  rotated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  device_label TEXT NOT NULL DEFAULT 'web',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_profile_sessions_profile
  ON public.profile_sessions (profile_id, revoked_at, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_profile_sessions_family
  ON public.profile_sessions (family_id);

-- 3. Single-use CSPRNG 6-character pairing codes for phone remote -> rmt+jwt exchange
CREATE TABLE IF NOT EXISTS public.pairing_codes (
  code_hash TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_by_jti TEXT NOT NULL DEFAULT '',
  consumed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pairing_codes_profile_expires
  ON public.pairing_codes (profile_id, expires_at DESC);

-- 4. Idempotent dwell-gated impressions
ALTER TABLE public.impressions
  ADD COLUMN IF NOT EXISTS client_impression_id TEXT;

ALTER TABLE public.impressions
  ADD COLUMN IF NOT EXISTS dwell_ms INT NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS uq_impressions_profile_client_id
  ON public.impressions (profile_id, client_impression_id)
  WHERE client_impression_id IS NOT NULL;
