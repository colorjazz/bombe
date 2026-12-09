"""Réglages propres au déploiement en conteneur (Cloudflare)."""
from __future__ import annotations

import asyncio
import json

import httpx
from fastapi.testclient import TestClient

from app import main
from app.llm import gemini
from app.llm.base import LLMError


def test_ping_routes():
    client = TestClient(main.app)
    for path in ("/", "/ping"):
        r = client.get(path)
        assert r.status_code == 200 and r.json() == {"status": "ok"}


def test_cors_origins_from_env(monkeypatch):
    monkeypatch.setenv("CORS_ORIGINS", "https://a.example, https://b.example ,")
    assert main._cors_origins() == ["https://a.example", "https://b.example"]
    monkeypatch.delenv("CORS_ORIGINS")
    assert main._cors_origins() == ["http://localhost:5173", "http://127.0.0.1:5173"]


def test_gemini_requires_key_for_google(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_BASE_URL", raising=False)
    try:
        gemini.GeminiProvider("gemini-test")
    except LLMError as exc:
        assert "GEMINI_API_KEY" in str(exc)
    else:
        raise AssertionError("une clé est requise pour appeler Google directement")


def test_gemini_relay_sends_no_key(monkeypatch):
    """Via le relais du Worker : pas de clé dans le conteneur, ni dans la requête."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.setenv("GEMINI_BASE_URL", "http://gemini.internal/")
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["key"] = request.headers.get("x-goog-api-key")
        body = {"candidates": [{"content": {"parts": [{"text": json.dumps({"ok": True})}]}}]}
        return httpx.Response(200, json=body)

    real_client = httpx.AsyncClient
    monkeypatch.setattr(gemini.httpx, "AsyncClient",
                        lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw))
    provider = gemini.GeminiProvider("gemini-test")
    out = asyncio.run(provider.complete_json("sys", [{"role": "user", "content": "x"}], {"type": "object"}))
    assert json.loads(out) == {"ok": True}
    assert seen["url"] == "http://gemini.internal/v1beta/models/gemini-test:generateContent"
    assert seen["key"] is None
    assert provider.info.local is False  # le texte quitte quand même Cloudflare
