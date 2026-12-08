"""Locate a model-quoted excerpt in the student's text.

Models sometimes "fix" a quote (straight vs curly apostrophe, a corrected typo,
different spacing). We accept the quote only if it can be mapped back to a real
passage of the text, and we then return that real passage, verbatim, with its
character offsets.
"""
from __future__ import annotations

import difflib
import re
from dataclasses import dataclass

_TRANSLATE = str.maketrans({"’": "'", "‘": "'", "“": '"', "”": '"', "«": '"', "»": '"',
                            " ": " ", " ": " ", "–": "-", "—": "-"})
_WORD = re.compile(r"\S+")
FUZZY_MIN_RATIO = 0.85


@dataclass
class Match:
    start: int
    end: int
    exact: bool


def _normalize_with_map(text: str) -> tuple[str, list[int]]:
    """Normalized text (punctuation unified, whitespace collapsed) + map to original offsets."""
    out, idx, prev_space = [], [], False
    for i, ch in enumerate(text.translate(_TRANSLATE)):
        if ch.isspace():
            if prev_space:
                continue
            ch, prev_space = " ", True
        else:
            prev_space = False
        out.append(ch)
        idx.append(i)
    return "".join(out), idx


def _strip_quote(q: str) -> str:
    return q.strip().strip("\"'«»“”‘’ ").replace("…", "").strip()


def locate(text: str, quote: str) -> Match | None:
    quote = _strip_quote(quote)
    if not quote:
        return None
    pos = text.find(quote)
    if pos != -1:
        return Match(pos, pos + len(quote), exact=True)

    norm_text, idx = _normalize_with_map(text)
    norm_quote, _ = _normalize_with_map(quote)
    norm_quote = norm_quote.strip()
    for haystack, needle in ((norm_text, norm_quote), (norm_text.lower(), norm_quote.lower())):
        pos = haystack.find(needle)
        if pos != -1:
            return Match(idx[pos], idx[pos + len(needle) - 1] + 1, exact=False)

    # Fuzzy: best window of the same number of words.
    words = list(_WORD.finditer(norm_text))
    k = len(norm_quote.split())
    if k == 0 or len(words) < k:
        return None
    best, best_ratio = None, 0.0
    target = norm_quote.lower()
    matcher = difflib.SequenceMatcher(autojunk=False)
    matcher.set_seq2(target)
    for size in {k - 1, k, k + 1} - {0}:
        for i in range(0, len(words) - size + 1):
            a, b = words[i].start(), words[i + size - 1].end()
            matcher.set_seq1(norm_text[a:b].lower())
            if matcher.real_quick_ratio() < best_ratio or matcher.quick_ratio() < best_ratio:
                continue
            r = matcher.ratio()
            if r > best_ratio:
                best_ratio, best = r, (a, b)
    if best and best_ratio >= FUZZY_MIN_RATIO:
        a, b = best
        return Match(idx[a], idx[b - 1] + 1, exact=False)
    return None
