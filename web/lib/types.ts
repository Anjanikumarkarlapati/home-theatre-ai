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
  language?: string;
  media_type?: string;
  genres: string[];
  genre_ids?: number[];
  moods: string[];
  categories: string[];
  platforms: string[];
  ott_access?: string;
  is_dub?: boolean;
  is_family_safe?: boolean;
  is_lang_verified?: boolean;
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
  actions: MovieAction[];
  social: MovieSocial;
  classifier: MovieClassifier;
}

export interface MenuItem {
  key: string;
  label: string;
  color: string;
}

export interface CatalogMeta {
  build_day: string;
  total_movies: number;
  counts_by_lang: Record<string, number>;
  menu: MenuItem[];
  new_arrivals: number[];
  classics_2000s: number[];
  monthly: Record<string, number[]>;
  classifier_model: Record<string, unknown>;
}

export interface RatingEvent {
  item_id: number;
  type: "rate" | "like" | "unlike" | "dislike" | "ignore" | "watch" | "unwatch";
  value?: number;
  ts: number;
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
}

export interface ProfileData {
  ratings: Record<string, number>;
  ratingTs: Record<string, number>;
  likes: number[];
  dislikes: number[];
  ignored: number[];
  watched: number[];
  watchlist: number[];
  customItems: CustomMovieItem[];
  addons: string[];
  events: RatingEvent[];
}

export interface Profile {
  id: string;
  name: string;
  isPrimary: boolean;
  passwordHash: string | null;
  createdAt: number;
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
}

export interface ConciergeResponse {
  query: string;
  items: Array<{
    tmdb_id: number;
    title: string;
    score?: number;
    reason?: string;
  }>;
  summary?: string;
}

export interface TasteModel {
  anchorMovie: Movie | null;
  genreWeights: Record<string, number>;
  moodWeights: Record<string, number>;
  langWeights: Record<string, number>;
  directorWeights: Record<string, number>;
  positiveIds: Set<number>;
  negativeIds: Set<number>;
  excludedIds: Set<number>;
  ratedCount: number;
  dominantGenre: string | null;
  dominantMood: string | null;
  dominantLang: string | null;
  dnaTags: string[];
}

export interface VoiceConfig {
  supabaseUrl: string;
  supabaseKey: string;
  hotlineNumber: string;
  fixedCode: string;
}
