"""Environment-driven settings for the Home Theatre AI FastAPI backend."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

ROOT_DIR = Path(__file__).resolve().parents[1]
load_dotenv(ROOT_DIR / ".env", override=False)


def _parse_csv(raw: str) -> list[str]:
    return [item.strip() for item in raw.split(",") if item.strip()]


@dataclass(frozen=True)
class Settings:
    database_url: str
    api_token: str
    cors_origins: list[str]
    app_title: str = "Home Theatre AI API"
    app_version: str = "1.0.0"

    @classmethod
    def from_env(cls) -> "Settings":
        default_origins = (
            "http://localhost:8000,http://127.0.0.1:8000,"
            "http://localhost:3000,http://127.0.0.1:3000,"
            "http://localhost:5173,http://127.0.0.1:5173,"
            "http://localhost:4173,http://127.0.0.1:4173,"
            "https://anjanikumarkarlapati.github.io"
        )
        return cls(
            database_url=os.getenv("DATABASE_URL", "").strip(),
            api_token=os.getenv("HT_API_TOKEN", "").strip(),
            cors_origins=_parse_csv(os.getenv("HT_CORS_ORIGINS", default_origins)),
        )


def get_settings() -> Settings:
    return Settings.from_env()
