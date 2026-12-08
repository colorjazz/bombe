"""Agrégation des votes du jury, verdict et niveau de confiance."""
from __future__ import annotations

import statistics
from dataclasses import dataclass

from ..core.settings import genre_profiles
from ..jurors.base import JurorVote


@dataclass
class Aggregate:
    overall_score: float | None
    verdict: str
    confidence: str
    agreement: float | None    # écart-type des votes (plus bas = jury plus unanime)


def effective_weight(juror_id: str, base_weight: float, genre: str) -> float:
    mult = genre_profiles().get(genre, {}).get("weight_multipliers", {}) or {}
    return round(base_weight * mult.get(juror_id, 1.0), 3)


def verdict_for(score: float, genre: str) -> str:
    bands = genre_profiles()[genre]["bands"]
    if score >= bands["high_ai"]:
        return "high_confidence_ai"
    if score >= bands["likely_ai"]:
        return "likely_ai"
    if score >= bands["uncertain"]:
        return "uncertain"
    return "human"


def aggregate(votes: list[JurorVote], genre: str, word_count: int, min_words: int) -> Aggregate:
    if word_count < min_words:
        return Aggregate(None, "insufficient_text", "none", None)
    ok = [v for v in votes if v.status == "ok" and v.calibrated is not None and v.weight > 0]
    if not ok:
        return Aggregate(None, "unavailable", "none", None)

    total_w = sum(v.weight for v in ok)
    score = round(sum(v.calibrated * v.weight for v in ok) / total_w, 1)
    spread = statistics.pstdev([v.calibrated for v in ok]) if len(ok) > 1 else None

    if len(ok) >= 3 and spread is not None and spread < 12 and word_count >= 250:
        confidence = "high"
    elif len(ok) >= 2 and spread is not None and spread < 20 and word_count >= 120:
        confidence = "medium"
    else:
        confidence = "low"
    # Tant qu'un juré n'est calibré que provisoirement, la confiance reste basse.
    if any(v.calibration == "provisional" for v in ok):
        confidence = "low"
    return Aggregate(score, verdict_for(score, genre), confidence, None if spread is None else round(spread, 1))
