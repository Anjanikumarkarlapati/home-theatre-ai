"""Authenticated conversational search, transcription and speech endpoints."""

from __future__ import annotations

import base64
import json
import os
import re
import struct
import wave
from io import BytesIO
from typing import Any

import httpx
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from backend.auth_deps import Principal, assistant_rate_limiter, extract_client_ip, require_principal
from backend.db import get_conn

router = APIRouter(prefix="/nlp", tags=["conversational search"])
MAX_TEXT = 400
MAX_AUDIO = 3 * 1024 * 1024
ALLOWED_AUDIO = {"audio/webm", "audio/mp4", "audio/ogg", "audio/wav", "audio/mpeg"}
OTT = {
    "netflix",
    "prime",
    "jiohotstar",
    "aha",
    "sonyliv",
    "zee5",
    "sunnxt",
    "appletv",
    "etvwin",
    "lionsgate",
    "mubi",
    "manoramamax",
    "mxplayer",
    "youtube",
}
UNAVAILABLE = "It is not available on any Indian OTT platforms right now."
_SOCIAL_NOISE_RE = re.compile(
    r"(?:https?://\S+|@\w+|#(?:reels?|shorts?|viral|trending|fyp|explore|cinema|movies?|edits?)\b|\b(?:movie\s*name\??|which\s*movie\s*is\s*this\??|sauce\??)\b)",
    re.IGNORECASE,
)


class NluRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=MAX_TEXT)
    previous: dict[str, Any] = Field(default_factory=dict)
    turns: list[dict[str, str]] = Field(default_factory=list, max_length=3)


class NlgRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=MAX_TEXT)
    constraints: dict[str, Any] = Field(default_factory=dict)
    results: list[dict[str, Any]] = Field(default_factory=list, max_length=12)


class TtsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=600)


class TranscribeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mime_type: str
    audio_base64: str
    language: str = Field(default="auto", max_length=20)
    duration_ms: int = Field(ge=1, le=15000)


def _limit(conn: psycopg.Connection[dict[str, Any]], request: Request, principal: Principal) -> None:
    assistant_rate_limiter.hit_db(conn, extract_client_ip(request), principal.profile_id)


def _model_call(model: str, contents: list[dict[str, Any]], *, config: dict[str, Any] | None = None) -> dict[str, Any]:
    key = os.getenv("GEMINI_API_KEY", "").strip()
    if not key:
        raise HTTPException(503, "Conversational search is unavailable until the service is configured.")
    safe_model = re.sub(r"[^A-Za-z0-9._-]", "", model)
    if not safe_model:
        raise HTTPException(503, "Conversational search model is not configured.")
    try:
        with httpx.Client(timeout=20, follow_redirects=False) as client:
            response = client.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{safe_model}:generateContent",
                headers={"x-goog-api-key": key, "Content-Type": "application/json"},
                json={"contents": contents, "generationConfig": config or {"temperature": 0.2}},
            )
            response.raise_for_status()
            return response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(502, "The language service could not complete this request.") from exc


def _text(result: dict[str, Any]) -> str:
    return str(result.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "")).strip()


def _model_name(env: str, default: str) -> str:
    return os.getenv(env, default).strip()


@router.post("/nlu")
def nlu(body: NluRequest, request: Request, principal: Principal = Depends(require_principal), conn=Depends(get_conn)) -> dict[str, Any]:
    _limit(conn, request, principal)
    cleaned_input = re.sub(r"\s+", " ", _SOCIAL_NOISE_RE.sub(" ", body.query)).strip() or body.query.strip()
    prompt = {
        "query": cleaned_input,
        "raw_query": body.query,
        "previous_constraints": body.previous,
        "recent_turns": body.turns[-3:],
        "contract": {
            "intent": ["search", "recommend", "similar_to", "filter", "followup"],
            "languages": ["te", "hi", "en"],
            "ottPlatforms": sorted(OTT),
            "fields": ["intent", "cleanedQuery", "languages", "ottPlatforms", "genres", "moods", "plotTropes", "plotExceptions", "referenceTitles", "people", "maxRuntimeMin", "mergeWithPrevious"],
        },
    }
    result = _model_call(
        _model_name("GEMINI_NLU_MODEL", "gemini-3.5-flash-lite"),
        [{
            "role": "user",
            "parts": [{
                "text": (
                    "Extract exact Indian OTT movie search or social-link caption intent. "
                    "Strip social hashtags/handles/prompts, fix Indian cinema spelling typos, and return only JSON matching the contract. "
                    "Merge follow-up constraints when appropriate. "
                    + json.dumps(prompt, ensure_ascii=False)
                )
            }],
        }],
        config={"responseMimeType": "application/json", "temperature": 0.1},
    )
    try:
        parsed = json.loads(_text(result))
    except json.JSONDecodeError as exc:
        raise HTTPException(502, "The language service returned an invalid search interpretation.") from exc
    if not isinstance(parsed, dict):
        raise HTTPException(502, "The language service returned an invalid search interpretation.")
    parsed["ottPlatforms"] = [x for x in parsed.get("ottPlatforms", []) if x in OTT]
    return parsed


@router.post("/nlg")
def nlg(body: NlgRequest, request: Request, principal: Principal = Depends(require_principal), conn=Depends(get_conn)) -> StreamingResponse:
    _limit(conn, request, principal)
    safe_results = [
        {k: item.get(k) for k in ("title", "year", "lang", "genres", "platforms", "runtime", "reason")}
        for item in body.results
    ]
    no_ott = any(not item.get("platforms") for item in safe_results)
    result = _model_call(
        _model_name("GEMINI_NLG_MODEL", os.getenv("GEMINI_NLU_MODEL", "gemini-3.5-flash-lite")),
        [{
            "role": "user",
            "parts": [{
                "text": (
                    "Write a concise 2-sentence plain-prose movie discovery reply grounded strictly in these verified results. "
                    "Name the exact Indian OTT platform when available; never invent titles, ratings, or platforms. "
                    + json.dumps({"query": body.query, "constraints": body.constraints, "results": safe_results}, ensure_ascii=False)
                )
            }],
        }],
        config={"temperature": 0.3, "maxOutputTokens": 220},
    )
    answer = _text(result) or "Here are the closest matches I found."
    if no_ott and UNAVAILABLE not in answer:
        answer = answer.rstrip() + " " + UNAVAILABLE

    def events():
        for i in range(0, len(answer), 24):
            yield "data: " + json.dumps({"text": answer[i:i + 24]}, ensure_ascii=False) + "\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@router.post("/transcribe")
def transcribe(body: TranscribeRequest, request: Request, principal: Principal = Depends(require_principal), conn=Depends(get_conn)) -> dict[str, str]:
    _limit(conn, request, principal)
    if body.mime_type.lower() not in ALLOWED_AUDIO:
        raise HTTPException(415, "Unsupported audio format.")
    try:
        raw = base64.b64decode(body.audio_base64, validate=True)
    except (ValueError, TypeError) as exc:
        raise HTTPException(400, "Invalid audio payload.") from exc
    if not raw or len(raw) > MAX_AUDIO:
        raise HTTPException(413, "Audio must be between 1 byte and 3 MiB.")
    model = _model_name("GEMINI_TRANSCRIBE_MODEL", "gemini-3.5-transcribe")
    result = _model_call(model, [{"role": "user", "parts": [{"text": f"Transcribe this audio exactly. Language: {body.language}. Return transcript only."}, {"inline_data": {"mime_type": body.mime_type, "data": base64.b64encode(raw).decode("ascii")}}]}])
    transcript = _text(result)[:MAX_TEXT]
    if not transcript:
        raise HTTPException(422, "No speech was detected. Please try again.")
    return {"transcript": transcript}


@router.post("/tts")
def tts(body: TtsRequest, request: Request, principal: Principal = Depends(require_principal), conn=Depends(get_conn)) -> Response:
    _limit(conn, request, principal)
    model = _model_name("GEMINI_TTS_MODEL", "gemini-3.8-flash-lite-tts")
    result = _model_call(model, [{"role": "user", "parts": [{"text": "Say naturally in a warm, clear voice: " + body.text}]}], config={"responseModalities": ["AUDIO"], "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": "Kore"}}}})
    audio = result.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("inlineData", {}).get("data")
    if not audio:
        raise HTTPException(502, "Speech audio was not returned by the language service.")
    return Response(base64.b64decode(audio), media_type="audio/wav", headers={"Cache-Control": "no-store"})
