"""Local provider: Ollama (https://ollama.com), the default. Nothing leaves the machine."""
from __future__ import annotations

from urllib.parse import urlparse

import httpx

from .base import LLMError, LLMProvider, ProviderInfo

DEFAULT_MODEL = "qwen2.5:7b"     # good French and English, ~5 GB of RAM
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1", "host.docker.internal", "ollama"}


class OllamaProvider(LLMProvider):
    def __init__(self, model: str | None, url: str, timeout_s: float = 300):
        host = urlparse(url).hostname or ""
        if host not in LOCAL_HOSTS:
            # Privacy: the "local" provider must really be local.
            raise LLMError(f"OLLAMA_URL must point to this machine (got host '{host}').")
        self.url = url.rstrip("/")
        self.timeout = timeout_s
        self.info = ProviderInfo("ollama", model or DEFAULT_MODEL, local=True)

    async def complete_json(self, system: str, messages: list[dict], schema: dict) -> str:
        payload = {
            "model": self.info.model,
            "messages": [{"role": "system", "content": system}, *messages],
            "format": schema,                      # structured output (Ollama >= 0.5)
            "stream": False,
            "options": {"temperature": 0.3, "num_ctx": 16384},
        }
        try:
            async with httpx.AsyncClient(timeout=self.timeout, trust_env=False) as client:
                r = await client.post(f"{self.url}/api/chat", json=payload)
        except httpx.ConnectError as exc:
            raise LLMError(f"Ollama is not running at {self.url}. Start it with `ollama serve`.") from exc
        except httpx.TimeoutException as exc:
            raise LLMError(f"Ollama did not answer within {self.timeout:.0f} s.", retryable=True) from exc
        if r.status_code == 404:
            raise LLMError(f"Model '{self.info.model}' is not installed. Run `ollama pull {self.info.model}`.")
        if r.status_code >= 400:
            raise LLMError(f"Ollama error {r.status_code}: {r.text[:200]}")
        return r.json()["message"]["content"]
