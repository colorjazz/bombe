"""Césures de fin de ligne et retours à la ligne des PDF.

- « infir-⏎mière » → « infirmière », mais « porte-⏎monnaie » → « porte-monnaie »
  (on garde le trait d'union si la forme composée est la plus attestée) ;
- « infir- mière » (retour à la ligne déjà converti en espace) : même logique,
  plus prudente (« pré- et post-opératoire » n'est pas touché) ;
- retours à la ligne au milieu des paragraphes (texte « enroulé » du PDF)
  → espaces, en conservant les vrais changements de paragraphe et les listes.
"""
from __future__ import annotations

import re
import statistics

from .changes import CleanContext, apply_replacements
from .lexicon import Lexicon

_L = r"[^\W\d_]"
_HYPHEN_NL = re.compile(rf"({_L}+)(-|\u00ad|‐)[ ]*\n[ ]*({_L}+)")
_HYPHEN_SPACE = re.compile(rf"(?<![-\w])({_L}{{2,}})- ({_L}{{2,}})")
_LIST_ITEM = re.compile(r"^\s*(?:[-–—•▪◦*·]|\d{1,3}[.)]|[a-zA-Z][.)])\s")
_TERMINAL = tuple(".!?:…»\"”)")


def fix_hyphenation(text: str, ctx: CleanContext, lex: Lexicon) -> str:
    if not ctx.enabled("hyphenation"):
        return text
    repl = []
    for m in _HYPHEN_NL.finditer(text):
        left, mark, right = m.groups()
        joined, hyph = left + right, f"{left}-{right}"
        if mark == "\u00ad" or (lex.z(joined) >= 2.0 and lex.z(joined) >= lex.z(hyph)):
            new = joined
        else:
            new = hyph
        if ctx.propose("hyphenation", text, m.start(), m.end(), new):
            repl.append((m.start(), m.end(), new))
    text = apply_replacements(text, repl)

    repl = []
    for m in _HYPHEN_SPACE.finditer(text):
        left, right = m.groups()
        joined = left + right
        if lex.z(joined) >= 2.5 and lex.z(joined) > lex.z(right) and lex.z(joined) >= lex.z(f"{left}-{right}"):
            if ctx.propose("hyphenation", text, m.start(), m.end(), joined):
                repl.append((m.start(), m.end(), joined))
    return apply_replacements(text, repl)


def _looks_wrapped(lines: list[str]) -> tuple[bool, float]:
    """Le texte vient-il d'un PDF à lignes de largeur fixe ?"""
    content = [ln.strip() for ln in lines if ln.strip()]
    if len(content) < 3:
        return False, 0.0
    lengths = [len(ln) for ln in content]
    median = statistics.median(lengths)
    open_ended = sum(1 for ln in content if not ln.endswith(_TERMINAL)) / len(content)
    return median >= 35 and open_ended >= 0.4, median


def reflow(text: str, ctx: CleanContext) -> str:
    if not ctx.enabled("reflow"):
        return text
    lines = text.split("\n")
    wrapped, median = _looks_wrapped(lines)
    if not wrapped:
        # Texte court ou non « enroulé » : on ne recolle que les coupures évidentes,
        # en milieu de phrase avec une minuscule en début de ligne suivante.
        out = [lines[0]]
        for prev, cur in zip(lines, lines[1:]):
            p, c = prev.strip(), cur.strip()
            if p and c and c[0].islower() and not p.endswith(_TERMINAL) and not _LIST_ITEM.match(cur):
                ctx.counters["line_breaks_joined"] += 1
                out.append(" " + cur)
            else:
                out.append("\n" + cur)
        return "".join(out)
    out = [lines[0]]
    for prev, cur in zip(lines, lines[1:]):
        p, c = prev.strip(), cur.strip()
        hard_break = (
            not p or not c
            or _LIST_ITEM.match(cur)
            or (p.endswith(_TERMINAL) and len(p) < 0.8 * median)   # fin de paragraphe : ligne courte
            or (p.endswith(_TERMINAL) and c[:1].isupper() and len(c) < 0.5 * median and not c.endswith(_TERMINAL))  # titre
        )
        if hard_break:
            out.append("\n" + cur)
        else:
            ctx.counters["line_breaks_joined"] += 1
            out.append(" " + cur)
    return "".join(out)
