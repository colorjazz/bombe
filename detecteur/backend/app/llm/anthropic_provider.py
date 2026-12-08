"""Cloud provider: Anthropic Claude (opt-in). The student text is sent to Anthropic.

Uses the official SDK with structured outputs (output_config.format), so the
reply is guaranteed to be JSON matching the schema. Credentials come from the
environment (ANTHROPIC_API_KEY, or an `ant auth login` profile).
"""
from __future__ import annotations

import anthropic

from .base import LLMError, LLMProvider, ProviderInfo

DEFAULT_MODEL = "claude-opus-5-5"


class AnthropicProvider(LLMProvider):
    def __init__(self, model: str | None, timeout_s: float = 120):
        self.client = anthropic.AsyncAnthropic(timeout=timeout_s)
        self.info = ProviderInfo("anthropic", model or DEFAULT_MODEL, local=False)

    async def complete_json(self, system: str, messages: list[dict], schema: dict) -> str:
        try:
            # Beta endpoint only for server-side refusal fallbacks: if a safety
            # classifier declines, the API re-runs the request on a fallback model.
            response = await self.client.beta.messages.create(
                model=self.info.model,
                max_tokens=8000,
                system=system,
                messages=messages,
                output_config={"effort": "medium", "format": {"type": "json_schema", "schema": schema}},
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
            )
        except anthropic.AuthenticationError as exc:
            raise LLMError("Anthropic credentials are missing or invalid (set ANTHROPIC_API_KEY).") from exc
        except anthropic.RateLimitError as exc:
            raise LLMError("Anthropic rate limit reached; try again in a minute.", retryable=True) from exc
        except anthropic.BadRequestError as exc:
            raise LLMError(f"Anthropic rejected the request: {exc.message}") from exc
        except anthropic.APIStatusError as exc:
            raise LLMError(f"Anthropic API error {exc.status_code}.", retryable=exc.status_code >= 500) from exc
        except anthropic.APIConnectionError as exc:
            raise LLMError("Cannot reach the Anthropic API (network).", retryable=True) from exc

        if response.stop_reason == "refusal":
            raise LLMError("The model declined to generate questions for this text.")
        if response.stop_reason == "max_tokens":
            raise LLMError("The model's answer was cut off.", retryable=True)
        text = next((b.text for b in response.content if b.type == "text"), None)
        if text is None:
            raise LLMError("The model returned no text.")
        return text
