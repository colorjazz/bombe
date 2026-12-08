"""Normalisation Unicode avant analyse : invisibles, homoglyphes, espaces.

Ces corrections ne sont pas annulables une à une (elles sont comptées) : elles
retirent des caractères qui fausseraient la tokenisation des modèles. Le rapport
forensique, calculé AVANT, en garde la trace détaillée.
"""
from __future__ import annotations

import re
import unicodedata

from .changes import CleanContext, apply_replacements
from .forensics import BIDI, NBSP, SOFT_HYPHEN, UNUSUAL_SPACES, ZERO_WIDTH, _homoglyph_script

# Confusables courants cyrillique/grec → latin.
HOMOGLYPH_MAP = {
    # cyrillique
    "а": "a", "в": "b", "е": "e", "ё": "ë", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x", "і": "i",
    "ї": "ï", "ј": "j", "ѕ": "s", "һ": "h", "ԁ": "d", "ԛ": "q", "ԝ": "w", "ɡ": "g",
    "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C",
    "Т": "T", "Х": "X", "У": "Y", "І": "I", "Ј": "J", "Ѕ": "S",
    # grec
    "ο": "o", "α": "a", "ν": "v", "ρ": "p", "ι": "i", "κ": "k", "τ": "t", "υ": "u",
    "Α": "A", "Β": "B", "Ε": "E", "Ζ": "Z", "Η": "H", "Ι": "I", "Κ": "K", "Μ": "M",
    "Ν": "N", "Ο": "O", "Ρ": "P", "Τ": "T", "Υ": "Y", "Χ": "X",
}
_WORD = re.compile(r"\w+", re.UNICODE)
_SOFT_HYPHEN_MIDWORD = re.compile(f"{SOFT_HYPHEN}(?![ \\t]*\\n)")


def strip_invisible(text: str, ctx: CleanContext) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    out = []
    for i, ch in enumerate(text):
        if ch in ZERO_WIDTH or ch in BIDI:
            if ch == "\u200d" and 0 < i < len(text) - 1 and unicodedata.category(text[i - 1]) == "So":
                out.append(ch)          # séquence d'emoji
                continue
            ctx.counters["invisible_removed"] += 1
            continue
        out.append(ch)
    text = "".join(out)
    # Trait d'union conditionnel en milieu de ligne : simplement retiré.
    # En fin de ligne, il est traité par la passe de césure.
    text, n = _SOFT_HYPHEN_MIDWORD.subn("", text)
    if n:
        ctx.counters["soft_hyphens_removed"] += n
    return text


def fix_homoglyphs(text: str, ctx: CleanContext) -> str:
    if not ctx.enabled("homoglyph"):
        return text
    repl = []
    for m in _WORD.finditer(text):
        tok = m.group()
        if not any(_homoglyph_script(c) for c in tok):
            continue
        has_latin = any("LATIN" in unicodedata.name(c, "") for c in tok)
        fixed = []
        for c in tok:
            script = _homoglyph_script(c)
            if script in ("FULLWIDTH LATIN", "MATHEMATICAL ALPHANUMERIC"):
                fixed.append(unicodedata.normalize("NFKC", c))
            elif script and has_latin and c in HOMOGLYPH_MAP:
                fixed.append(HOMOGLYPH_MAP[c])
            else:
                fixed.append(c)
        new = "".join(fixed)
        if new != tok and ctx.propose("homoglyph", text, m.start(), m.end(), new):
            repl.append((m.start(), m.end(), new))
    return apply_replacements(text, repl)


def normalize_spaces(text: str, ctx: CleanContext) -> str:
    out = []
    for ch in text:
        if ch in NBSP or ch in UNUSUAL_SPACES or ch == "\t":
            ctx.counters["spaces_normalized"] += 1
            out.append(" ")
        else:
            out.append(ch)
    text = "".join(out)
    text = re.sub(r"[ ]{2,}", " ", text)
    text = re.sub(r"[ ]+\n", "\n", text)
    text = re.sub(r"\n[ ]+", "\n", text)
    return text
