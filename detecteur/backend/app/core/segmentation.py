"""Découpage en paragraphes et en phrases, avec offsets de caractères.

Volontairement sans dépendance lourde : les offsets servent à la heatmap,
qui surligne le texte nettoyé affiché par le frontend.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

# Abréviations courantes qui ne terminent pas une phrase.
_ABBREV = {
    "m", "mme", "mmes", "mlle", "dr", "pr", "st", "ste", "etc", "cf", "p", "pp", "vol", "fig",
    "env", "av", "apr", "j.-c", "mr", "mrs", "ms", "prof", "vs", "e.g", "i.e", "no", "art",
    "chap", "éd", "ed", "al", "inc", "ltd", "jr", "sr",
}
_SENT_END = re.compile(r"[.!?…]+[»\"')\]]*\s+")
_WORD = re.compile(r"[^\W\d_]+(?:['’-][^\W\d_]+)*|\d+(?:[.,]\d+)*", re.UNICODE)


@dataclass(frozen=True)
class Span:
    start: int
    end: int
    text: str


def words(text: str) -> list[str]:
    return _WORD.findall(text)


def word_count(text: str) -> int:
    return len(words(text))


def paragraphs(text: str) -> list[Span]:
    spans, pos = [], 0
    for block in re.split(r"(\n\s*\n)", text):
        if block.strip() and not re.fullmatch(r"\n\s*\n", block):
            lead = len(block) - len(block.lstrip())
            body = block.strip()
            spans.append(Span(pos + lead, pos + lead + len(body), body))
        pos += len(block)
    return spans


def sentences(text: str) -> list[Span]:
    spans: list[Span] = []
    for para in paragraphs(text):
        start = 0
        body = para.text
        for m in _SENT_END.finditer(body):
            before = body[start:m.start()]
            last = before.rsplit(None, 1)[-1].lower().rstrip(".") if before.strip() else ""
            # « M. Dupont », « etc. et », initiales « J. »
            if last in _ABBREV or (len(last) == 1 and last.isalpha()):
                continue
            nxt = body[m.end():m.end() + 1]
            if nxt and nxt.islower():
                continue
            seg = body[start:m.end()].strip()
            if seg:
                s = para.start + start + (len(body[start:m.end()]) - len(body[start:m.end()].lstrip()))
                spans.append(Span(s, s + len(seg), seg))
            start = m.end()
        tail = body[start:].strip()
        if tail:
            s = para.start + start + (len(body[start:]) - len(body[start:].lstrip()))
            spans.append(Span(s, s + len(tail), tail))
    return spans
