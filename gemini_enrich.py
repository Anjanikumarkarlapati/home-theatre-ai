"""Build-time Gemini enrichment for Home Theatre AI (Telugu Cinema).

One batched JSON call per ~40 movies (gemini-2.0-flash, free tier) that:
  1. Corrects the language label (TMDB mis-tags Telugu films as Tamil & vice versa).
  2. Flags Telugu dubs of Tamil/Hindi originals so cards can say "Telugu (Dub)".
  3. Verifies mood tags against the app's mood keys.
  4. Writes a short "Why this pick" line for every card (anti-black-box trust).

Runs ONLY at build time (GitHub Actions weekly / local). The API key never
reaches index.html, the TV, or the APK. Falls back gracefully: if the key is
missing or any call fails, the catalog passes through unchanged.
"""

from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path
from typing import Any

import requests

GEMINI_MODEL_CHAIN = (
    # gemini-2.5-flash is 404'd for new keys; 3.8-flash intermittently 503s under demand.
    "gemini-3.8-flash",
    "gemini-3.1-flash-lite",
    "gemini-flash-latest",
    "gemini-3-flash-preview",
)
LANGUAGE_LABELS: dict[str, str] = {
    "te": "Telugu",
    "ta": "Tamil",
    "hi": "Hindi",
    "ml": "Malayalam",
    "en": "English",
    "kn": "Kannada",
}
MOOD_KEYS = ("comedy", "thriller", "adventure", "romance", "family", "horror")
BATCH_SIZE = 40
_SLEEP_BETWEEN_BATCHES = 4.0
_WORKING_MODEL = ""
_BUZZWORD_RE = re.compile(
    r"\b(effortless\w*|seamless\w*|stunning|breathtaking|must-watch|masterpiece|mesmeri[sz]ing|unforgettable)\b",
    re.IGNORECASE,
)

_PROMPT_TEMPLATE = """You are a data cleaner for an India OTT movie board featuring Telugu, English, and Hindi originals.
For EACH movie in the JSON array below, return one object with EXACTLY these fields:
- "id": (copy the input id)
- "language": the movie's TRUE original language as a 2-letter code, one of: te, ta, hi, ml, en, kn. Correct TMDB mis-tags using your knowledge of the film's actual original language, dialogue and cast. Example: a Tamil original film wrongly tagged "te" must become "ta"; a Telugu original wrongly tagged "ta" must become "te".
- "is_dub": true ONLY if a Telugu-tagged release is actually a Telugu-dubbed version of another language; set false for genuine original English ("en") and Hindi ("hi") films.
- "moods": 1-3 mood keys from this list: {mood_list}. Choose what fits the film's actual tone.
- "why": one short reason to watch, max 12 words, in English, no spoilers, no title repetition, no marketing buzzwords (never: effortlessly, seamlessly, stunning, must-watch, masterpiece).

Return ONLY a JSON array, one object per input movie, same order.

MOVIES:
{movies_json}"""


def load_gemini_key() -> str:
    key = os.getenv("GEMINI_API_KEY", "").strip()
    if key:
        return key
    sibling_env = Path(__file__).resolve().parent / ".env"
    if sibling_env.exists():
        for line in sibling_env.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith("GEMINI_API_KEY="):
                val = line.split("=", 1)[1].strip().strip('"').strip("'")
                if val:
                    return val
    return ""


def _collect_movies(catalog: dict[str, Any]) -> dict[int, dict[str, Any]]:
    seen: dict[int, dict[str, Any]] = {}

    def visit(m: Any) -> None:
        if isinstance(m, dict) and m.get("id") and int(m["id"]) < 9_000_000:
            seen.setdefault(int(m["id"]), m)

    visit(catalog.get("hero") or {})
    for bucket in (catalog.get("fresh_ott") or [], catalog.get("classics_2000s") or [], catalog.get("social_trending") or [], catalog.get("genre_expansion") or []):
        for m in bucket:
            visit(m)
    for rail in (catalog.get("mood_rails") or {}).values():
        for m in rail:
            visit(m)
    for bucket in (catalog.get("monthly") or {}).values():
        for m in bucket:
            visit(m)
    return seen


def _call_gemini(key: str, batch: list[dict[str, Any]]) -> list[dict[str, Any]] | None:
    slim = [
        {
            "id": m["id"],
            "title": m.get("title") or "",
            "original_title": m.get("original_title") or "",
            "tmdb_language": m.get("original_language") or "",
            "year": str(m.get("release_date") or "")[:4],
            "genres": [str(g) for g in (m.get("genre_ids") or [])],
        }
        for m in batch
    ]
    prompt = _PROMPT_TEMPLATE.format(
        mood_list=", ".join(MOOD_KEYS),
        movies_json=json.dumps(slim, ensure_ascii=False),
    )
    global _WORKING_MODEL
    models = (_WORKING_MODEL,) + tuple(m for m in GEMINI_MODEL_CHAIN if m != _WORKING_MODEL)
    for model in models:
        for attempt in range(2):
            try:
                resp = requests.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                    params={"key": key},
                    json={
                        "contents": [{"parts": [{"text": prompt}]}],
                        "generationConfig": {
                            "responseMimeType": "application/json",
                            "temperature": 0.1,
                            "thinkingConfig": {"thinkingBudget": 0},
                        },
                    },
                    timeout=120,
                )
                resp.raise_for_status()
                text = resp.json()["candidates"][0]["content"]["parts"][0]["text"]
                parsed = json.loads(text)
                if isinstance(parsed, dict):
                    parsed = parsed.get("items") or parsed.get("results") or []
                if not isinstance(parsed, list):
                    return None
                _WORKING_MODEL = model
                return parsed
            except (requests.RequestException, KeyError, IndexError, ValueError, TypeError):
                time.sleep(2 * (attempt + 1))
    return None


def _diversify(movies: list[dict[str, Any]], max_per_franchise: int = 2) -> list[dict[str, Any]]:
    """Stable reorder: demote 3rd+ entries of the same franchise to the end of the rail."""
    franchise_count: dict[str, int] = {}
    head: list[dict[str, Any]] = []
    tail: list[dict[str, Any]] = []
    for m in movies:
        words = re.findall(r"[a-z0-9]+", str(m.get("title") or "").lower())
        # Franchise heuristic: sequels share the lead word ("Pushpa", "KGF").
        fkey = words[0] if words else f"id-{m.get('id')}"
        n = franchise_count.get(fkey, 0)
        franchise_count[fkey] = n + 1
        (head if n < max_per_franchise else tail).append(m)
    return head + tail


def apply_gemini_enrichment(catalog: dict[str, Any]) -> tuple[dict[str, Any], str]:
    """Enrich the whole catalog in place. Returns (catalog, status_string)."""
    key = load_gemini_key()
    movies = _collect_movies(catalog)
    if not key:
        return catalog, "gemini: skipped (no GEMINI_API_KEY)"
    if not movies:
        return catalog, "gemini: skipped (no movies)"

    ids = sorted(movies)
    enriched: dict[int, dict[str, Any]] = {}
    ok_batches = 0
    for i in range(0, len(ids), BATCH_SIZE):
        batch = [movies[j] for j in ids[i : i + BATCH_SIZE]]
        result = _call_gemini(key, batch)
        if result:
            ok_batches += 1
            for entry in result:
                try:
                    mid = int(entry.get("id"))
                except (TypeError, ValueError):
                    continue
                if mid in movies:
                    enriched[mid] = entry
        if i + BATCH_SIZE < len(ids):
            time.sleep(_SLEEP_BETWEEN_BATCHES)

    if not enriched:
        return catalog, "gemini: FAILED (all batches) — catalog unchanged"

    orig_langs = {mid: str(movies[mid].get("original_language") or "") for mid in enriched}
    for mid, entry in enriched.items():
        item = movies[mid]
        lang = str(entry.get("language") or "").lower()
        if lang in LANGUAGE_LABELS:
            item["original_language"] = lang
        item["is_dub"] = bool(entry.get("is_dub")) and str(item.get("original_language") or "").lower() not in ("en", "hi")
        gemini_moods = [str(mo).lower() for mo in (entry.get("moods") or []) if str(mo).lower() in MOOD_KEYS]
        if gemini_moods:
            merged = list(dict.fromkeys(gemini_moods + list(item.get("moods") or [])))
            item["moods"] = merged[:3]
        why = str(entry.get("why") or "").strip()
        why = re.sub(r"\s+", " ", why)
        # Reject marketing buzzword why-lines rather than shipping slop.
        if why and not _BUZZWORD_RE.search(why):
            item["why"] = why

    # Diversity pass per section (max 2 per franchise per rail)
    for rail_key in (catalog.get("mood_rails") or {}):
        catalog["mood_rails"][rail_key] = _diversify(catalog["mood_rails"][rail_key])
    catalog["fresh_ott"] = _diversify(catalog.get("fresh_ott") or [])
    catalog["classics_2000s"] = _diversify(catalog.get("classics_2000s") or [])

    corrected = sum(
        1 for mid, e in enriched.items() if str(e.get("language") or "") != orig_langs[mid] and str(e.get("language") or "") in LANGUAGE_LABELS
    )
    return catalog, f"gemini: enriched {len(enriched)}/{len(movies)} movies ({corrected} language corrections, {ok_batches} batches)"
