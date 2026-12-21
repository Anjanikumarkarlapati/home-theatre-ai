"""Tests for HybridCache (Redis + memory fallback), full-DB smart search, Gemini/TMDB fallback, and assistant API."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.auth_deps import (
    Principal,
    assistant_rate_limiter,
    require_any_principal,
    smart_search_rate_limiter,
)
from backend.cache import HybridCache, app_cache
from backend.db import get_conn
from backend.main import create_app
from backend.routers import assistant as assistant_router
from backend.routers import catalog as catalog_router
from backend.services import movie_search


def _sample_catalog() -> list[dict[str, Any]]:
    return [
        {
            "tmdb_id": 101,
            "title": "Spider-Man: Across the Spider-Verse",
            "year": 2023,
            "original_language": "en",
            "lang_code": "en",
            "genres": ["Animation", "Action"],
            "moods": ["epic", "intense"],
            "platforms": ["Netflix"],
            "director": "Joaquim Dos Santos",
            "cast": ["Shameik Moore", "Hailee Steinfeld"],
            "overview": "Miles Morales catapults across the Multiverse.",
            "vote_average": 8.6,
            "vote_count": 6500,
            "poster_path": "/spider.jpg",
        },
        {
            "tmdb_id": 102,
            "title": "The Dark Knight Rises",
            "year": 2012,
            "original_language": "en",
            "lang_code": "en",
            "genres": ["Action", "Crime"],
            "moods": ["dark", "intense"],
            "platforms": ["Prime Video"],
            "director": "Christopher Nolan",
            "cast": ["Christian Bale", "Tom Hardy"],
            "overview": "Batman returns to defend Gotham from Bane.",
            "vote_average": 8.4,
            "vote_count": 19000,
            "poster_path": "/dkr.jpg",
        },
        {
            "tmdb_id": 103,
            "title": "Baahubali: The Beginning",
            "year": 2015,
            "original_language": "te",
            "lang_code": "te",
            "genres": ["Action", "Drama"],
            "moods": ["epic"],
            "platforms": ["Netflix"],
            "director": "S. S. Rajamouli",
            "cast": ["Prabhas", "Rana Daggubati"],
            "overview": "A young man discovers his royal heritage in Mahishmati.",
            "vote_average": 8.0,
            "vote_count": 3200,
            "poster_path": "/baahu.jpg",
        },
        {
            "tmdb_id": 104,
            "title": "K.G.F: Chapter 2",
            "year": 2022,
            "original_language": "kn",
            "lang_code": "te",
            "genres": ["Action", "Crime"],
            "moods": ["mass"],
            "platforms": ["Prime Video"],
            "director": "Prashanth Neel",
            "cast": ["Yash", "Sanjay Dutt"],
            "overview": "Rocky rules the Kolar Gold Fields.",
            "vote_average": 8.1,
            "vote_count": 1800,
            "poster_path": "/kgf2.jpg",
        },
        {
            "tmdb_id": 105,
            "title": "Interstellar",
            "year": 2014,
            "original_language": "en",
            "lang_code": "en",
            "genres": ["Science Fiction", "Drama"],
            "moods": ["thoughtful", "emotional"],
            "platforms": ["JioHotstar"],
            "director": "Christopher Nolan",
            "cast": ["Matthew McConaughey", "Anne Hathaway"],
            "overview": "Explorers travel through a wormhole in space.",
            "vote_average": 8.7,
            "vote_count": 34000,
            "poster_path": "/interstellar.jpg",
        },
    ]


class _FakeRedisPipe:
    def __init__(self, store: dict[str, str]) -> None:
        self.store = store
        self.ops: list[tuple[str, str]] = []

    def incr(self, key: str) -> "_FakeRedisPipe":
        self.ops.append(("incr", key))
        return self

    def ttl(self, key: str) -> "_FakeRedisPipe":
        self.ops.append(("ttl", key))
        return self

    def execute(self) -> list[Any]:
        out: list[Any] = []
        for op, key in self.ops:
            if op == "incr":
                val = int(self.store.get(key, "0")) + 1
                self.store[key] = str(val)
                out.append(val)
            elif op == "ttl":
                out.append(-1)
        return out


class _FakeRedis:
    def __init__(self) -> None:
        self.store: dict[str, str] = {}

    def get(self, key: str) -> str | None:
        return self.store.get(key)

    def setex(self, key: str, _ttl: int, val: str) -> bool:
        self.store[key] = val
        return True

    def delete(self, *keys: str) -> int:
        count = 0
        for k in keys:
            if k in self.store:
                self.store.pop(k)
                count += 1
        return count

    def expire(self, _key: str, _ttl: int) -> bool:
        return True

    def scan_iter(self, match: str = "*", count: int = 200):
        prefix = match.rstrip("*")
        return [k for k in list(self.store.keys()) if k.startswith(prefix)]

    def pipeline(self) -> _FakeRedisPipe:
        return _FakeRedisPipe(self.store)


def test_hybrid_cache_memory_and_redis_json_only() -> None:
    mem_cache = HybridCache(redis_url="")
    assert mem_cache.backend_name == "memory"
    assert mem_cache.set_json("k1", {"title": "RRR", "n": 2}, ttl_seconds=60) is True
    assert mem_cache.get_json("k1") == {"title": "RRR", "n": 2}
    mem_cache.delete("k1")
    assert mem_cache.get_json("k1") is None

    fake_redis = _FakeRedis()
    r_cache = HybridCache(redis_client=fake_redis)
    assert r_cache.backend_name == "redis"
    assert r_cache.set_json("precomp:p1:home", {"items": [1, 2]}, ttl_seconds=60) is True
    assert r_cache.get_json("precomp:p1:home") == {"items": [1, 2]}
    assert r_cache.delete_prefix("precomp:p1:") == 1
    assert r_cache.get_json("precomp:p1:home") is None
    assert r_cache.incr_window("assistant:ip:p1", 60) == 1
    assert r_cache.incr_window("assistant:ip:p1", 60) == 2


def test_full_catalog_search_case_insensitive_partial_and_typos() -> None:
    catalog = _sample_catalog()

    # Case-insensitive & hyphenless compact match
    items, _, _ = movie_search.search_full_catalog("SPIDERMAN", catalog)
    assert items and items[0]["tmdb_id"] == 101

    # Partial title in the middle
    items, _, _ = movie_search.search_full_catalog("knight rises", catalog)
    assert items and items[0]["tmdb_id"] == 102

    # Misspelling / phonetic collapse
    items, _, _ = movie_search.search_full_catalog("bahuabli", catalog)
    assert items and items[0]["tmdb_id"] == 103

    items, _, _ = movie_search.search_full_catalog("interstelar", catalog)
    assert items and items[0]["tmdb_id"] == 105

    # Compact dotted acronym
    items, _, _ = movie_search.search_full_catalog("kgf", catalog)
    assert items and items[0]["tmdb_id"] == 104


def test_smart_search_honest_not_found_and_gemini_tmdb_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    app_cache.clear_memory()
    catalog = _sample_catalog()

    # 1. Completely nonexistent movie -> honest not_found
    monkeypatch.setattr(movie_search, "gemini_locate_movie", lambda q, **kw: ([], True))
    monkeypatch.setattr(movie_search, "search_tmdb_internet", lambda qs, **kw: ([], True))
    res = movie_search.run_smart_movie_search(
        "zzqqxxnonexistentfilm999",
        catalog,
        use_llm=True,
        use_internet=True,
        bypass_cache=True,
    )
    assert res["found"] is False
    assert res["source"] == "not_found"
    assert "no movie" in res["message"].lower()

    # 2. External movie found via Gemini + TMDB internet fallback
    monkeypatch.setattr(
        movie_search,
        "gemini_locate_movie",
        lambda q, **kw: ([{"title": "Oppenheimer", "year": 2023}], True),
    )
    monkeypatch.setattr(
        movie_search,
        "search_tmdb_internet",
        lambda qs, **kw: (
            [
                {
                    "tmdb_id": 872585,
                    "title": "Oppenheimer",
                    "year": 2023,
                    "original_language": "en",
                    "lang_code": "en",
                    "genres": [],
                    "moods": [],
                    "platforms": ["JioHotstar"],
                    "director": "",
                    "cast": [],
                    "overview": "Biopic of J. Robert Oppenheimer.",
                    "vote_average": 8.1,
                    "vote_count": 9000,
                    "poster_path": "",
                    "source": "internet",
                    "match_score": 100.0,
                    "match_reason": "Found online via TMDB",
                }
            ],
            True,
        ),
    )
    ext_res = movie_search.run_smart_movie_search(
        "openheimer",
        catalog,
        use_llm=True,
        use_internet=True,
        bypass_cache=True,
    )
    assert ext_res["found"] is True
    assert ext_res["source"] == "internet"
    assert ext_res["external_items"][0]["title"] == "Oppenheimer"
    assert ext_res["external_items"][0]["platforms"] == ["JioHotstar"]


def test_smart_search_and_assistant_api_routes(monkeypatch: pytest.MonkeyPatch) -> None:
    app_cache.clear_memory()
    smart_search_rate_limiter.clear_all()
    assistant_rate_limiter.clear_all()
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-search-secret-key-at-least-32-bytes!!")

    class _DummyConn:
        def cursor(self):
            class _Ctx:
                def __enter__(self): return self
                def __exit__(self, *a): return None
            return _Ctx()

    monkeypatch.setattr(catalog_router, "_load_full_catalog", lambda _conn: _sample_catalog())
    monkeypatch.setattr(assistant_router, "catalog_cache", type("C", (), {"get_or_load": lambda *_a, **_k: (_sample_catalog(), None, True)})())
    monkeypatch.setattr(
        assistant_router,
        "_gemini_chat_reply",
        lambda **_kw: ("I found Interstellar (2014) on JioHotstar.", True, "gemini-3.8-flash"),
    )

    app = create_app()
    app.dependency_overrides[get_conn] = lambda: _DummyConn()
    app.dependency_overrides[require_any_principal] = lambda: Principal(
        profile_id="primary",
        token_version=1,
        scopes=("profile:read", "recs:read"),
        token_type="at+jwt",
        jti="test-jti",
        auth_level="password",
    )
    client = TestClient(app)

    s_resp = client.post(
        "/api/v1/catalog/smart-search",
        json={"query": "interstelar", "useLlm": False, "useInternet": False},
    )
    assert s_resp.status_code == 200, s_resp.text
    s_body = s_resp.json()
    assert s_body["found"] is True
    assert s_body["items"][0]["title"] == "Interstellar"

    a_resp = client.post(
        "/api/v1/assistant/chat",
        json={"message": "find interstelar", "useLlm": True, "useInternet": False},
    )
    assert a_resp.status_code == 200, a_resp.text
    a_body = a_resp.json()
    assert a_body["found"] is True
    assert a_body["llm_used"] is True
    assert "Interstellar" in a_body["reply"]
