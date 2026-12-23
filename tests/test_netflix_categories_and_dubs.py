"""CI validation for Netflix-style OTT categories, seasonal/holiday coverage, and dubbed Telugu taxonomy."""

from __future__ import annotations

import json
import re
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parent.parent / "web" / "public" / "data"

HOLIDAY_RE = re.compile(
    r"\b(christmas|holiday|santa|winter|snow|festive|diwali|sankranthi|pongal|family|celebrat)\b",
    re.IGNORECASE,
)


def _load(name: str) -> list[dict]:
    return json.loads((DATA_DIR / name).read_text(encoding="utf-8"))


def _genres(m: dict) -> set[str]:
    return {str(g).strip().lower() for g in (m.get("genres") or [])}


def test_canonical_dubbed_taxonomy_and_strict_malayalam_isolation():
    catalog = _load("catalog.json")
    te = _load("catalog-te.json")
    hi = _load("catalog-hi.json")
    en = _load("catalog-en.json")

    assert len(catalog) >= 1000
    for mv in catalog:
        assert int(mv["year"]) >= 2000, f"Pre-2000 title leaked: {mv.get('title')}"
        assert mv.get("is_released") is True, f"Unreleased title leaked: {mv.get('title')}"
        assert isinstance(mv.get("original_language"), str) and mv["original_language"]
        assert isinstance(mv.get("audio_languages"), list) and len(mv["audio_languages"]) >= 1
        assert isinstance(mv.get("is_dubbed"), bool)

    # Malayalam- and Tamil-dubbed-into-Telugu titles live inside Telugu catalog
    ml_in_te = [m for m in te if m["original_language"] == "ml" and "te" in m["audio_languages"]]
    ta_in_te = [m for m in te if m["original_language"] == "ta" and "te" in m["audio_languages"]]
    assert len(ml_in_te) >= 15, f"Expected >=15 Malayalam-dubbed Telugu films, got {len(ml_in_te)}"
    assert len(ta_in_te) >= 15, f"Expected >=15 Tamil-dubbed Telugu films, got {len(ta_in_te)}"

    # Zero Malayalam-original titles in Hindi or English catalogs
    assert not [m for m in hi if m["original_language"] == "ml"]
    assert not [m for m in en if m["original_language"] == "ml"]


def test_netflix_and_seasonal_category_coverage():
    for lang_file, lang_label in [
        ("catalog-te.json", "Telugu"),
        ("catalog-hi.json", "Hindi"),
        ("catalog-en.json", "English"),
    ]:
        rows = _load(lang_file)
        thrillers = [m for m in rows if _genres(m) & {"thriller", "mystery", "crime"}]
        romance = [m for m in rows if "romance" in _genres(m) and "horror" not in _genres(m)]
        girls_night = [
            m
            for m in rows
            if (_genres(m) & {"romance", "comedy"})
            and not (_genres(m) & {"horror", "crime", "war"})
        ]
        classics_2000s = [m for m in rows if 2000 <= int(m["year"]) <= 2012]
        holiday_family = [
            m
            for m in rows
            if "horror" not in _genres(m)
            and (
                bool(_genres(m) & {"family", "comedy", "romance"})
                or bool(HOLIDAY_RE.search(f"{m.get('title', '')} {m.get('overview', '')}"))
            )
        ]

        assert len(thrillers) >= 10, f"{lang_label} missing Thrillers coverage"
        assert len(romance) >= 10, f"{lang_label} missing Romance coverage"
        assert len(girls_night) >= 10, f"{lang_label} missing Girls' Night Out / Comedy coverage"
        assert len(classics_2000s) >= 5, f"{lang_label} missing 2000s Classics coverage"
        assert len(holiday_family) >= 10, f"{lang_label} missing Seasonal/Holiday coverage"
