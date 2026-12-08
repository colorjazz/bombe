"""Détection de langue fr/en, hors ligne (lingua)."""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache

from lingua import Language, LanguageDetectorBuilder

SUPPORTED = ("fr", "en")
_CODES = {Language.FRENCH: "fr", Language.ENGLISH: "en"}


@dataclass(frozen=True)
class LanguageGuess:
    code: str          # "fr" | "en" | "unknown"
    confidence: float  # 0-1
    mixed: bool        # True si l'autre langue pèse aussi (> 25 %)


@lru_cache
def _detector():
    return LanguageDetectorBuilder.from_languages(*_CODES).build()


def detect_language(text: str) -> LanguageGuess:
    sample = text[:5000]
    if len(sample.split()) < 3:
        return LanguageGuess("unknown", 0.0, False)
    values = _detector().compute_language_confidence_values(sample)
    if not values:
        return LanguageGuess("unknown", 0.0, False)
    best, second = values[0], (values[1] if len(values) > 1 else None)
    code = _CODES.get(best.language, "unknown")
    if best.value < 0.6:
        code = "unknown"
    mixed = second is not None and second.value > 0.25
    return LanguageGuess(code, round(best.value, 3), mixed)


def best_language(text: str, default: str = "fr") -> str:
    """Always returns "fr" or "en": the most likely of the two, even when uncertain."""
    sample = text[:5000]
    if len(sample.split()) < 3:
        return default
    values = _detector().compute_language_confidence_values(sample)
    return _CODES.get(values[0].language, default) if values else default
