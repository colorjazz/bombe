"""Ligatures typographiques des PDF.

1. Glyphes de ligature (ﬁ, ﬂ, ﬀ, ﬃ, ﬄ, ﬅ, ﬆ) → lettres séparées.
   « œ » et « æ » sont de vraies lettres françaises : on n'y touche pas.
2. Ligatures « brisées » au copier-coller, où une espace apparaît à la place
   du glyphe :  « infi rmière » → « infirmière », « qualifi é » → « qualifié »,
   « of fi ce » → « office », « le fi chier » → « le fichier ».
   La fusion n'a lieu que si elle produit un mot attesté et plus fréquent que
   ses fragments (lexique wordfreq).
"""
from __future__ import annotations

import re

from .changes import CleanContext, apply_replacements
from .lexicon import Lexicon

GLYPHS = {
    "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi",
    "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st",
}
LIGS = ("ffi", "ffl", "ff", "fi", "fl")
MIN_Z_JOINED = 2.0
MIN_Z_PURE_FORWARD = 2.5        # « fi chier » : seuil plus strict, « fi » existe seul
# « faire fi de » : « fi » y est un vrai mot.
FI_EXPRESSIONS = {"faire", "fait", "font", "fais", "faisait", "faisant", "fera", "ferait", "fit", "firent", "faites"}

_TOKEN = re.compile(r"[^\W\d_]+", re.UNICODE)


def expand_glyphs(text: str, ctx: CleanContext) -> str:
    if not ctx.enabled("ligature"):
        return text
    n = sum(text.count(g) for g in GLYPHS)
    if n:
        ctx.counters["ligature_glyphs_expanded"] += n
        text = text.translate(str.maketrans(GLYPHS))
    return text


def _adjacent(text: str, a: re.Match, b: re.Match) -> bool:
    """Deux jetons séparés uniquement par 1 ou 2 espaces horizontales."""
    sep = text[a.end():b.start()]
    return 1 <= len(sep) <= 2 and sep.strip(" ") == ""


def repair_broken(text: str, ctx: CleanContext, lex: Lexicon) -> str:
    if not ctx.enabled("ligature"):
        return text
    toks = list(_TOKEN.finditer(text))
    repl: list[tuple[int, int, str]] = []
    i, n = 0, len(toks)
    consumed = -1                                   # dernier jeton déjà fusionné
    while i < n:
        t = toks[i].group()
        low = t.lower()
        prev = toks[i - 1] if i - 1 > consumed and i > 0 and _adjacent(text, toks[i - 1], toks[i]) else None
        nxt = toks[i + 1] if i + 1 < n and _adjacent(text, toks[i], toks[i + 1]) else None
        candidates: list[tuple[float, int, int]] = []   # (z, premier jeton, dernier jeton)

        if low in LIGS:
            # Jeton réduit à la ligature : « of fi ce », « le fi chier », « dé fi ».
            if low == "fi" and prev is not None and prev.group().lower() in FI_EXPRESSIONS:
                i += 1
                continue
            if prev is not None and nxt is not None:
                w = prev.group() + t + nxt.group()
                candidates.append((lex.z(w), i - 1, i + 1))
            if nxt is not None:
                w = t + nxt.group()
                z = lex.z(w)
                if z >= MIN_Z_PURE_FORWARD:
                    candidates.append((z, i, i + 1))
            if prev is not None:
                w = prev.group() + t
                z = lex.z(w)
                if z > lex.z(prev.group()):
                    candidates.append((z, i - 1, i))
        elif nxt is not None and low.endswith(LIGS):
            # Fragment terminé par la ligature : « infi rmière », « qualifi é ».
            w = t + nxt.group()
            z = lex.z(w)
            if z >= max(lex.z(t), lex.z(nxt.group())) - 0.5:
                candidates.append((z, i, i + 1))

        candidates = [c for c in candidates if c[0] >= MIN_Z_JOINED]
        if candidates:
            _, a, b = max(candidates)
            start, end = toks[a].start(), toks[b].end()
            joined = "".join(tok.group() for tok in toks[a:b + 1])
            if ctx.propose("ligature", text, start, end, joined):
                repl.append((start, end, joined))
            consumed = b
            i = b + 1
            continue
        i += 1
    return apply_replacements(text, repl)
