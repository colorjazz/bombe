"""Pré-vérification forensique instantanée, sur le texte BRUT (avant nettoyage).

Détecte :
- caractères invisibles (zero-width, contrôles bidi, autres caractères de format) ;
- homoglyphes : lettres cyrilliques/grecques glissées dans des mots latins,
  latin pleine chasse, alphanumériques mathématiques ;
- espaces inhabituels, et espaces insécables placés hors de leurs usages normaux.

Important : en typographie française, l'espace insécable (U+00A0) et l'espace
fine insécable (U+202F) sont NORMALES devant ; : ! ? » % et les unités, après «,
et dans les nombres (« 10 000 »). Elles ne sont pas signalées.

Ces indices ne prouvent pas une génération par IA : Word, les PDF et certains
outils de mise en forme en produisent aussi. Ils signalent une manipulation
possible du texte (filigrane invisible, contournement de détecteur).
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field

ZERO_WIDTH = {
    "\u200b": "ZERO WIDTH SPACE",
    "\u200c": "ZERO WIDTH NON-JOINER",
    "\u200d": "ZERO WIDTH JOINER",
    "⁠": "WORD JOINER",
    "\ufeff": "ZERO WIDTH NO-BREAK SPACE (BOM)",
    "᠎": "MONGOLIAN VOWEL SEPARATOR",
    "⁡": "FUNCTION APPLICATION",
    "⁢": "INVISIBLE TIMES",
    "⁣": "INVISIBLE SEPARATOR",
    "⁤": "INVISIBLE PLUS",
}
BIDI = {chr(c) for c in [*range(0x202A, 0x202F), *range(0x2066, 0x206A), 0x200E, 0x200F, 0x061C]}
SOFT_HYPHEN = "\u00ad"
NBSP = {"\u00a0", "\u202f"}
UNUSUAL_SPACES = {chr(c) for c in [*range(0x2000, 0x200B), 0x205F, 0x3000, 0x1680]}

# Contextes légitimes d'une espace insécable.
_NBSP_BEFORE_OK = set(";:!?»%€$£‰)]") | {" "}
_NBSP_AFTER_OK = set("«([")
_UNITS = re.compile(r"(?:k?m|cm|mm|kg|g|mg|l|ml|h|min|s|°C?|Go|Mo|Ko|GB|MB|KB|ans?|€|\$|%)\b")
_TITLES = {"m.", "mme", "mme.", "dr", "dr.", "pr", "pr.", "mr.", "mrs.", "ms.", "p.", "n°", "no", "art."}

_WORD = re.compile(r"\w+", re.UNICODE)
_CONFUSABLE_SCRIPTS = ("CYRILLIC", "GREEK", "ARMENIAN", "CHEROKEE")


@dataclass
class Finding:
    kind: str          # zero_width | bidi | soft_hyphen | homoglyph | unusual_space | abnormal_nbsp
    char: str          # point de code, ex. "U+200B"
    name: str
    offset: int        # position dans le texte brut
    context: str       # extrait lisible, invisibles rendus visibles


@dataclass
class ForensicsReport:
    zero_width: int = 0
    bidi: int = 0
    soft_hyphen: int = 0
    homoglyphs: int = 0
    unusual_spaces: int = 0
    abnormal_nbsp: int = 0
    legit_nbsp: int = 0
    suspicious: bool = False
    details: list[Finding] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


def _cp(ch: str) -> str:
    return f"U+{ord(ch):04X}"


def _visible(text: str) -> str:
    out = []
    for ch in text:
        if ch in ZERO_WIDTH or ch in BIDI or ch == SOFT_HYPHEN:
            out.append(f"⟨{_cp(ch)}⟩")
        elif ch in NBSP or ch in UNUSUAL_SPACES:
            out.append("⍽")
        elif ch == "\n":
            out.append("⏎")
        else:
            out.append(ch)
    return "".join(out)


def _context(text: str, i: int, radius: int = 18) -> str:
    return _visible(text[max(0, i - radius): i + radius + 1])


def _is_emoji_neighbour(text: str, i: int) -> bool:
    """Un ZWJ entre deux emojis est légitime (séquences d'emojis composés)."""
    neighbours = [text[j] for j in (i - 1, i + 1) if 0 <= j < len(text)]
    return any(unicodedata.category(c) == "So" or ord(c) >= 0x1F000 for c in neighbours)


def _nbsp_is_legit(text: str, i: int) -> bool:
    prev = text[i - 1] if i > 0 else ""
    nxt = text[i + 1] if i + 1 < len(text) else ""
    if nxt in _NBSP_BEFORE_OK or prev in _NBSP_AFTER_OK:
        return True
    if prev.isdigit() and nxt.isdigit():                     # 10 000
        return True
    if prev.isdigit() and _UNITS.match(text, i + 1):         # 5 km, 30 %
        return True
    if nxt in "—–":                                          # incise
        return True
    if prev in "—–":
        return True
    word_before = text[:i].rsplit(None, 1)[-1].lower() if text[:i].strip() else ""
    return word_before in _TITLES                            # M. Dupont, n° 5


def _homoglyph_script(ch: str) -> str | None:
    cp = ord(ch)
    if 0xFF21 <= cp <= 0xFF5A:
        return "FULLWIDTH LATIN"
    if 0x1D400 <= cp <= 0x1D7FF:
        return "MATHEMATICAL ALPHANUMERIC"
    name = unicodedata.name(ch, "")
    for script in _CONFUSABLE_SCRIPTS:
        if name.startswith(script):
            return script
    return None


def analyze_forensics(text: str) -> ForensicsReport:
    rep = ForensicsReport()

    for i, ch in enumerate(text):
        if ch in ZERO_WIDTH:
            if ch == "\u200d" and _is_emoji_neighbour(text, i):
                continue
            if ch == "\ufeff" and i == 0:          # BOM en tête de fichier : banal
                continue
            rep.zero_width += 1
            rep.details.append(Finding("zero_width", _cp(ch), ZERO_WIDTH[ch], i, _context(text, i)))
        elif ch in BIDI:
            rep.bidi += 1
            rep.details.append(Finding("bidi", _cp(ch), unicodedata.name(ch, "BIDI CONTROL"), i, _context(text, i)))
        elif ch == SOFT_HYPHEN:
            rep.soft_hyphen += 1
        elif ch in UNUSUAL_SPACES:
            rep.unusual_spaces += 1
            rep.details.append(Finding("unusual_space", _cp(ch), unicodedata.name(ch, "SPACE"), i, _context(text, i)))
        elif ch in NBSP:
            if _nbsp_is_legit(text, i):
                rep.legit_nbsp += 1
            else:
                rep.abnormal_nbsp += 1
                rep.details.append(Finding("abnormal_nbsp", _cp(ch), unicodedata.name(ch), i, _context(text, i)))

    # Homoglyphes : uniquement dans des mots qui contiennent AUSSI des lettres latines.
    # Un mot entièrement en grec ou en cyrillique (citation, formule) n'est pas suspect.
    for m in _WORD.finditer(text):
        token = m.group()
        has_latin = any("LATIN" in unicodedata.name(c, "") for c in token)
        foreign = [(k, c) for k, c in enumerate(token) if _homoglyph_script(c)]
        fullwidth_only = foreign and all(_homoglyph_script(c) in ("FULLWIDTH LATIN", "MATHEMATICAL ALPHANUMERIC") for _, c in foreign)
        if foreign and (has_latin or fullwidth_only):
            for k, c in foreign:
                rep.homoglyphs += 1
                pos = m.start() + k
                rep.details.append(Finding("homoglyph", _cp(c), unicodedata.name(c, "?"), pos, _context(text, pos)))

    rep.details.sort(key=lambda f: f.offset)
    rep.suspicious = bool(rep.zero_width or rep.bidi or rep.homoglyphs or rep.unusual_spaces > 2 or rep.abnormal_nbsp > 3)

    if rep.soft_hyphen:
        rep.notes.append(f"{rep.soft_hyphen} trait(s) d'union conditionnel(s) : fréquent dans les copier-coller de PDF ou de Word, non suspect.")
    if rep.legit_nbsp:
        rep.notes.append(f"{rep.legit_nbsp} espace(s) insécable(s) conforme(s) à la typographie, non signalée(s).")
    if rep.suspicious:
        rep.notes.append("Caractères inhabituels détectés : signe possible de manipulation du texte (filigrane invisible, "
                         "contournement de détecteur). Ce n'est pas, à lui seul, une preuve de génération par IA.")
    return rep
