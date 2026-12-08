"""Fusion des scores par segment de chaque juré en une heatmap pondérée."""
from __future__ import annotations

from collections import defaultdict

from ..jurors.base import JurorVote, SegmentScore


def merge(votes: list[JurorVote]) -> list[SegmentScore]:
    acc: dict[tuple[int, int, str], list[tuple[float, float]]] = defaultdict(list)
    for v in votes:
        if v.status != "ok" or v.weight <= 0:
            continue
        for s in v.segments:
            acc[(s.start, s.end, s.level)].append((s.score, v.weight))
    out = []
    for (start, end, level), items in acc.items():
        w = sum(wt for _, wt in items)
        out.append(SegmentScore(start, end, level, round(sum(sc * wt for sc, wt in items) / w, 1)))
    return sorted(out, key=lambda s: (s.level != "sentence", s.start))
