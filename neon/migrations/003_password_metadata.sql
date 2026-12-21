-- Migration 003: Password update timestamp metadata for profiles (idempotent)
-- Safe, non-destructive migration for Neon Lakebase Postgres 17.
-- Never exposes password_hash in views or API responses.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS password_updated_at TIMESTAMPTZ;

CREATE OR REPLACE VIEW public.v_profile_summary AS
SELECT
  p.id,
  p.display_name,
  p.avatar_initials,
  p.avatar_color,
  p.bio,
  p.favorite_genres,
  p.preferred_languages,
  p.preferred_platforms,
  p.notes,
  p.custom_data,
  p.is_primary,
  p.sort_order,
  p.created_at,
  p.updated_at,
  (SELECT count(*) FROM public.profile_ratings r WHERE r.profile_id = p.id) AS ratings_count,
  (SELECT count(*) FROM public.profile_movie_lists l WHERE l.profile_id = p.id AND l.list_type = 'like') AS likes_count,
  (
    SELECT count(*) FROM (
      SELECT l.tmdb_id FROM public.profile_movie_lists l WHERE l.profile_id = p.id AND l.list_type = 'dislike'
      UNION
      SELECT r.tmdb_id FROM public.profile_ratings r WHERE r.profile_id = p.id AND r.stars <= 2
    ) d
  ) AS dislikes_count,
  (SELECT count(*) FROM public.profile_recommendations rec WHERE rec.profile_id = p.id) AS recommendations_count,
  (SELECT count(*) FROM public.profile_movie_lists l WHERE l.profile_id = p.id AND l.list_type = 'watchlist') AS watchlist_count,
  (SELECT count(*) FROM public.profile_movie_lists l WHERE l.profile_id = p.id AND l.list_type = 'watched') AS watched_count,
  (SELECT count(*) FROM public.profile_addons a WHERE a.profile_id = p.id) AS addons_count,
  p.password_updated_at
FROM public.profiles p
ORDER BY p.is_primary DESC, p.sort_order ASC, p.created_at ASC;
