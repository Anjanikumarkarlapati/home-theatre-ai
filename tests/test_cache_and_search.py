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
        scopes=("profile:read", "recs:read", "concierge:llm"),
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


def test_cache_and_search_security_hardening(monkeypatch: pytest.MonkeyPatch) -> None:
    # 1. HybridCache rejects bad Redis URL schemes, non-finite JSON, and oversized values; escapes glob chars
    bad_scheme_cache = HybridCache(redis_url="http://evil.example:6379")
    assert bad_scheme_cache.backend_name == "memory"

    mem = HybridCache(redis_url="")
    assert mem.set_json("bad_nan", {"x": float("nan")}) is False
    assert mem.set_json("huge", {"blob": "x" * (600 * 1024)}) is False

    seen_patterns: list[str] = []

    class _GlobRedis(_FakeRedis):
        def scan_iter(self, match: str = "*", count: int = 200):
            seen_patterns.append(match)
            return []

    g_cache = HybridCache(redis_client=_GlobRedis())
    g_cache.delete_prefix("precomp:a*b?[c]:")
    assert seen_patterns == [r"ht:v1:precomp:a\*b\?\[c\]:*"]

    # 2. Gemini model validation blocks traversal / query injection
    assert movie_search.validate_gemini_model("../../evil?x=1") == movie_search.DEFAULT_GEMINI_MODEL
    assert movie_search.validate_gemini_model("gemini-2.5-flash") == "gemini-2.5-flash"

    # 3. TMDB v4 JWT uses Authorization Bearer header (no ?api_key=) and rejects unsafe poster_path
    captured: list[dict[str, Any]] = []

    class _Resp:
        def __init__(self, status_code: int, payload: dict[str, Any]) -> None:
            self.status_code = status_code
            self._payload = payload
            self.content = b"{}"

        def json(self) -> dict[str, Any]:
            return self._payload

    class _FakeClient:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        def __enter__(self) -> "_FakeClient":
            return self

        def __exit__(self, *_args: Any) -> None:
            return None

        def get(self, url: str, headers: dict[str, str] | None = None, params: dict[str, Any] | None = None):
            captured.append({"url": url, "headers": headers or {}, "params": params or {}})
            if "watch/providers" in url:
                return _Resp(200, {"results": {"IN": {"flatrate": []}}})
            return _Resp(
                200,
                {
                    "results": [
                        {
                            "id": 999,
                            "title": "Test Movie",
                            "release_date": "2024-01-01",
                            "poster_path": "//evil.example/xss.jpg",
                            "popularity": 10.0,
                            "vote_count": 20,
                        }
                    ]
                },
            )

    monkeypatch.setenv("TMDB_API_KEY", "eyJhbGciOiJIUzI1NiJ9.fake.token")
    monkeypatch.setattr(movie_search.httpx, "Client", _FakeClient)
    items, used = movie_search.search_tmdb_internet(["Test Movie"])
    assert used is True
    assert items[0]["poster_path"] == ""
    assert captured[0]["headers"]["Authorization"] == "Bearer eyJhbGciOiJIUzI1NiJ9.fake.token"
    assert "api_key" not in captured[0]["params"]

    # 4. Unpassworded open session cannot trigger Gemini LLM spend on /assistant/chat or /catalog/smart-search
    app_cache.clear_memory()
    smart_search_rate_limiter.clear_all()
    assistant_rate_limiter.clear_all()
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-search-secret-key-at-least-32-bytes!!")
    llm_called = {"count": 0}

    def _spy_gemini(**_kw: Any):
        llm_called["count"] += 1
        return ("should not run", True, "gemini-3.8-flash")

    class _DummyConn:
        def cursor(self):
            class _Ctx:
                def __enter__(self): return self
                def __exit__(self, *a): return None
            return _Ctx()

    monkeypatch.setattr(catalog_router, "_load_full_catalog", lambda _conn: _sample_catalog())
    monkeypatch.setattr(
        assistant_router,
        "catalog_cache",
        type("C", (), {"get_or_load": lambda *_a, **_k: (_sample_catalog(), None, True)})(),
    )
    monkeypatch.setattr(assistant_router, "_gemini_chat_reply", _spy_gemini)
    monkeypatch.setattr(movie_search, "gemini_locate_movie", lambda *_a, **_kw: (llm_called.__setitem__("count", 99) or [], True))

    app = create_app()
    app.dependency_overrides[get_conn] = lambda: _DummyConn()
    app.dependency_overrides[require_any_principal] = lambda: Principal(
        profile_id="guest",
        token_version=1,
        scopes=("profile:read", "recs:read"),
        token_type="at+jwt",
        jti="open-jti",
        auth_level="open",
    )
    client = TestClient(app)
    resp = client.post(
        "/api/v1/assistant/chat",
        json={"message": "find nonexistent", "useLlm": True, "useInternet": False},
    )
    assert resp.status_code == 200
    assert resp.json()["llm_used"] is False
    assert llm_called["count"] == 0
    assert resp.headers.get("cache-control") == "no-store"
    smart_search_rate_limiter.clear_all()
    assistant_rate_limiter.clear_all()
