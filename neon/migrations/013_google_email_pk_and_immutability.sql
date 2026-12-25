-- 013_google_email_pk_and_immutability.sql
-- Make normalized lowercase Google email the immutable primary key (public.profiles.id)
-- for all Google-authenticated accounts across every device, website, and ecosystem.
--
-- Guarantees:
-- 1. All foreign keys referencing public.profiles(id) use ON UPDATE CASCADE ON DELETE CASCADE.
-- 2. Any missing google_email is backfilled from neon_auth."user" when available and normalized
--    strictly via lower(btrim(email)) (never stripping dots or +tags).
-- 3. Any duplicate profiles sharing the same normalized Google email are merged non-destructively.
-- 4. Existing Google rows (e.g. g_* or google-*) are re-keyed to id = lower(btrim(google_email)),
--    atomically cascading profile_id across all ratings, lists, watched, watchlist, shares, and events.
-- 5. CHECK constraint chk_profiles_google_email_pk and BEFORE INSERT OR UPDATE trigger
--    trg_profiles_immutable_google_identity prevent changing id, google_email, account_type,
--    auth_provider, or password_hash on Google accounts even via direct SQL updates.

-- 1a. Backfill missing google_email from neon_auth."user" and normalize case/whitespace
DO $$
BEGIN
  IF to_regclass('neon_auth."user"') IS NOT NULL THEN
    UPDATE public.profiles p
    SET google_email = lower(btrim(u.email)),
        updated_at = now()
    FROM neon_auth."user" u
    WHERE p.google_user_id IS NOT NULL
      AND (p.google_email IS NULL OR btrim(p.google_email) = '')
      AND u.id::text = p.google_user_id
      AND u.email IS NOT NULL
      AND position('@' in btrim(u.email)) > 1;
  END IF;
END $$;

UPDATE public.profiles
SET google_email = lower(btrim(google_email)),
    updated_at = now()
WHERE google_email IS NOT NULL
  AND google_email <> lower(btrim(google_email));

-- 1b. Upgrade every foreign key referencing public.profiles(id) to ON UPDATE CASCADE ON DELETE CASCADE
DO $$
DECLARE
  fk RECORD;
  col_list TEXT;
  ref_col_list TEXT;
BEGIN
  FOR fk IN
    SELECT
      c.conname,
      c.conrelid,
      c.conrelid::regclass AS child_table,
      c.conkey,
      c.confkey
    FROM pg_constraint c
    JOIN pg_class parent ON parent.oid = c.confrelid
    JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
    WHERE c.contype = 'f'
      AND parent_ns.nspname = 'public'
      AND parent.relname = 'profiles'
      AND (c.confupdtype <> 'c' OR c.confdeltype <> 'c')
  LOOP
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY u.ord)
      INTO col_list
    FROM unnest(fk.conkey) WITH ORDINALITY AS u(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = fk.conrelid AND a.attnum = u.attnum;

    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY u.ord)
      INTO ref_col_list
    FROM unnest(fk.confkey) WITH ORDINALITY AS u(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = 'public.profiles'::regclass AND a.attnum = u.attnum;

    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.child_table, fk.conname);
    EXECUTE format(
      'ALTER TABLE %s ADD CONSTRAINT %I FOREIGN KEY (%s) REFERENCES public.profiles (%s) ON UPDATE CASCADE ON DELETE CASCADE',
      fk.child_table,
      fk.conname,
      col_list,
      ref_col_list
    );
  END LOOP;
END $$;

-- 1c. Merge any duplicate Google rows sharing the same lower(btrim(google_email)) non-destructively
DO $$
DECLARE
  dup_email RECORD;
  survivor_id TEXT;
  loser RECORD;
BEGIN
  FOR dup_email IN
    SELECT lower(btrim(google_email)) AS norm_email
    FROM public.profiles
    WHERE google_email IS NOT NULL
      AND position('@' in btrim(google_email)) > 1
    GROUP BY lower(btrim(google_email))
    HAVING count(*) > 1
  LOOP
    SELECT p.id
      INTO survivor_id
    FROM public.profiles p
    WHERE lower(btrim(p.google_email)) = dup_email.norm_email
    ORDER BY
      (p.id = dup_email.norm_email) DESC,
      (SELECT count(*) FROM public.profile_ratings r WHERE r.profile_id = p.id) DESC,
      (SELECT count(*) FROM public.profile_movie_lists l WHERE l.profile_id = p.id) DESC,
      p.created_at ASC
    LIMIT 1;

    FOR loser IN
      SELECT *
      FROM public.profiles
      WHERE lower(btrim(google_email)) = dup_email.norm_email
        AND id <> survivor_id
    LOOP
      -- Preserve missing metadata on survivor
      UPDATE public.profiles s
      SET google_user_id = COALESCE(s.google_user_id, loser.google_user_id),
          avatar_url = COALESCE(s.avatar_url, loser.avatar_url),
          google_linked_at = LEAST(COALESCE(s.google_linked_at, loser.google_linked_at), COALESCE(loser.google_linked_at, s.google_linked_at)),
          last_synced_at = GREATEST(COALESCE(s.last_synced_at, loser.last_synced_at), COALESCE(loser.last_synced_at, s.last_synced_at))
      WHERE s.id = survivor_id;

      IF to_regclass('public.profile_ratings') IS NOT NULL THEN
        INSERT INTO public.profile_ratings (profile_id, tmdb_id, media_type, title, stars, review, source, rated_at, updated_at)
        SELECT survivor_id, tmdb_id, media_type, title, stars, review, source, rated_at, updated_at
        FROM public.profile_ratings WHERE profile_id = loser.id
        ON CONFLICT (profile_id, tmdb_id) DO UPDATE
        SET stars = CASE WHEN EXCLUDED.rated_at > public.profile_ratings.rated_at THEN EXCLUDED.stars ELSE public.profile_ratings.stars END,
            rated_at = GREATEST(public.profile_ratings.rated_at, EXCLUDED.rated_at),
            updated_at = now();
      END IF;

      IF to_regclass('public.profile_movie_lists') IS NOT NULL THEN
        INSERT INTO public.profile_movie_lists (profile_id, tmdb_id, media_type, list_type, title, rating, reason, notes, metadata, created_at, updated_at)
        SELECT survivor_id, tmdb_id, media_type, list_type, title, rating, reason, notes, metadata, created_at, updated_at
        FROM public.profile_movie_lists WHERE profile_id = loser.id
        ON CONFLICT (profile_id, tmdb_id, list_type) DO NOTHING;
      END IF;

      IF to_regclass('public.profile_in_progress') IS NOT NULL THEN
        INSERT INTO public.profile_in_progress (profile_id, tmdb_id, platform, launched_at, updated_at)
        SELECT survivor_id, tmdb_id, platform, launched_at, updated_at
        FROM public.profile_in_progress WHERE profile_id = loser.id
        ON CONFLICT (profile_id, tmdb_id) DO UPDATE
        SET platform = CASE WHEN EXCLUDED.launched_at > public.profile_in_progress.launched_at THEN EXCLUDED.platform ELSE public.profile_in_progress.platform END,
            launched_at = GREATEST(public.profile_in_progress.launched_at, EXCLUDED.launched_at);
      END IF;

      IF to_regclass('public.profile_pending_shares') IS NOT NULL THEN
        INSERT INTO public.profile_pending_shares (id, profile_id, url, source_host, raw_text, title, extracted_candidate, note, created_at, updated_at)
        SELECT id, survivor_id, url, source_host, raw_text, title, extracted_candidate, note, created_at, updated_at
        FROM public.profile_pending_shares WHERE profile_id = loser.id
        ON CONFLICT DO NOTHING;
      END IF;

      IF to_regclass('public.custom_items') IS NOT NULL THEN
        INSERT INTO public.custom_items (tmdb_id, profile_id, payload, added_at)
        SELECT tmdb_id, survivor_id, payload, added_at
        FROM public.custom_items WHERE profile_id = loser.id
        ON CONFLICT (profile_id, tmdb_id) DO NOTHING;
      END IF;

      IF to_regclass('public.profile_addons') IS NOT NULL THEN
        INSERT INTO public.profile_addons (profile_id, addon_key, addon_label, addon_value, addon_meta, created_at, updated_at)
        SELECT survivor_id, addon_key, addon_label, addon_value, addon_meta, created_at, updated_at
        FROM public.profile_addons WHERE profile_id = loser.id
        ON CONFLICT (profile_id, addon_key) DO NOTHING;
      END IF;

      IF to_regclass('public.profile_share_history') IS NOT NULL THEN
        UPDATE public.profile_share_history SET profile_id = survivor_id WHERE profile_id = loser.id;
      END IF;

      IF to_regclass('public.user_events') IS NOT NULL THEN
        UPDATE public.user_events SET profile_id = survivor_id WHERE profile_id = loser.id;
      END IF;

      IF to_regclass('public.impressions') IS NOT NULL THEN
        UPDATE public.impressions SET profile_id = survivor_id WHERE profile_id = loser.id;
      END IF;

      IF to_regclass('public.profile_recommendations') IS NOT NULL THEN
        INSERT INTO public.profile_recommendations (profile_id, tmdb_id, surface, media_type, title, score, match_pct, reason, anchor_tmdb_id, model_version, model_scores, is_stale, generated_at)
        SELECT survivor_id, tmdb_id, surface, media_type, title, score, match_pct, reason, anchor_tmdb_id, model_version, model_scores, is_stale, generated_at
        FROM public.profile_recommendations WHERE profile_id = loser.id
        ON CONFLICT (profile_id, tmdb_id) DO NOTHING;
      END IF;

      IF to_regclass('public.profile_model_state') IS NOT NULL THEN
        INSERT INTO public.profile_model_state (profile_id, model_version, ridge_w, linucb_a, linucb_b, event_count, state_meta, trained_at, updated_at)
        SELECT survivor_id, model_version, ridge_w, linucb_a, linucb_b, event_count, state_meta, trained_at, updated_at
        FROM public.profile_model_state WHERE profile_id = loser.id
        ON CONFLICT (profile_id) DO NOTHING;
      END IF;

      IF to_regclass('public.profile_sessions') IS NOT NULL THEN
        UPDATE public.profile_sessions SET profile_id = survivor_id WHERE profile_id = loser.id;
      END IF;

      IF to_regclass('public.pairing_codes') IS NOT NULL THEN
        UPDATE public.pairing_codes SET profile_id = survivor_id WHERE profile_id = loser.id;
      END IF;

      DELETE FROM public.profiles WHERE id = loser.id;
    END LOOP;
  END LOOP;
END $$;

-- Re-key all legacy Google profiles to their canonical lowercase email primary key
UPDATE public.profiles
SET id = lower(btrim(google_email)),
    google_email = lower(btrim(google_email)),
    account_type = 'google',
    auth_provider = 'google',
    password_hash = NULL,
    updated_at = now()
WHERE (account_type = 'google' OR auth_provider = 'google' OR google_user_id IS NOT NULL)
  AND google_email IS NOT NULL
  AND position('@' in btrim(google_email)) > 1
  AND id <> lower(btrim(google_email));

-- 1d. Enforce unique normalized email index and primary-key check constraint
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_google_email_lower_uniq
  ON public.profiles (lower(google_email))
  WHERE google_email IS NOT NULL;

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS chk_profiles_google_email_pk;
ALTER TABLE public.profiles ADD CONSTRAINT chk_profiles_google_email_pk
  CHECK (
    account_type <> 'google'
    OR (
      google_email IS NOT NULL
      AND google_email = lower(btrim(google_email))
      AND position('@' in google_email) > 1
      AND id = google_email
      AND auth_provider = 'google'
    )
  );

-- 1e. Database-enforced immutability trigger: nobody (not even direct SQL updates)
-- can alter a Google account's primary key (id), google_email, account_type,
-- auth_provider, or password_hash once keyed by lowercase Google email.
CREATE OR REPLACE FUNCTION public.enforce_immutable_google_identity()
RETURNS TRIGGER AS $$
DECLARE
  norm_email TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.account_type = 'google' OR NEW.auth_provider = 'google' OR NEW.google_email IS NOT NULL THEN
      norm_email := lower(btrim(COALESCE(NEW.google_email, '')));
      IF norm_email = '' OR position('@' in norm_email) <= 1 THEN
        RAISE EXCEPTION 'Google accounts require a valid normalized google_email as primary key'
          USING ERRCODE = '23514';
      END IF;
      NEW.google_email := norm_email;
      NEW.id := norm_email;
      NEW.account_type := 'google';
      NEW.auth_provider := 'google';
      NEW.password_hash := NULL;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.account_type = 'google' THEN
    norm_email := lower(btrim(COALESCE(OLD.google_email, '')));
    -- Allow one-time legacy migration (e.g. g_* / google-* -> lower(btrim(google_email)))
    IF OLD.id <> norm_email AND norm_email <> '' AND NEW.id = norm_email THEN
      NEW.google_email := norm_email;
      NEW.account_type := 'google';
      NEW.auth_provider := 'google';
      NEW.password_hash := NULL;
      RETURN NEW;
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.google_email IS DISTINCT FROM OLD.google_email
      OR NEW.account_type IS DISTINCT FROM 'google'
      OR NEW.auth_provider IS DISTINCT FROM 'google'
      OR NEW.password_hash IS NOT NULL THEN
      RAISE EXCEPTION 'Google account primary key (id) and email are immutable'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_profiles_immutable_google_identity ON public.profiles;
CREATE TRIGGER trg_profiles_immutable_google_identity
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.enforce_immutable_google_identity();
