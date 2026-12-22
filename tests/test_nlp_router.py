"""Unit tests for authenticated conversational search, NLG streaming, transcription, and TTS routes."""

from __future__ import annotations

import base64
import json
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.auth_deps import Principal, require_principal
from backend.db import get_conn
from backend.main import create_app
from backend.routers import nlp as nlp_router


class _DummyConn:
    def cursor(self) -> Any:
        return self

    def __enter__(self) -> Any:
        return self

    def __exit__(self, *_args: object) -> bool:
        return False

    def rollback(self) -> None:
        pass


def _make_client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    app = create_app()
    principal = Principal(
        profile_id="primary",
        token_version=1,
        scopes=("profile:read", "profile:write", "concierge:llm"),
        token_type="at+jwt",
        jti="jti-nlp-test",
        auth_level="password",
    )
    app.dependency_overrides[require_principal] = lambda: principal
    app.dependency_overrides[get_conn] = lambda: _DummyConn()
    monkeypatch.setattr(nlp_router, "_limit", lambda *_args, **_kwargs: None)
    return TestClient(app)


def test_nlp_requires_auth() -> None:
    app = create_app()
    app.dependency_overrides[get_conn] = lambda: _DummyConn()
    client = TestClient(app)
    res = client.post("/api/v1/nlp/nlu", json={"query": "telugu thrillers"})
    assert res.status_code == 401


def test_nlu_filters_invalid_ott_and_handles_non_dict_json(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _make_client(monkeypatch)
    monkeypatch.setattr(
        nlp_router,
        "_model_call",
        lambda *_a, **_kw: {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {
                                "text": json.dumps(
                                    {
                                        "intent": "search",
                                        "languages": ["te"],
                                        "ottPlatforms": ["netflix", "not_a_real_platform"],
                                    }
                                )
                            }
                        ]
                    }
                }
            ]
        },
    )
    res = client.post("/api/v1/nlp/nlu", json={"query": "telugu thrillers on netflix"})
    assert res.status_code == 200
    assert res.json()["ottPlatforms"] == ["netflix"]

    monkeypatch.setattr(
        nlp_router,
        "_model_call",
        lambda *_a, **_kw: {"candidates": [{"content": {"parts": [{"text": '["bad"]'}]}}]},
    )
    bad = client.post("/api/v1/nlp/nlu", json={"query": "telugu thrillers"})
    assert bad.status_code == 502


def test_nlg_streams_sse_and_appends_indian_ott_notice(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _make_client(monkeypatch)
    monkeypatch.setattr(
        nlp_router,
        "_model_call",
        lambda *_a, **_kw: {
            "candidates": [{"content": {"parts": [{"text": "Try this mystery title tonight."}]}}]
        },
    )
    res = client.post(
        "/api/v1/nlp/nlg",
        json={
            "query": "mystery",
            "constraints": {},
            "results": [{"title": "Unknown Title", "platforms": []}],
        },
    )
    assert res.status_code == 200
    assert "text/event-stream" in res.headers["content-type"]
    chunks = []
    for line in res.text.splitlines():
        if line.startswith("data: ") and line != "data: [DONE]":
            chunks.append(json.loads(line[6:])["text"])
    full_text = "".join(chunks)
    assert "Try this mystery title tonight." in full_text
    assert nlp_router.UNAVAILABLE in full_text


def test_transcribe_validates_mime_and_returns_transcript(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _make_client(monkeypatch)
    raw = base64.b64encode(b"fake-audio").decode("ascii")

    bad_mime = client.post(
        "/api/v1/nlp/transcribe",
        json={"mime_type": "audio/x-invalid", "audio_base64": raw, "duration_ms": 1000},
    )
    assert bad_mime.status_code == 415

    monkeypatch.setattr(
        nlp_router,
        "_model_call",
        lambda *_a, **_kw: {"candidates": [{"content": {"parts": [{"text": "RRR on Netflix"}]}}]},
    )
    ok = client.post(
        "/api/v1/nlp/transcribe",
        json={"mime_type": "audio/webm", "audio_base64": raw, "language": "te", "duration_ms": 1500},
    )
    assert ok.status_code == 200
    assert ok.json() == {"transcript": "RRR on Netflix"}


def test_tts_returns_audio_wav_and_rejects_missing_audio(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _make_client(monkeypatch)
    wav_bytes = b"RIFFdemoWAVE"
    monkeypatch.setattr(
        nlp_router,
        "_model_call",
        lambda *_a, **_kw: {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {"inlineData": {"data": base64.b64encode(wav_bytes).decode("ascii")}}
                        ]
                    }
                }
            ]
        },
    )
    ok = client.post("/api/v1/nlp/tts", json={"text": "Here are your recommendations."})
    assert ok.status_code == 200
    assert ok.headers["content-type"].startswith("audio/wav")
    assert ok.content == wav_bytes

    monkeypatch.setattr(
        nlp_router,
        "_model_call",
        lambda *_a, **_kw: {"candidates": [{"content": {"parts": [{}]}}]},
    )
    missing = client.post("/api/v1/nlp/tts", json={"text": "Hello"})
    assert missing.status_code == 502
