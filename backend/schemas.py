"""Pydantic v2 multi-model API contracts for Home Theatre AI (Neon backend)."""

from __future__ import annotations

import json
import math
from datetime import datetime
from typing import Any, Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator, model_validator

from recsys_contract import CONTRACT

MAX_JSONB_BYTES = int(CONTRACT.get("max_event_meta_bytes", 4096))
MAX_EPOCH_MS = 4_102_444_800_000  # 2100-01-01T00:00:00Z
HOUSEHOLD_PROFILE_ID_PATTERN = r"^[a-zA-Z0-9_-]{1,64}$"
PROFILE_ID_PATTERN = r"^(?:[a-zA-Z0-9_-]{1,64}|[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,188}\.[a-z]{2,24})$"
ADDON_KEY_PATTERN = r"^[a-zA-Z0-9_-]{1,64}$"
HEX_COLOR_PATTERN = r"^#[0-9a-fA-F]{3,8}$"
MEDIA_TYPE_PATTERN = r"^[a-zA-Z0-9_-]{1,24}$"
SURFACE_PATTERN = r"^[a-zA-Z0-9_:-]{1,60}$"
_MAX_TAG_ITEM_LEN = 48

ListType = Literal["like", "dislike", "ignored", "watchlist", "watched", "recommendation"]
EventType = Literal[
    "rate",
    "like",
    "unlike",
    "dislike",
    "undislike",
    "watch",
    "unwatch",
    "ignore",
    "unignore",
    "dismiss",
    "watchlist_add",
    "watchlist_remove",
    "ott_launch",
    "search",
    "skip",
    "movie_open",
    "profile_info_update",
]

PROFILE_COLORS = ("#e66c49", "#63b58b", "#c9a461", "#6c91c2", "#a57fb8", "#c26c84")


def _validate_jsonb_size(value: dict[str, Any] | None, *, field_name: str = "payload") -> dict[str, Any] | None:
    if value is None:
        return None
    try:
        encoded = json.dumps(value, separators=(",", ":"), default=str, allow_nan=False).encode("utf-8")
    except ValueError as exc:
        raise ValueError(f"{field_name} contains non-finite numeric values.") from exc
    if len(encoded) > MAX_JSONB_BYTES:
        raise ValueError(f"{field_name} exceeds maximum size of {MAX_JSONB_BYTES} bytes.")
    return value


def _validate_finite_float(value: float | None, *, field_name: str = "value") -> float | None:
    if value is None:
        return None
    if not math.isfinite(float(value)):
        raise ValueError(f"{field_name} must be a finite number.")
    return float(value)


def _validate_tag_list(value: list[str] | None, *, field_name: str = "list") -> list[str] | None:
    if value is None:
        return None
    for item in value:
        if len(item) > _MAX_TAG_ITEM_LEN:
            raise ValueError(f"Each item in {field_name} must be at most {_MAX_TAG_ITEM_LEN} characters.")
    return value


class _ApiModel(BaseModel):
    model_config = ConfigDict(populate_by_name=True, str_strip_whitespace=True)


class _PasswordModel(BaseModel):
    model_config = ConfigDict(populate_by_name=True, str_strip_whitespace=False)


# --- Auth ---


class AuthProfileSummary(_ApiModel):
    profile_id: str
    display_name: str
    is_primary: bool
    has_password: bool


class LoginRequest(_PasswordModel):
    profile_id: str = Field(..., min_length=1, max_length=254, pattern=PROFILE_ID_PATTERN)
    password: str = Field(..., min_length=1, max_length=128)
    device_label: str = Field(default="web", max_length=64)


class GoogleAuthExchangeRequest(_ApiModel):
    neon_token: str = Field(..., min_length=20, max_length=8192, alias="neonToken")
    device_label: str = Field(default="web", max_length=64, alias="deviceLabel")


class AuthTokenResponse(_ApiModel):
    access_token: str
    token_type: Literal["Bearer"] = "Bearer"
    expires_in: int
    profile_id: str
    scopes: list[str]
    account_type: Literal["google", "household"] | None = None
    email: str | None = None
    display_name: str | None = None
    avatar_url: str | None = None


class PairingCodeResponse(_ApiModel):
    code: str
    expires_in: int


class PairExchangeRequest(_ApiModel):
    code: str = Field(..., min_length=6, max_length=12, pattern=r"^[A-Za-z0-9]+$")


# --- Profiles ---


class ProfileBase(_ApiModel):
    display_name: str = Field(..., min_length=1, max_length=60, alias="displayName")
    avatar_color: str = Field(default="#e66c49", max_length=32, pattern=HEX_COLOR_PATTERN, alias="avatarColor")
    bio: str = Field(default="", max_length=400)
    favorite_genres: list[str] = Field(default_factory=list, max_length=25, alias="favoriteGenres")
    preferred_languages: list[str] = Field(
        default_factory=lambda: ["te", "hi", "en"],
        max_length=12,
        alias="preferredLanguages",
    )
    preferred_platforms: list[str] = Field(default_factory=list, max_length=25, alias="preferredPlatforms")
    notes: str = Field(default="", max_length=1000)
    custom_data: dict[str, Any] = Field(default_factory=dict, alias="customData")

    @field_validator("favorite_genres", "preferred_languages", "preferred_platforms")
    @classmethod
    def _cap_tag_items(cls, v: list[str]) -> list[str]:
        return _validate_tag_list(v, field_name="profile tags") or []

    @field_validator("custom_data")
    @classmethod
    def _cap_custom_data(cls, v: dict[str, Any]) -> dict[str, Any]:
        return _validate_jsonb_size(v, field_name="custom_data") or {}


class ProfileCreate(ProfileBase):
    id: str | None = Field(default=None, min_length=1, max_length=64, pattern=HOUSEHOLD_PROFILE_ID_PATTERN)
    password: str | None = Field(default=None, min_length=8, max_length=128)
    confirm_password: str | None = Field(default=None, min_length=1, max_length=128, alias="confirmPassword")

    @field_validator("password", "confirm_password", mode="before")
    @classmethod
    def _preserve_password_whitespace(cls, value: Any) -> Any:
        return value

    @model_validator(mode="after")
    def _check_password_confirmation(self) -> "ProfileCreate":
        if self.confirm_password is not None and self.password is None:
            raise ValueError("Password is required when confirm_password is provided.")
        if self.password is not None and self.confirm_password is not None and self.password != self.confirm_password:
            raise ValueError("Passwords do not match.")
        return self


class ProfileUpdate(_ApiModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=60, alias="displayName")
    avatar_color: str | None = Field(default=None, max_length=32, pattern=HEX_COLOR_PATTERN, alias="avatarColor")
    bio: str | None = Field(default=None, max_length=400)
    favorite_genres: list[str] | None = Field(default=None, max_length=25, alias="favoriteGenres")
    preferred_languages: list[str] | None = Field(default=None, max_length=12, alias="preferredLanguages")
    preferred_platforms: list[str] | None = Field(default=None, max_length=25, alias="preferredPlatforms")
    notes: str | None = Field(default=None, max_length=1000)
    custom_data: dict[str, Any] | None = Field(default=None, alias="customData")

    @field_validator("favorite_genres", "preferred_languages", "preferred_platforms")
    @classmethod
    def _cap_tag_items(cls, v: list[str] | None) -> list[str] | None:
        return _validate_tag_list(v, field_name="profile tags")

    @field_validator("custom_data")
    @classmethod
    def _cap_custom_data(cls, v: dict[str, Any] | None) -> dict[str, Any] | None:
        return _validate_jsonb_size(v, field_name="custom_data")


class ProfileSummaryResponse(_ApiModel):
    id: str
    display_name: str
    avatar_initials: str
    avatar_color: str
    bio: str
    favorite_genres: list[str]
    preferred_languages: list[str]
    preferred_platforms: list[str]
    notes: str
    custom_data: dict[str, Any]
    is_primary: bool
    sort_order: int
    created_at: datetime
    updated_at: datetime
    ratings_count: int = 0
    likes_count: int = 0
    dislikes_count: int = 0
    recommendations_count: int = 0
    watchlist_count: int = 0
    watched_count: int = 0
    addons_count: int = 0
    has_password: bool = False
    password_updated_at: datetime | None = None
    account_type: Literal["google", "household"] = "household"
    auth_provider: Literal["google", "local"] = "local"
    google_user_id: str | None = None
    google_email: str | None = None
    avatar_url: str | None = None
    google_linked_at: datetime | None = None
    last_synced_at: datetime | None = None
    in_progress_count: int = 0
    pending_shares_count: int = 0


class PasswordSetRequest(_PasswordModel):
    password: str = Field(..., min_length=8, max_length=128)
    confirm_password: str | None = Field(default=None, min_length=1, max_length=128, alias="confirmPassword")
    current_password: str | None = Field(default=None, min_length=1, max_length=128, alias="currentPassword")

    @model_validator(mode="after")
    def _check_confirm_password(self) -> "PasswordSetRequest":
        if self.confirm_password is not None and self.password != self.confirm_password:
            raise ValueError("Passwords do not match.")
        return self


class PasswordSetResponse(_ApiModel):
    profile_id: str
    has_password: bool = True
    password_updated_at: datetime | None = None


class PasswordVerifyRequest(_PasswordModel):
    password: str = Field(..., min_length=1, max_length=128)


class PasswordVerifyResponse(_ApiModel):
    profile_id: str
    verified: bool
    has_password: bool


# --- Add-on Custom User Info ---


class AddonUpsert(_ApiModel):
    addon_key: str | None = Field(default=None, min_length=1, max_length=64, alias="addonKey")
    addon_label: str = Field(..., min_length=1, max_length=80, alias="addonLabel")
    addon_value: str = Field(default="", max_length=1000, alias="addonValue")
    addon_meta: dict[str, Any] = Field(default_factory=dict, alias="addonMeta")

    @field_validator("addon_meta")
    @classmethod
    def _cap_addon_meta(cls, v: dict[str, Any]) -> dict[str, Any]:
        return _validate_jsonb_size(v, field_name="addon_meta") or {}


class AddonResponse(_ApiModel):
    id: Any
    profile_id: str
    addon_key: str
    addon_label: str
    addon_value: str
    addon_meta: dict[str, Any]
    created_at: datetime
    updated_at: datetime


# --- Ratings ---


class RatingUpsert(_ApiModel):
    stars: int = Field(..., ge=1, le=5)
    media_type: str = Field(default="movie", max_length=24, pattern=MEDIA_TYPE_PATTERN, alias="mediaType")
    title: str = Field(default="", max_length=200)
    review: str = Field(default="", max_length=2000)
    source: str = Field(default="app", max_length=40)


class RatingResponse(_ApiModel):
    profile_id: str
    tmdb_id: int
    media_type: str
    title: str
    stars: int
    review: str
    source: str
    rated_at: datetime
    updated_at: datetime


# --- Movie Lists (likes, dislikes, watchlist, watched, recommendation) ---


class MovieListItemUpsert(_ApiModel):
    media_type: str = Field(default="movie", max_length=24, pattern=MEDIA_TYPE_PATTERN, alias="mediaType")
    title: str = Field(default="", max_length=200)
    rating: int | None = Field(default=None, ge=1, le=5)
    reason: str = Field(default="", max_length=500)
    notes: str = Field(default="", max_length=1000)
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("metadata")
    @classmethod
    def _cap_metadata(cls, v: dict[str, Any]) -> dict[str, Any]:
        return _validate_jsonb_size(v, field_name="metadata") or {}


class MovieListItemResponse(_ApiModel):
    profile_id: str
    tmdb_id: int
    media_type: str
    list_type: ListType
    title: str
    rating: int | None = None
    reason: str
    notes: str
    metadata: dict[str, Any]
    created_at: datetime
    updated_at: datetime


# --- Recommendations ---


class RecommendationItem(_ApiModel):
    tmdb_id: int = Field(..., gt=0, le=2_147_483_647, alias="tmdbId")
    media_type: str = Field(default="movie", max_length=24, pattern=MEDIA_TYPE_PATTERN, alias="mediaType")
    title: str = Field(default="", max_length=200)
    score: float = 0.0
    match_pct: int | None = Field(default=None, ge=0, le=100, alias="matchPct")
    reason: str = Field(default="", max_length=500)
    anchor_tmdb_id: int | None = Field(default=None, gt=0, le=2_147_483_647, alias="anchorTmdbId")
    model_version: str = Field(default="stage0-v1", max_length=40, alias="modelVersion")

    @field_validator("score")
    @classmethod
    def _finite_score(cls, v: float) -> float:
        return _validate_finite_float(v, field_name="score") or 0.0


class RecommendationBatchUpsert(_ApiModel):
    items: list[RecommendationItem] = Field(default_factory=list, max_length=200)
    replace_existing: bool = Field(default=True, alias="replaceExisting")


class RecommendationResponse(_ApiModel):
    profile_id: str
    tmdb_id: int
    media_type: str
    title: str
    score: float
    match_pct: int | None = None
    reason: str
    anchor_tmdb_id: int | None = None
    model_version: str
    generated_at: datetime


# --- Custom Items ---


class CustomItemUpsert(_ApiModel):
    payload: dict[str, Any] = Field(default_factory=dict)

    @field_validator("payload")
    @classmethod
    def _cap_payload(cls, v: dict[str, Any]) -> dict[str, Any]:
        return _validate_jsonb_size(v, field_name="payload") or {}


class CustomItemResponse(_ApiModel):
    tmdb_id: int
    profile_id: str
    payload: dict[str, Any]
    added_at: datetime


# --- Full Netflix-Style Profile Overview ---


class ProfileOverviewResponse(_ApiModel):
    profile: ProfileSummaryResponse
    likes: list[MovieListItemResponse]
    ratings: list[RatingResponse]
    recommendations: list[RecommendationResponse]
    dislikes: list[dict[str, Any]]
    watchlist: list[MovieListItemResponse]
    watched: list[MovieListItemResponse]
    addons: list[AddonResponse]
    custom_items: list[CustomItemResponse]


# --- Full Cross-Device Central State Sync (Google Accounts Only) ---


class ProfileStateInProgressItem(_ApiModel):
    movie_id: int = Field(..., gt=0, le=2_147_483_647)
    platform: str = Field(default="OTT", min_length=1, max_length=64)
    launched_at: int = Field(default=0, ge=0, le=MAX_EPOCH_MS)


class ProfileStatePendingShareItem(_ApiModel):
    id: str = Field(..., min_length=1, max_length=64)
    url: str = Field(..., min_length=1, max_length=500, pattern=r"^https?://\S+$")
    source_host: str = Field(default="social", min_length=1, max_length=80, alias="sourceHost")
    raw_text: str | None = Field(default=None, max_length=600, alias="rawText")
    title: str | None = Field(default=None, max_length=200)
    extracted_candidate: str | None = Field(default=None, max_length=160, alias="extractedCandidate")
    created_at: int = Field(default=0, ge=0, le=MAX_EPOCH_MS, alias="createdAt")
    note: str | None = Field(default=None, max_length=240)


class ProfileStateCustomItem(_ApiModel):
    id: int = Field(..., gt=0, le=2_147_483_647)
    title: str = Field(..., min_length=1, max_length=120)
    year: str = Field(default="", max_length=10)
    genres: list[str] = Field(default_factory=list, max_length=10)
    lang_code: str = Field(default="te", max_length=8)
    stars: int | None = Field(default=None, ge=1, le=5)
    note: str | None = Field(default=None, max_length=240)
    added_at: int = Field(default=0, ge=0, le=MAX_EPOCH_MS)


class ProfileStatePayload(_ApiModel):
    sync_mode: Literal["merge", "authoritative"] = Field(default="merge", alias="syncMode")
    confirm_mass_clear: bool = Field(default=False, alias="confirmMassClear")
    ratings: dict[str, int] = Field(default_factory=dict)
    rating_ts: dict[str, int] = Field(default_factory=dict, alias="ratingTs")
    likes: list[int] = Field(default_factory=list, max_length=5000)
    dislikes: list[int] = Field(default_factory=list, max_length=5000)
    ignored: list[int] = Field(default_factory=list, max_length=5000)
    watched: list[int] = Field(default_factory=list, max_length=5000)
    watchlist: list[int] = Field(default_factory=list, max_length=5000)
    in_progress: list[ProfileStateInProgressItem] = Field(default_factory=list, max_length=200, alias="inProgress")
    custom_items: list[ProfileStateCustomItem] = Field(default_factory=list, max_length=500, alias="customItems")
    pending_shares: list[ProfileStatePendingShareItem] = Field(default_factory=list, max_length=100, alias="pendingShares")
    addons: list[str] = Field(default_factory=list, max_length=100)

    @field_validator("ratings")
    @classmethod
    def _validate_ratings(cls, v: dict[str, int]) -> dict[str, int]:
        if len(v) > 5000:
            raise ValueError("ratings exceeds maximum of 5000 entries.")
        clean: dict[str, int] = {}
        for key, stars in v.items():
            if not str(key).isdigit():
                raise ValueError(f"Invalid rating movie key: {key}")
            star_int = int(stars)
            if star_int < 1 or star_int > 5:
                raise ValueError(f"Rating stars must be between 1 and 5 for key {key}")
            clean[str(key)] = star_int
        return clean

    @field_validator("likes", "dislikes", "ignored", "watched", "watchlist")
    @classmethod
    def _validate_id_lists(cls, v: list[int]) -> list[int]:
        seen: set[int] = set()
        out: list[int] = []
        for item in v:
            n = int(item)
            if n <= 0 or n > 2_147_483_647:
                raise ValueError("Movie IDs must be positive 32-bit integers.")
            if n not in seen:
                seen.add(n)
                out.append(n)
        return out


class ProfileStateResponse(_ApiModel):
    profile_id: str
    account_type: Literal["google", "household"]
    storage_scope: Literal["neon_central"] = "neon_central"
    last_synced_at: datetime | None = None
    ratings: dict[str, int] = Field(default_factory=dict)
    ratingTs: dict[str, int] = Field(default_factory=dict)
    likes: list[int] = Field(default_factory=list)
    dislikes: list[int] = Field(default_factory=list)
    ignored: list[int] = Field(default_factory=list)
    watched: list[int] = Field(default_factory=list)
    watchlist: list[int] = Field(default_factory=list)
    inProgress: list[dict[str, Any]] = Field(default_factory=list)
    customItems: list[dict[str, Any]] = Field(default_factory=list)
    pendingShares: list[dict[str, Any]] = Field(default_factory=list)
    addons: list[str] = Field(default_factory=list)


# --- Events & Impressions ---


class EventIn(_ApiModel):
    profile_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=254,
        pattern=PROFILE_ID_PATTERN,
        alias="profileId",
    )
    event_type: EventType = Field(..., alias="eventType")
    tmdb_id: int = Field(default=0, ge=0, le=2_147_483_647, alias="tmdbId")
    media_type: str = Field(default="movie", max_length=24, pattern=MEDIA_TYPE_PATTERN, alias="mediaType")
    value: float | None = None
    meta: dict[str, Any] = Field(default_factory=dict)
    device_class: str = Field(default="web", max_length=40, alias="deviceClass")
    client_event_id: str = Field(..., min_length=1, max_length=160, alias="clientEventId")
    created_at: datetime | None = Field(
        default=None,
        validation_alias=AliasChoices("created_at", "createdAt", "occurred_at", "occurredAt"),
    )

    @field_validator("value")
    @classmethod
    def _finite_value(cls, v: float | None) -> float | None:
        return _validate_finite_float(v, field_name="value")

    @field_validator("meta")
    @classmethod
    def _cap_meta(cls, v: dict[str, Any]) -> dict[str, Any]:
        return _validate_jsonb_size(v, field_name="meta") or {}


class EventBatchRequest(_ApiModel):
    events: list[EventIn] = Field(..., min_length=1, max_length=500)


class EventBatchResponse(_ApiModel):
    status: str = "synced"
    received: int
    inserted: int
    duplicates: int
    accepted: int = 0
    acked_ids: list[str] = Field(default_factory=list)


class ImpressionIn(_ApiModel):
    profile_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=254,
        pattern=PROFILE_ID_PATTERN,
        alias="profileId",
    )
    surface: str = Field(..., min_length=1, max_length=60, pattern=SURFACE_PATTERN)
    position: int = Field(..., ge=0, le=1000)
    tmdb_id: int = Field(..., ge=0, le=2_147_483_647, alias="tmdbId")
    score: float | None = None
    propensity: float | None = Field(default=None, gt=0.0, le=1.0)
    model_version: str = Field(default="stage0-v1", max_length=40, alias="modelVersion")
    is_explore: bool = Field(default=False, alias="isExplore")
    clicked: bool = False
    dwell_ms: int = Field(default=0, ge=0, le=3_600_000, alias="dwellMs")
    client_impression_id: str | None = Field(default=None, max_length=160, alias="clientImpressionId")

    @field_validator("score")
    @classmethod
    def _finite_score(cls, v: float | None) -> float | None:
        return _validate_finite_float(v, field_name="score")

    @field_validator("propensity")
    @classmethod
    def _finite_propensity(cls, v: float | None) -> float | None:
        val = _validate_finite_float(v, field_name="propensity")
        if val is not None and (val <= 0.0 or val > 1.0):
            raise ValueError("propensity must satisfy 0 < propensity <= 1.")
        return val


class ImpressionBatchRequest(_ApiModel):
    impressions: list[ImpressionIn] = Field(..., min_length=1, max_length=500)


class ImpressionBatchResponse(_ApiModel):
    status: str = "ok"
    inserted: int
    accepted: int = 0
    acked_ids: list[str] = Field(default_factory=list)


# --- RecSys Generation & Agentic RAG Concierge ---


class RecommendationGenerateRequest(_ApiModel):
    lang: str | None = Field(default=None, max_length=12)
    platform: str | None = Field(default=None, max_length=60)
    max_runtime: int | None = Field(default=None, ge=1, le=600, alias="maxRuntime")
    top_k: int = Field(default=20, ge=1, le=100, alias="topK")
    replace_existing: bool = Field(default=True, alias="replaceExisting")
    use_embeddings: bool = Field(default=True, alias="useEmbeddings")
    surface: str = Field(default="home", min_length=1, max_length=60, pattern=SURFACE_PATTERN)
    force_refresh: bool = Field(default=False, alias="forceRefresh")
    latency_budget_ms: float = Field(default=300.0, ge=50.0, le=5000.0, alias="latencyBudgetMs")


class RecommendationRankedItem(_ApiModel):
    tmdb_id: int = Field(..., gt=0)
    title: str = Field(default="", max_length=200)
    score: float = 0.0
    match_pct: int = Field(default=0, ge=0, le=100)
    why: str = Field(default="", max_length=500)
    anchor_tmdb_id: int | None = Field(default=None, gt=0)
    model_scores: dict[str, float] = Field(default_factory=dict)


class MuseDiscoveryItem(_ApiModel):
    tmdb_id: int = Field(..., gt=0)
    title: str = Field(default="", max_length=200)
    lang_code: str = Field(default="", max_length=12)
    score: float = 0.0
    novelty_score: float = 0.0
    bridge_score: float = 0.0
    anchor_id: int | None = Field(default=None, gt=0)
    anchor_title: str | None = Field(default=None, max_length=200)
    muse_reason: str = Field(default="", max_length=500)


class RecommendationGenerateResponse(_ApiModel):
    profile_id: str
    model_version: str = Field(default="recsys-v1", max_length=64)
    cold_start_stage: str = Field(default="cold", max_length=40)
    active_models: list[str] = Field(default_factory=list)
    latency_ms: float = 0.0
    persisted_count: int = 0
    served_from_cache: bool = False
    fallback_used: bool = False
    candidate_count: int = 0
    items: list[RecommendationRankedItem] = Field(default_factory=list)
    muse_discoveries: list[MuseDiscoveryItem] = Field(default_factory=list)


class RetrainTriggerResponse(_ApiModel):
    profile_id: str
    scheduled: bool
    reason: str = ""


class OfflineEvalMetricsResponse(_ApiModel):
    profile_id: str | None = None
    champion_version: str
    decision: dict[str, Any] = Field(default_factory=dict)
    metrics_by_version: dict[str, Any] = Field(default_factory=dict)
    total_impressions: int = 0


class ConciergeRequest(_ApiModel):
    query: str = Field(..., min_length=1, max_length=400)
    lang: str | None = Field(default=None, max_length=12)
    platform: str | None = Field(default=None, max_length=60)
    max_runtime: int | None = Field(default=None, ge=1, le=600, alias="maxRuntime")
    top_k: int = Field(default=10, ge=1, le=50, alias="topK")
    use_llm: bool = Field(default=False, alias="useLlm")


class ConciergeResponse(_ApiModel):
    profile_id: str
    model_version: str = Field(default="recsys-v1", max_length=64)
    cold_start_stage: str = Field(default="cold", max_length=40)
    active_models: list[str] = Field(default_factory=list)
    latency_ms: float = 0.0
    parsed_constraints: dict[str, Any] | None = None
    critique_trace: dict[str, Any] | None = None
    items: list[RecommendationRankedItem] = Field(default_factory=list)
    muse_discoveries: list[MuseDiscoveryItem] = Field(default_factory=list)


# --- Smart Search (Full-DB + Fuzzy + Gemini LLM + TMDB Internet) & Voice Assistant ---


class SmartSearchItem(_ApiModel):
    tmdb_id: int = Field(..., gt=0)
    title: str = Field(..., max_length=240)
    year: int | None = None
    original_language: str = Field(default="", max_length=24)
    lang_code: str = Field(default="", max_length=12)
    genres: list[str] = Field(default_factory=list)
    moods: list[str] = Field(default_factory=list)
    platforms: list[str] = Field(default_factory=list)
    director: str = Field(default="", max_length=200)
    cast: list[str] = Field(default_factory=list)
    overview: str = Field(default="", max_length=1200)
    vote_average: float = 0.0
    vote_count: int = 0
    poster_path: str = Field(default="", max_length=400)
    source: Literal["catalog", "ai_catalog", "internet"] = "catalog"
    match_score: float = 0.0
    match_reason: str = Field(default="", max_length=240)


class SmartSearchRequest(_ApiModel):
    query: str = Field(..., min_length=1, max_length=200)
    lang: str | None = Field(default=None, max_length=12, pattern=r"^[a-zA-Z-]{1,12}$")
    limit: int = Field(default=24, ge=1, le=50)
    use_llm: bool = Field(default=True, alias="useLlm")
    use_internet: bool = Field(default=True, alias="useInternet")


class SmartSearchResponse(_ApiModel):
    query: str
    normalized_query: str = ""
    found: bool
    source: Literal["catalog", "ai_catalog", "internet", "not_found"]
    message: str = ""
    did_you_mean: str | None = None
    llm_used: bool = False
    internet_used: bool = False
    identified_titles: list[str] = Field(default_factory=list)
    items: list[SmartSearchItem] = Field(default_factory=list)
    external_items: list[SmartSearchItem] = Field(default_factory=list)
    cache_hit: bool = False


class AssistantMessage(_ApiModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=1200)


class AssistantChatRequest(_ApiModel):
    message: str = Field(..., min_length=1, max_length=500)
    history: list[AssistantMessage] = Field(default_factory=list, max_length=10)
    lang: str | None = Field(default=None, max_length=12, pattern=r"^[a-zA-Z-]{1,12}$")
    platform: str | None = Field(default=None, max_length=60)
    use_llm: bool = Field(default=True, alias="useLlm")
    use_internet: bool = Field(default=True, alias="useInternet")


class AssistantChatResponse(_ApiModel):
    reply: str
    found: bool
    source: Literal["catalog", "ai_catalog", "internet", "not_found"]
    llm_used: bool = False
    internet_used: bool = False
    model_used: str = ""
    suggested_query: str | None = None
    items: list[SmartSearchItem] = Field(default_factory=list)
    external_items: list[SmartSearchItem] = Field(default_factory=list)
