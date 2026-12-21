import rawContract from "../../shared/recsys_contract.json";

export type SurfaceId =
  | "home"
  | "muse"
  | "continue_watching"
  | "weeknight_sub2h"
  | "trending_velocity"
  | "because_you_watched";

export interface SurfaceConfig {
  weights: Record<string, number>;
  max_per_director: number;
  strict_max_runtime: number | null;
}

export interface RecSysContract {
  primary_profile_id: string;
  recency_half_life_days_long: number;
  recency_floor_long: number;
  recency_half_life_days_short: number;
  recency_floor_short: number;
  daily_rotation_band_width: number;
  preview_debounce_ms: number;
  dwell_impression_ms: number;
  min_release_year: number;
  director_fatigue_cap_per_rail: number;
  max_event_meta_bytes: number;
  local_event_ring_capacity: number;
  local_event_ring_hard_cap: number;
  surface_configs: Record<SurfaceId, SurfaceConfig>;
}

export const RECSYS_CONTRACT: RecSysContract = rawContract as RecSysContract;
