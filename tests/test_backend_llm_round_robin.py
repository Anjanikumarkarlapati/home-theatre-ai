from __future__ import annotations

from unittest.mock import MagicMock

from backend.cache import HybridCache
from backend.services.llm_router import (
    LlmRouter,
    fingerprint_key,
    resolve_gemini_keys,
    resolve_nim_keys,
)


def test_key_pools_deduplicate_and_preserve_priority(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY_1", "g1")
    monkeypatch.setenv("GEMINI_API_KEY_2", "g2")
    monkeypatch.setenv("GEMINI_API_KEYS", "g2,g3")
    monkeypatch.setenv("GEMINI_API_KEY", "g1")
    monkeypatch.setenv("NVIDIA_NIM_API_KEYS", "n1,n2")
    monkeypatch.setenv("NVIDIA_NIM_API_KEY", "n1")

    assert resolve_gemini_keys("interactive") == ["g1", "g2", "g3"]
    assert resolve_gemini_keys("ranking") == ["g2", "g1", "g3"]
    assert resolve_nim_keys() == ["n1", "n2"]
    assert len(fingerprint_key("g1")) == 16
    assert "g1" not in fingerprint_key("g1")


def test_router_fails_over_from_429_gemini_to_nim_round_robin(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY_1", "g1")
    monkeypatch.setenv("GEMINI_API_KEY_2", "g2")
    monkeypatch.setenv("NVIDIA_NIM_API_KEYS", "n1,n2")

    calls: list[tuple[str, str]] = []

    def fake_post(url: str, *, headers=None, json=None, timeout=None):
        resp = MagicMock()
        if "generativelanguage.googleapis.com" in url:
            key = (headers or {}).get("x-goog-api-key", "")
            calls.append(("gemini", key))
            resp.status_code = 429
            resp.json.return_value = {"error": {"message": "quota exceeded"}}
            resp.text = "quota exceeded"
            return resp
        if "integrate.api.nvidia.com" in url:
            auth = (headers or {}).get("Authorization", "")
            calls.append(("nim", auth))
            resp.status_code = 200
            resp.json.return_value = {
                "choices": [{"message": {"content": "Grounded CineQ explanation."}}]
            }
            resp.text = ""
            return resp
        raise AssertionError(f"Unexpected URL: {url}")

    cache = HybridCache(redis_url="")
    router = LlmRouter(cache=cache, http_post=fake_post)
    out = router.generate_text(system="sys", prompt="pick a movie", role="interactive")

    assert out["ok"] is True
    assert out["provider"] == "nim"
    assert "Grounded CineQ explanation." in out["text"]
    assert sum(1 for p, _ in calls if p == "gemini") == 2
    assert sum(1 for p, _ in calls if p == "nim") == 1
    assert cache.get_json(f"cd:gem:{fingerprint_key('g1')}") is not None
