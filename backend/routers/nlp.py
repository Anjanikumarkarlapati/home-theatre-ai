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
from backend.cache import app_cache
from backend.db import get_conn
from backend.schemas import _validate_jsonb_size
from backend.services.llm_router import LlmRouter, resolve_gemini_keys, resolve_nim_keys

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


ALLOWED_LANGS = {"auto", "en", "te", "hi", "ta", "ml", "en-IN", "te-IN", "hi-IN"}


def _guard_llm_principal(principal: Principal) -> None:
    if principal.auth_level == "open" or "concierge:llm" not in principal.scopes:
        raise HTTPException(403, "Sign in with a password or Google account to use conversational search.")


def _pcm_to_wav(raw: bytes, sample_rate: int = 24000, channels: int = 1, bits_per_sample: int = 16) -> bytes:
    if raw[:4] == b"RIFF":
        return raw
    buf = BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(bits_per_sample // 8)
        wf.setframerate(sample_rate)
        wf.writeframes(raw)
    return buf.getvalue()


def _limit(conn: psycopg.Connection[dict[str, Any]], request: Request, principal: Principal) -> None:
    _guard_llm_principal(principal)
    assistant_rate_limiter.hit_db(conn, extract_client_ip(request), principal.profile_id, request=request)


def _strip_json_fences(raw: str) -> str:
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw, re.IGNORECASE)
    inner = m.group(1) if m else raw
    start = inner.find("{")
    end = inner.rfind("}")
    if start >= 0 and end > start:
        return inner[start : end + 1]
    return inner.strip()


def _model_call(model: str, contents: list[dict[str, Any]], *, config: dict[str, Any] | None = None) -> dict[str, Any]:
    safe_model = model.strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,80}", safe_model):
        raise HTTPException(503, "Conversational search model is not configured.")

    cfg = config or {"temperature": 0.2}
    is_audio_out = "AUDIO" in (cfg.get("responseModalities") or [])
    has_inline_media = any(
        isinstance(part, dict) and ("inline_data" in part or "inlineData" in part)
        for item in contents
        for part in (item.get("parts") or [])
    )

    if not is_audio_out and not has_inline_media:
        gem_keys = resolve_gemini_keys("interactive")
        nim_keys = resolve_nim_keys()
        if not gem_keys and not nim_keys:
            raise HTTPException(503, "Conversational search is unavailable until the service is configured.")
        prompt_text = "\n".join(
            str(part.get("text") or "")
            for item in contents
            for part in (item.get("parts") or [])
            if isinstance(part, dict) and part.get("text")
        ).strip()
        system_hint = (
            "Return strictly valid JSON only with no markdown fences."
            if cfg.get("responseMimeType") == "application/json"
            else "You are Home Theatre AI's concise Indian OTT movie concierge."
        )
        max_tokens = int(cfg.get("maxOutputTokens") or 512)
        routed = LlmRouter(cache=app_cache).generate_text(
            system=system_hint,
            prompt=prompt_text,
            role="interactive",
            gemini_model=safe_model,
            max_tokens=max_tokens,
            timeout=20.0,
        )
        if not routed.get("ok"):
            raise HTTPException(502, "The language service could not complete this request.")
        text = str(routed.get("text") or "")
        if cfg.get("responseMimeType") == "application/json":
            text = _strip_json_fences(text)
        return {
            "candidates": [{"content": {"parts": [{"text": text}]}}],
            "_provider": str(routed.get("provider") or "gemini"),
            "_model": str(routed.get("model") or safe_model),
        }

    gem_keys = resolve_gemini_keys("interactive")
    if not gem_keys:
        raise HTTPException(503, "Conversational search is unavailable until the service is configured.")

    last_exc: Exception | None = None
    with httpx.Client(timeout=20, follow_redirects=False) as client:
        for key in gem_keys:
            try:
                response = client.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{safe_model}:generateContent",
                    headers={"x-goog-api-key": key, "Content-Type": "application/json"},
                    json={"contents": contents, "generationConfig": cfg},
                )
                if response.status_code in (429, 503):
                    last_exc = httpx.HTTPStatusError(
                        "Retryable upstream status", request=response.request, response=response
                    )
                    continue
                response.raise_for_status()
                if len(response.content) > 8 * 1024 * 1024:
                    raise HTTPException(502, "The language service returned an oversized response.")
                payload = response.json()
                if isinstance(payload, dict):
                    payload.setdefault("_provider", "gemini")
                return payload
            except HTTPException:
                raise
            except (httpx.HTTPError, ValueError) as exc:
                last_exc = exc
                continue
    raise HTTPException(502, "The language service could not complete this request.") from last_exc


def _text(result: dict[str, Any]) -> str:
    return str(result.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "")).strip()


def _model_name(env: str, default: str) -> str:
    return os.getenv(env, default).strip()


@router.post("/nlu")
def nlu(body: NluRequest, request: Request, response: Response, principal: Principal = Depends(require_principal), conn=Depends(get_conn)) -> dict[str, Any]:
    response.headers["X-CineQ-LLM-Tier"] = "gemini"
    _limit(conn, request, principal)
    try:
        _validate_jsonb_size({"previous": body.previous, "turns": body.turns}, field_name="nlu_context")
    except ValueError as exc:
        raise HTTPException(413, str(exc)) from exc
    cleaned_input = re.sub(r"\s+", " ", _SOCIAL_NOISE_RE.sub(" ", body.query)).strip() or body.query.strip()
    prompt = {
        "query": cleaned_input,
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
        config={"responseMimeType": "application/json", "temperature": 0.1, "maxOutputTokens": 512},
    )
    response.headers["X-CineQ-LLM-Tier"] = str(result.get("_provider") or "gemini")
    try:
        parsed = json.loads(_text(result))
    except json.JSONDecodeError as exc:
        raise HTTPException(502, "The language service returned an invalid search interpretation.") from exc
    if not isinstance(parsed, dict):
        raise HTTPException(502, "The language service returned an invalid search interpretation.")
    raw_ott = parsed.get("ottPlatforms")
    parsed["ottPlatforms"] = [x for x in raw_ott if isinstance(x, str) and x in OTT] if isinstance(raw_ott, list) else []
    return parsed


@router.post("/nlg")
def nlg(body: NlgRequest, request: Request, principal: Principal = Depends(require_principal), conn=Depends(get_conn)) -> StreamingResponse:
    _limit(conn, request, principal)
    try:
        _validate_jsonb_size({"constraints": body.constraints, "results": body.results}, field_name="nlg_context")
    except ValueError as exc:
        raise HTTPException(413, str(exc)) from exc
    safe_results = [
        {k: item.get(k) for k in ("title", "year", "lang", "genres", "platforms", "runtime", "reason")}
        for item in body.results
    ]
    no_ott = bool(safe_results) and all(not item.get("platforms") for item in safe_results)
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

    provider_tier = str(result.get("_provider") or "gemini")
    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no", "X-CineQ-LLM-Tier": provider_tier})


@router.post("/transcribe")
def transcribe(body: TranscribeRequest, request: Request, response: Response, principal: Principal = Depends(require_principal), conn=Depends(get_conn)) -> dict[str, str]:
    _limit(conn, request, principal)
    if body.mime_type.lower() not in ALLOWED_AUDIO:
        raise HTTPException(415, "Unsupported audio format.")
    if len(body.audio_base64) > (MAX_AUDIO * 4) // 3 + 64:
        raise HTTPException(413, "Audio must be between 1 byte and 3 MiB.")
    try:
        raw = base64.b64decode(body.audio_base64, validate=True)
    except (ValueError, TypeError) as exc:
        raise HTTPException(400, "Invalid audio payload.") from exc
    if not raw or len(raw) > MAX_AUDIO:
        raise HTTPException(413, "Audio must be between 1 byte and 3 MiB.")
    safe_lang = body.language if body.language in ALLOWED_LANGS else "auto"
    model = _model_name("GEMINI_TRANSCRIBE_MODEL", "gemini-3.5-transcribe")
    result = _model_call(model, [{"role": "user", "parts": [{"text": f"Transcribe this audio exactly. Language: {safe_lang}. Return transcript only."}, {"inline_data": {"mime_type": body.mime_type, "data": base64.b64encode(raw).decode("ascii")}}]}])
    transcript = _text(result)[:MAX_TEXT]
    if not transcript:
        raise HTTPException(422, "No speech was detected. Please try again.")
    response.headers["X-CineQ-LLM-Tier"] = "gemini"
    return {"transcript": transcript}


@router.post("/tts")
def tts(body: TtsRequest, request: Request, principal: Principal = Depends(require_principal), conn=Depends(get_conn)) -> Response:
    _limit(conn, request, principal)
    model = _model_name("GEMINI_TTS_MODEL", "gemini-3.8-flash-lite-tts")
    result = _model_call(model, [{"role": "user", "parts": [{"text": "Say naturally in a warm, clear voice: " + body.text}]}], config={"responseModalities": ["AUDIO"], "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": "Kore"}}}})
    audio = result.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("inlineData", {}).get("data")
    if not audio or not isinstance(audio, str):
        raise HTTPException(502, "Speech audio was not returned by the language service.")
    try:
        audio_bytes = base64.b64decode(audio, validate=True)
    except (ValueError, TypeError) as exc:
        raise HTTPException(502, "Speech audio payload was invalid.") from exc
    return Response(_pcm_to_wav(audio_bytes), media_type="audio/wav", headers={"Cache-Control": "no-store", "X-CineQ-LLM-Tier": "gemini"})
