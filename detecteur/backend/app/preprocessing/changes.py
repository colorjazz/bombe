"""Journal des corrections du nettoyeur, chaque correction étant annulable.

Identifiant stable : « type:avant→après#n », n étant le rang de cette même
correction candidate dans le texte. Le frontend renvoie les identifiants
refusés ; on relance alors le nettoyage en les ignorant.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field

CONTEXT = 28


@dataclass
class Change:
    id: str
    kind: str
    before: str
    after: str
    context_before: str
    context_after: str
    applied: bool


@dataclass
class CleanContext:
    rejected: set[str] = field(default_factory=set)
    disabled: set[str] = field(default_factory=set)
    changes: list[Change] = field(default_factory=list)
    counters: Counter = field(default_factory=Counter)
    _seen: Counter = field(default_factory=Counter)

    def enabled(self, kind: str) -> bool:
        return kind not in self.disabled

    def propose(self, kind: str, text: str, start: int, end: int, after: str) -> bool:
        """Enregistre une correction candidate ; renvoie True s'il faut l'appliquer."""
        before = text[start:end]
        key = f"{kind}:{before}→{after}"
        n = self._seen[key]
        self._seen[key] += 1
        cid = f"{key}#{n}"
        applied = cid not in self.rejected
        self.changes.append(Change(
            id=cid, kind=kind, before=before, after=after,
            context_before=text[max(0, start - CONTEXT):start].replace("\n", " "),
            context_after=text[end:end + CONTEXT].replace("\n", " "),
            applied=applied,
        ))
        return applied


def apply_replacements(text: str, repl: list[tuple[int, int, str]]) -> str:
    """Applique des remplacements (start, end, nouveau) non chevauchants."""
    out, pos = [], 0
    for start, end, new in sorted(repl):
        if start < pos:
            continue
        out.append(text[pos:start])
        out.append(new)
        pos = end
    out.append(text[pos:])
    return "".join(out)
