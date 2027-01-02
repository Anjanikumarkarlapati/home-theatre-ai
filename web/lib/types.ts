export interface MovieAction {
  platform: string;
  package?: string;
  launch_url: string;
  tv_url?: string;
  deep_link?: string;
  access?: string;
  is_direct?: boolean;
}

export interface MovieSocial {
  buzz_score?: number;
  reddit_mentions?: number;
  x_mentions?: number;
  instagram_mentions?: number;
  sentiment?: string;
  summary?: string;
  badge?: string;
  velocity_score?: number | null;
  rank_delta?: number | null;
  trend_badge?: "rising" | "steady" | "falling" | null;
  [key: string]: unknown;
}

export interface MovieClassifier {
  confidence?: number;
  primary_mood?: string;
  top_moods?: string[];
  model_version?: string;
  [key: string]: unknown;
}

export interface Movie {
  id: number;
  title: string;
  original_title?: string;
  release_date?: string;
  year: string;
  is_released: boolean;
  score: string;
  score_num?: number;
  bayesian_quality: number;
  vote_count?: number;
  runtime?: number | null;
  lang_code: string;
  original_language?: string;
  language?: string;
  media_type?: string;
  genres: string[];
  genre_ids?: number[];
  moods: string[];
  categories: string[];
  taste_categories?: string[];
  seasonal_tags?: string[];
  platforms: string[];
  ott_access?: string;
  is_dub?: boolean;
  is_dubbed?: boolean;
  dub_lang?: string;
  is_family_safe?: boolean;
  is_lang_verified?: boolean;
  is_ott_available?: boolean;
  ott_first_seen_at?: string | null;
  ott_verified_at?: string | null;
  ott_platform_added_at?: string | null;
  is_released_today?: boolean;
  ott_added_today?: boolean;
  is_released_this_week?: boolean;
  ott_added_this_week?: boolean;
  release_freshness_date?: string | null;
  collection_id?: number | null;
  collection_name?: string | null;
  is_new?: boolean;
  freshness?: number;
  director?: string;
  cast?: string;
  overview?: string;
  why?: string;
  keywords?: string[];
  poster_url?: string;
  backdrop_url?: string;
  trailer_url?: string;
  fan_consensus?: string;
  buzz_source?: string;
  real_buzz_mentions?: number;
  entity_id?: string;
  audio_langs?: string[];
  audio_languages?: string[];
  actions: MovieAction[];
  social: MovieSocial;
  classifier: MovieClassifier;
}

export interface MenuItem {
  key: string;
  label: string;
  color: string;
}

export interface NewThisWeekWindowMeta {
  today: string;
  week_start: string;
  window_days: number;
  ott_verified_count: number;
  today_count: number;
  dubbed_count: number;
  fallback_used: boolean;
}

export interface WeekendReleasesMeta {
  week_label: string;
  updated_at?: string;
  all: number[];
  te: number[];
  hi: number[];
  en: number[];
}

export interface CatalogMeta {
  build_day: string;
  daily_refresh_at?: string;
  daily_refresh_ist?: string;
  total_movies: number;
  counts_by_lang: Record<string, number>;
  menu: MenuItem[];
  new_arrivals: number[];
  new_this_week?: number[];
  released_today?: number[];
  new_this_week_fallback?: boolean;
  new_this_week_window?: NewThisWeekWindowMeta;
  weekend_releases?: WeekendReleasesMeta;
  upcoming_ott?: number[];
  active_ist_festival?: {
    key: string;
    label: string;
    is_devotional: boolean;
    eligible_langs: string[];
  } | null;
  classics_2000s: number[];
  telugu_dubbed_ml?: number[];
  telugu_dubbed_ta?: number[];
  telugu_dubbed_all?: number[];
  underrated_gems?: number[];
  monthly: Record<string, number[]>;
  classifier_model: Record<string, unknown>;
}

export interface RatingEvent {
  client_event_id?: string;
  item_id: number;
  type:
    | "rate"
    | "like"
    | "unlike"
    | "dislike"
    | "ignore"
    | "unignore"
    | "dismiss"
    | "watch"
    | "unwatch"
    | "watchlist"
    | "unwatchlist"
    | "movie_open"
    | "ott_launch"
    | "search"
    | "skip";
  value?: number;
  meta?: Record<string, unknown>;
  ts: number;
  synced?: boolean;
}

export interface InProgressEntry {
  movie_id: number;
  platform: string;
  launched_at: number;
}

export interface QueuedImpression {
  client_impression_id: string;
  tmdb_id: number;
  surface: string;
  position: number;
  dwell_ms: number;
  clicked: boolean;
  shown_at: number;
  model_version?: string;
  score?: number;
  is_explore?: boolean;
  propensity?: number;
  synced?: boolean;
}

export interface CustomMovieItem {
  id: number;
  title: string;
  year: string;
  genres: string[];
  lang_code: string;
  stars?: number;
  note?: string;
  added_at: number;
  original_title?: string;
  original_language?: string;
  overview?: string;
  poster_url?: string;
  score?: string;
  score_num?: number;
  vote_count?: number;
  release_date?: string;
  is_released?: boolean;
  source?: string;
  added_from_url?: string;
}

export interface PendingShareItem {
  id: string;
  url: string;
  sourceHost: string;
  rawText?: string;
  title?: string;
  extractedCandidate?: string;
  createdAt: number;
  note?: string;
}

export interface OttImportProviderSummary {
  lastImportedAt: number;
  matched: number;
  watched?: number;
  likes?: number;
  dislikes?: number;
  watchlist?: number;
  abandoned?: number;
  sourceMode?: string;
  handle?: string;
}

export interface ProfileData {
  ratings: Record<string, number>;
  ratingTs: Record<string, number>;
  likes: number[];
  dislikes: number[];
  ignored: number[];
  watched: number[];
  watchlist: number[];
  abandoned?: number[];
  ottImportMeta?: Record<string, OttImportProviderSummary>;
  syncRev?: number;
  inProgress?: InProgressEntry[];
  customItems: CustomMovieItem[];
  pendingShares?: PendingShareItem[];
  addons: string[];
  events: RatingEvent[];
}

export type ProfileAccountType = "google" | "household" | "guest";

export interface Profile {
  id: string;
  name: string;
  isPrimary: boolean;
  passwordHash: string | null;
  createdAt: number;
  accountType?: ProfileAccountType;
  email?: string | null;
  localUsername?: string | null;
  avatarUrl?: string | null;
  data: ProfileData;
}

export interface MusePick {
  movie: Movie;
  score: number;
  noveltyScore: number;
  bridgeScore: number;
  anchorId: number | null;
  anchorTitle: string | null;
  museReason: string;
  availableInIndia: boolean;
  primaryOtt: string | null;
  availabilityMessage: string;
}

export interface RankedCard {
  movie: Movie;
  score: number;
  reason?: string;
  surface: string;
  availableInIndia?: boolean;
  primaryOtt?: string | null;
  availabilityMessage?: string;
}

export interface ConciergeResponse {
  query: string;
  items: Array<{
    tmdb_id: number;
    title: string;
    score?: number;
    reason?: string;
  }>;
  muse_discoveries?: Array<{
    tmdb_id: number;
    title: string;
    score?: number;
    novelty_score?: number;
    bridge_score?: number;
    anchor_id?: number | null;
    anchor_title?: string | null;
    muse_reason?: string;
  }>;
  summary?: string;
}

export interface TasteInterestCluster {
  id: string;
  label: string;
  genres: string[];
  moods: string[];
  langCode: string | null;
  weight: number;
  anchorMovie: Movie | null;
  movieIds: number[];
}

export interface TasteModel {
  anchorMovie: Movie | null;
  genreWeights: Record<string, number>;
  moodWeights: Record<string, number>;
  langWeights: Record<string, number>;
  directorWeights: Record<string, number>;
  actorWeights: Record<string, number>;
  platformWeights: Record<string, number>;
  keywordWeights?: Record<string, number>;
  positiveIds: Set<number>;
  negativeIds: Set<number>;
  abandonedIds?: Set<number>;
  excludedIds: Set<number>;
  ratedCount: number;
  signalCount: number;
  dominantGenre: string | null;
  dominantMood: string | null;
  dominantLang: string | null;
  dominantPlatform: string | null;
  dnaTags: string[];
  interestClusters?: TasteInterestCluster[];
  genreDistribution?: Record<string, number>;
  langDistribution?: Record<string, number>;
  eraDistribution?: Record<string, number>;
  recentSequenceIds?: number[];
  topDirectors?: Array<{ name: string; weight: number }>;
}

export interface VoiceConfig {
  supabaseUrl: string;
  supabaseKey: string;
  hotlineNumber: string;
}

export interface VoiceCommandPayload {
  type: "voice_query" | "share_link";
  query: string;
  ts: number;
  source: "remote" | "agentphone" | "tv";
  command_id?: string;
  share_url?: string;
}
