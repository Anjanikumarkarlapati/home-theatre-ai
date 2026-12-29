"""Environment-driven settings for the Home Theatre AI FastAPI backend."""

from __future__ import annotations

import os
import re
import secrets
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse

from psycopg.conninfo import conninfo_to_dict

try:
    from dotenv import load_dotenv
except ImportError:
    def load_dotenv(*_args: object, **_kwargs: object) -> bool:
        return False

ROOT_DIR = Path(__file__).resolve().parents[1]


def load_runtime_dotenv() -> bool:
    """Load root .env only during runtime execution (never during pytest or HT_DISABLE_DOTENV=1)."""
    if os.getenv("HT_DISABLE_DOTENV", "").strip() == "1" or os.getenv("PYTEST_CURRENT_TEST"):
        return False
    if os.getenv("HT_ENV", "").strip().lower() == "test":
        return False
    return bool(load_dotenv(ROOT_DIR / ".env", override=False))


load_runtime_dotenv()

_MIN_JWT_SECRET_BYTES = 32
_BANNED_PROD_JWT_SECRETS = frozenset({"local-dev-only-insecure-ephemeral-secret-32b!"})
_GEMINI_MODEL_RE = re.compile(r"^[A-Za-z0-9._-]{1,80}$")
_TLS_DATABASE_MODES = frozenset({"require", "verify-ca", "verify-full"})


def _parse_csv(raw: str) -> list[str]:
    return [item.strip() for item in raw.split(",") if item.strip()]


def _parse_bool(raw: str | None, default: bool) -> bool:
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _validate_database_tls(database_url: str, env: str) -> None:
    if not database_url or env == "local":
        return
    try:
        parameters = conninfo_to_dict(database_url)
    except Exception as exc:
        raise RuntimeError("DATABASE_URL is invalid; refusing to start outside local development.") from exc
    sslmode = str(parameters.get("sslmode") or "prefer").strip().lower()
    if sslmode not in _TLS_DATABASE_MODES:
        raise RuntimeError(
            "DATABASE_URL must require TLS with sslmode=require, verify-ca, or verify-full outside local development."
        )


def _canonicalize_cors_origin(raw_origin: str) -> str | None:
    cleaned = raw_origin.strip()
    if not cleaned or cleaned == "*" or cleaned.lower() == "null":
        return None
    parsed = urlparse(cleaned)
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        return None
    if parsed.username or parsed.password or not parsed.netloc:
        return None
    if parsed.path not in ("", "/") or parsed.query or parsed.fragment:
        return None
    return f"{scheme}://{parsed.netloc.lower()}"


def _normalize_auth_service_url(raw: str, env: str) -> str:
    cleaned = raw.strip().rstrip("/")
    if not cleaned:
        return ""
    parsed = urlparse(cleaned)
    if parsed.username or parsed.password or not parsed.netloc:
        return ""
    scheme = parsed.scheme.lower()
    if scheme == "https":
        return cleaned
    if scheme == "http" and env in ("local", "test") and parsed.hostname in ("127.0.0.1", "localhost", "::1"):
        return cleaned
    return ""


DEFAULT_CORS_ORIGINS: tuple[str, ...] = (
    "http://localhost:8000",
    "http://127.0.0.1:8000",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
    "https://anjanikumarkarlapati.github.io",
    "https://home-theatre-ai.vercel.app",
)


@dataclass(frozen=True)
class Settings:
    database_url: str
    cors_origins: list[str]
    env: str = "production"
    jwt_secret: str = ""
    cookie_secure: bool = False
    jwt_issuer: str = "home-theatre-ai"
    jwt_audience: str = "home-theatre-ai-clients"
    access_token_ttl_seconds: int = 900
    remote_token_ttl_seconds: int = 7200
    refresh_token_ttl_days: int = 30
    refresh_grace_seconds: int = 5
    pairing_code_ttl_seconds: int = 300
    neon_auth_url: str = ""
    neon_auth_jwks_url: str = ""
    neon_auth_audience: str = ""
    redis_url: str = ""
    gemini_model: str = "gemini-3.8-flash"
    tmdb_api_key: str = ""
    app_title: str = "Home Theatre AI API"
    app_version: str = "2.0.0"

    @classmethod
    def from_env(cls) -> "Settings":
        default_origins = ",".join(DEFAULT_CORS_ORIGINS)
        env = os.getenv("HT_ENV", "production").strip().lower() or "production"
        is_dev = env in ("local", "test")
        raw_secret = os.getenv("HT_JWT_SECRET", "").strip()

        if not is_dev:
            if (
                len(raw_secret.encode("utf-8")) < _MIN_JWT_SECRET_BYTES
                or raw_secret in _BANNED_PROD_JWT_SECRETS
            ):
                raise RuntimeError(
                    "HT_JWT_SECRET must be a unique secret of at least 32 bytes when HT_ENV != 'local'/'test'."
                )
            jwt_secret = raw_secret
        else:
            if raw_secret and len(raw_secret.encode("utf-8")) < _MIN_JWT_SECRET_BYTES:
                raise RuntimeError("HT_JWT_SECRET must be at least 32 bytes when set.")
            jwt_secret = raw_secret or secrets.token_urlsafe(48)

        cookie_secure = _parse_bool(os.getenv("HT_COOKIE_SECURE"), default=(not is_dev))
        if not is_dev and not cookie_secure:
            raise RuntimeError("HT_COOKIE_SECURE cannot be false outside local/test environments.")
        database_url = os.getenv("DATABASE_URL", "").strip()
        _validate_database_tls(database_url, env)
        origins: list[str] = []
        for raw_origin in _parse_csv(os.getenv("HT_CORS_ORIGINS", default_origins)):
            canonical = _canonicalize_cors_origin(raw_origin)
            if canonical and canonical not in origins:
                origins.append(canonical)
        raw_gemini_model = os.getenv("GEMINI_MODEL", "gemini-3.8-flash").strip() or "gemini-3.8-flash"
        gemini_model = raw_gemini_model if _GEMINI_MODEL_RE.fullmatch(raw_gemini_model) else "gemini-3.8-flash"

        neon_auth_url = _normalize_auth_service_url(
            os.getenv("NEON_AUTH_URL", "") or os.getenv("NEXT_PUBLIC_NEON_AUTH_URL", ""),
            env,
        )
        explicit_jwks = _normalize_auth_service_url(os.getenv("NEON_AUTH_JWKS_URL", ""), env)
        neon_auth_jwks_url = explicit_jwks or (
            f"{neon_auth_url}/.well-known/jwks.json" if neon_auth_url else ""
        )

        return cls(
            database_url=database_url,
            cors_origins=origins,
            env=env,
            jwt_secret=jwt_secret,
            cookie_secure=cookie_secure,
            jwt_issuer=os.getenv("HT_JWT_ISSUER", "home-theatre-ai").strip() or "home-theatre-ai",
            jwt_audience=os.getenv("HT_JWT_AUDIENCE", "home-theatre-ai-clients").strip() or "home-theatre-ai-clients",
            neon_auth_url=neon_auth_url,
            neon_auth_jwks_url=neon_auth_jwks_url,
            neon_auth_audience=os.getenv("NEON_AUTH_AUDIENCE", "").strip(),
            redis_url=os.getenv("REDIS_URL", "").strip(),
            gemini_model=gemini_model,
            tmdb_api_key=os.getenv("TMDB_API_KEY", "").strip(),
        )


def get_settings() -> Settings:
    return Settings.from_env()
