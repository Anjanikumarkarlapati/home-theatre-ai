"""Distributed round-robin LLM router for FastAPI & Agentic RAG.

Tier 1: Google Gemini pool (`GEMINI_API_KEY_1`, `GEMINI_API_KEY_2`, `GEMINI_API_KEYS`, `GEMINI_API_KEY`)
        using `x-goog-api-key` HTTP header (never query string).
Tier 2: NVIDIA NIM pool (`NVIDIA_NIM_API_KEYS`, `NVIDIA_NIM_API_KEY`) using `Authorization: Bearer`.
Tier 3: Safe deterministic fallback signal (`{"ok": False, "provider": "deterministic"}`).
"""

from __future__ import annotations

import hashlib
import ipaddress
import os
import re
import threading
import time
from typing import Any, Callable
from urllib.parse import urlparse

import requests

from backend.cache import HybridCache

GEMINI_TEXT_MODEL = "gemini-3.8-flash"
NIM_DEFAULT_BASE_URL = "https://integrate.api.nvidia.com/v1"
NIM_DEFAULT_TEXT_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b"
_MODEL_NAME_RE = re.compile(r"^[A-Za-z0-9._/-]{1,80}$")
_cursor_lock = threading.Lock()
_cursors: dict[str, int] = {}


def fingerprint_key(api_key: str) -> str:
    return hashlib.sha256(api_key.encode("utf-8")).hexdigest()[:16]


def _dedupe(keys: list[str]) -> list[str]:
    out: list[str] = []
    for raw in keys:
        k = raw.strip()
        if k and k not in out:
            out.append(k)
    return out


def resolve_gemini_keys(role: str = "interactive") -> list[str]:
    k1 = os.getenv("GEMINI_API_KEY_1", "")
    k2 = os.getenv("GEMINI_API_KEY_2", "")
    multi = os.getenv("GEMINI_API_KEYS", "").split(",")
    legacy = os.getenv("GEMINI_API_KEY", "")
    ordered = [k1, k2, *multi, legacy] if role == "interactive" else [k2, k1, *multi, legacy]
    return _dedupe(ordered)


def resolve_nim_keys() -> list[str]:
    multi = os.getenv("NVIDIA_NIM_API_KEYS", "").split(",")
    single = os.getenv("NVIDIA_NIM_API_KEY", "") or os.getenv("NVIDIA_API_KEY", "")
    return _dedupe([*multi, single])


def _safe_nim_base_url(raw: str) -> str:
    candidate = raw.strip().rstrip("/")
    if not candidate:
        return NIM_DEFAULT_BASE_URL
    parsed = urlparse(candidate)
    if (
        parsed.scheme.lower() != "https"
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        return NIM_DEFAULT_BASE_URL
    host = parsed.hostname.lower()
    if host in ("localhost", "127.0.0.1", "::1") or host.endswith((".local", ".internal")):
        return NIM_DEFAULT_BASE_URL
    try:
        ip = ipaddress.ip_address(host)
        if not ip.is_global:
            return NIM_DEFAULT_BASE_URL
    except ValueError:
        pass
    return candidate


def _next_offset(pool_name: str, pool_size: int, cache: HybridCache | None = None) -> int:
    if pool_size <= 1:
        return 0
    if cache is not None:
        try:
            count = cache.incr_window(f"rr:{pool_name}", 86_400)
            if count is not None and count >= 1:
                return (count - 1) % pool_size
        except Exception:
            pass
    with _cursor_lock:
        val = _cursors.get(pool_name, 0)
        _cursors[pool_name] = (val + 1) % pool_size
        return val


class LlmRouter:
    def __init__(
        self,
        cache: HybridCache | None = None,
        http_post: Callable[..., Any] | None = None,
    ) -> None:
        self._cache = cache
        self._post = http_post or requests.post

    def _is_cooling(self, provider_prefix: str, key: str) -> bool:
        if self._cache is None:
            return False
        entry = self._cache.get_json(f"cd:{provider_prefix}:{fingerprint_key(key)}")
        if not isinstance(entry, dict):
            return False
        return float(entry.get("until", 0)) > time.time()

    def _mark_cooling(self, provider_prefix: str, key: str, ttl_seconds: int) -> None:
        if self._cache is None:
            return
        self._cache.set_json(
            f"cd:{provider_prefix}:{fingerprint_key(key)}",
            {"until": time.time() + max(1, ttl_seconds), "reason": "429"},
            ttl_seconds=max(1, ttl_seconds),
        )

    def generate_text(
        self,
        *,
        system: str,
        prompt: str,
        role: str = "interactive",
        gemini_model: str = GEMINI_TEXT_MODEL,
        max_tokens: int = 512,
        timeout: float = 12.0,
    ) -> dict[str, Any]:
        safe_gem_model = gemini_model if _MODEL_NAME_RE.match(gemini_model) else GEMINI_TEXT_MODEL
        gem_keys = resolve_gemini_keys(role)
        if gem_keys:
            start = _next_offset(f"gemini:{role}", len(gem_keys), self._cache)
            gem_url = f"https://generativelanguage.googleapis.com/v1beta/models/{safe_gem_model}:generateContent"
            for i in range(len(gem_keys)):
                key = gem_keys[(start + i) % len(gem_keys)]
                if self._is_cooling("gem", key):
                    continue
                try:
                    post_kwargs: dict[str, Any] = {
                        "headers": {"x-goog-api-key": key, "Content-Type": "application/json"},
                        "json": {
                            "system_instruction": {"parts": [{"text": system}]},
                            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                            "generationConfig": {"temperature": 0.2, "maxOutputTokens": max_tokens},
                        },
                        "timeout": timeout,
                    }
                    if self._post is requests.post:
                        post_kwargs["allow_redirects"] = False
                    resp = self._post(gem_url, **post_kwargs)
                    if resp.status_code == 200:
                        data = resp.json()
                        text = (
                            data.get("candidates", [{}])[0]
                            .get("content", {})
                            .get("parts", [{}])[0]
                            .get("text", "")
                            .strip()
                        )
                        if text:
                            return {"ok": True, "provider": "gemini", "model": safe_gem_model, "text": text}
                    elif resp.status_code == 429:
                        self._mark_cooling("gem", key, 1800)
                    elif resp.status_code in (400, 401, 403, 422):
                        return {"ok": False, "provider": "deterministic", "error": f"gemini_{resp.status_code}"}
                except Exception:
                    continue

        nim_keys = resolve_nim_keys()
        if nim_keys:
            nim_base = _safe_nim_base_url(os.getenv("NVIDIA_NIM_BASE_URL", NIM_DEFAULT_BASE_URL))
            nim_model = os.getenv("NVIDIA_NIM_TEXT_MODEL", NIM_DEFAULT_TEXT_MODEL).strip() or NIM_DEFAULT_TEXT_MODEL
            if not _MODEL_NAME_RE.match(nim_model):
                nim_model = NIM_DEFAULT_TEXT_MODEL
            start = _next_offset("nim", len(nim_keys), self._cache)
            for i in range(len(nim_keys)):
                key = nim_keys[(start + i) % len(nim_keys)]
                if self._is_cooling("nim", key):
                    continue
                try:
                    nim_kwargs: dict[str, Any] = {
                        "headers": {"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                        "json": {
                            "model": nim_model,
                            "temperature": 0.2,
                            "max_tokens": max_tokens,
                            "chat_template_kwargs": {"thinking": False},
                            "messages": [
                                {"role": "system", "content": system},
                                {"role": "user", "content": prompt},
                            ],
                        },
                        "timeout": timeout,
                    }
                    if self._post is requests.post:
                        nim_kwargs["allow_redirects"] = False
                    resp = self._post(f"{nim_base}/chat/completions", **nim_kwargs)
                    if resp.status_code == 200:
                        data = resp.json()
                        text = (
                            data.get("choices", [{}])[0]
                            .get("message", {})
                            .get("content", "")
                            .strip()
                        )
                        if text:
                            return {"ok": True, "provider": "nim", "model": nim_model, "text": text}
                    elif resp.status_code == 429:
                        self._mark_cooling("nim", key, 60)
                    elif resp.status_code in (400, 401, 403, 422):
                        return {"ok": False, "provider": "deterministic", "error": f"nim_{resp.status_code}"}
                except Exception:
                    continue

        return {"ok": False, "provider": "deterministic", "error": "all_llm_providers_unavailable"}
