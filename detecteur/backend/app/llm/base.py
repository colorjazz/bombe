"""Common interface for the LLM providers (local Ollama, Anthropic, Gemini).

Each provider takes a system prompt, a list of chat messages and a JSON schema,
and returns the model's raw JSON text. Parsing and validation happen in the
caller, the same way for every provider.
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass


class LLMError(RuntimeError):
    """The provider could not produce an answer (unreachable, refused, misconfigured)."""

    def __init__(self, message: str, *, retryable: bool = False):
        super().__init__(message)
        self.retryable = retryable


@dataclass(frozen=True)
class ProviderInfo:
    name: str             # "ollama" | "anthropic" | "gemini"
    model: str
    local: bool           # False: the text leaves this machine


class LLMProvider(ABC):
    info: ProviderInfo

    @abstractmethod
    async def complete_json(self, system: str, messages: list[dict], schema: dict) -> str:
        """messages: [{"role": "user"|"assistant", "content": str}, ...]"""
