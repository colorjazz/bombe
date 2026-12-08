"""Cloud provider: Google Gemini (opt-in). The student text is sent to Google.

REST call to generateContent with a JSON response schema. Needs GEMINI_API_KEY
and an explicit LLM_MODEL (model names change often; pick a current one from
Google's documentation).
"""
from __future__ import annotations

import os

import httpx

from .base import LLMError, LLMProvider, ProviderInfo

ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"


def _to_gemini_schema(schema: dict) -> dict:
    """Gemini's responseSchema is an OpenAPI subset: no additionalProperties."""
    out = {k: v for k, v in schema.items() if k != "additionalProperties"}
    if "properties" in out:
        out["properties"] = {k: _to_gemini_schema(v) for k, v in out["properties"].items()}
    if "items" in out:
        out["items"] = _to_gemini_schema(out["items"])
    return out


class GeminiProvider(LLMProvider):
    def __init__(self, model: str | None, timeout_s: float = 120):
        if not model:
            raise LLMError("Set LLM_MODEL to a current Gemini model name to use the Gemini provider.")
        self.key = os.environ.get("GEMINI_API_KEY", "")
        if not self.key:
            raise LLMError("GEMINI_API_KEY is not set.")
        self.timeout = timeout_s
        self.info = ProviderInfo("gemini", model, local=False)

    async def complete_json(self, system: str, messages: list[dict], schema: dict) -> str:
        payload = {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [
                {"role": "model" if m["role"] == "assistant" else "user", "parts": [{"text": m["content"]}]}
                for m in messages
            ],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseSchema": _to_gemini_schema(schema),
                "temperature": 0.3,
            },
        }
        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                r = await client.post(ENDPOINT.format(model=self.info.model), json=payload,
                                      headers={"x-goog-api-key": self.key})
        except httpx.HTTPError as exc:
            raise LLMError("Cannot reach the Gemini API.", retryable=True) from exc
        if r.status_code >= 400:
            raise LLMError(f"Gemini error {r.status_code}: {r.text[:200]}", retryable=r.status_code >= 500)
        data = r.json()
        try:
            return data["candidates"][0]["content"]["parts"][0]["text"]
        except (KeyError, IndexError) as exc:
            reason = data.get("promptFeedback", {}).get("blockReason") or "no candidate returned"
            raise LLMError(f"Gemini returned no answer ({reason}).") from exc
