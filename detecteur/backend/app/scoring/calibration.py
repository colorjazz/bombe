"""Calibration : score brut → percentile parmi des textes HUMAINS de référence.

Fichier calibration/<langue>/<juré>_<genre>.json :
  {"n": 1200, "corpus": "...", "higher_is_ai": true, "quantiles": [q0, q1, ..., q100]}
Un score calibré de 74 signifie : plus « IA » que 74 % des textes humains du corpus.
À défaut de fichier pour le genre, on se replie sur le genre « general ».
"""
from __future__ import annotations

import bisect
import json
from dataclasses import dataclass
from functools import lru_cache

from ..core.settings import CALIBRATION_DIR


@dataclass(frozen=True)
class Calibration:
    quantiles: tuple[float, ...]
    higher_is_ai: bool
    n: int
    source: str

    def percentile(self, raw: float) -> float:
        qs = self.quantiles                      # croissants
        i = bisect.bisect_left(qs, raw)
        if i == 0:
            pct = 0.0
        elif i >= len(qs):
            pct = 100.0
        else:
            lo, hi = qs[i - 1], qs[i]
            frac = 0.0 if hi == lo else (raw - lo) / (hi - lo)
            pct = (i - 1 + frac) * 100 / (len(qs) - 1)
        return round(pct if self.higher_is_ai else 100.0 - pct, 1)


@lru_cache
def load(juror_id: str, language: str, genre: str) -> Calibration | None:
    for g in (genre, "general"):
        path = CALIBRATION_DIR / language / f"{juror_id}_{g}.json"
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
            return Calibration(tuple(data["quantiles"]), data.get("higher_is_ai", True),
                               data.get("n", 0), path.name)
    return None
