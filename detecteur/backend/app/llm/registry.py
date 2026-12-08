"""Provider selection from environment variables (they override config/settings.yaml).

    LLM_PROVIDER = ollama (default) | anthropic | gemini | none
    LLM_MODEL    = model name (provider default if empty; required for gemini)
    OLLAMA_URL   = http://127.0.0.1:11434 (must be local)
    ANTHROPIC_API_KEY / GEMINI_API_KEY for the cloud providers

Cloud providers send the student's text off this machine: they must be chosen
explicitly, and every response says where the text was processed.
"""
from __future__ import annotations

import os
from functools import lru_cache

from ..core.settings import settings
from .base import LLMError, LLMProvider


@lru_cache
def get_provider() -> LLMProvider:
    cfg = settings().get("llm", {}) or {}
    name = os.environ.get("LLM_PROVIDER", cfg.get("provider", "ollama")).strip().lower()
    model = os.environ.get("LLM_MODEL", cfg.get("model") or "").strip() or None
    timeout = float(cfg.get("timeout_s", 300))

    if name == "ollama":
        from .ollama import OllamaProvider
        url = os.environ.get("OLLAMA_URL", cfg.get("ollama_url", "http://127.0.0.1:11434"))
        return OllamaProvider(model, url, timeout)
    if name == "anthropic":
        from .anthropic_provider import AnthropicProvider
        return AnthropicProvider(model, timeout)
    if name == "gemini":
        from .gemini import GeminiProvider
        return GeminiProvider(model, timeout)
    if name in ("", "none", "off"):
        raise LLMError("Question generation is turned off (LLM_PROVIDER=none).")
    raise LLMError(f"Unknown LLM_PROVIDER '{name}' (expected ollama, anthropic, gemini or none).")
