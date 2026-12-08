"""Mots collés par le copier-coller.

- espace manquante après une ponctuation : « fin.Le » → « fin. Le »
  (sauf URL, courriel, abréviation, nombre) ;
- minuscule collée à une majuscule : « patienteLa » → « patiente La »
  (« iPhone », « eBay », « YouTube » ne sont pas touchés) ;
- mot inconnu scindable en deux mots courants : « lapatiente » → « la patiente ».
  Prudent : un mot inconnu qui revient plusieurs fois dans le texte est un vrai
  terme (jargon, nom propre) et n'est jamais scindé.
"""
from __future__ import annotations

import re
from collections import Counter

from .changes import CleanContext, apply_replacements
from .lexicon import Lexicon

_LOW = "a-zà-öø-ÿœæ"
_UP = "A-ZÀ-ÖØ-ÞŒÆ"
_PUNCT_STUCK = re.compile(rf"(?<=[{_LOW}]{{2}})([.!?;,])(?=[{_UP}][{_LOW}])")
_CAMEL = re.compile(rf"\b([{_LOW}]{{3,}})([{_UP}][{_LOW}]{{1,}})\b")
_LOWER_TOKEN = re.compile(rf"\b[{_LOW}]{{7,}}\b")
MIN_PART_Z = 3.0


def _in_url_or_email(text: str, pos: int) -> bool:
    start = text.rfind(" ", 0, pos) + 1
    end = text.find(" ", pos)
    token = text[start:end if end != -1 else len(text)]
    return any(s in token for s in ("://", "www.", "@", ".com", ".fr", ".org", ".ca"))


def fix_missing_spaces(text: str, ctx: CleanContext, lex: Lexicon) -> str:
    if not ctx.enabled("missing_space"):
        return text
    repl = []
    for m in _PUNCT_STUCK.finditer(text):
        if _in_url_or_email(text, m.start()):
            continue
        if ctx.propose("missing_space", text, m.start(), m.end(), m.group(1) + " "):
            repl.append((m.start(), m.end(), m.group(1) + " "))
    text = apply_replacements(text, repl)

    repl = []
    for m in _CAMEL.finditer(text):
        a, b = m.groups()
        if lex.z(a) >= MIN_PART_Z and lex.z(b) >= MIN_PART_Z and lex.z(a + b) < 1.0:
            new = f"{a} {b}"
            if ctx.propose("missing_space", text, m.start(), m.end(), new):
                repl.append((m.start(), m.end(), new))
    return apply_replacements(text, repl)


def split_glued_words(text: str, ctx: CleanContext, lex: Lexicon) -> str:
    if not ctx.enabled("word_split"):
        return text
    counts = Counter(m.group() for m in _LOWER_TOKEN.finditer(text))
    repl = []
    for m in _LOWER_TOKEN.finditer(text):
        tok = m.group()
        if counts[tok] > 1 or lex.known_anywhere(tok):
            continue
        best = None
        for k in range(2, len(tok) - 1):
            a, b = tok[:k], tok[k:]
            score = min(lex.z(a), lex.z(b))
            if score >= MIN_PART_Z and (best is None or score > best[0]):
                best = (score, f"{a} {b}")
        if best and ctx.propose("word_split", text, m.start(), m.end(), best[1]):
            repl.append((m.start(), m.end(), best[1]))
    return apply_replacements(text, repl)
