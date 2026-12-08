"""Orchestrateur du nettoyage pré-analyse.

Ordre des passes (il compte) :
 1. invisibles (zero-width, bidi, trait d'union conditionnel en milieu de mot)
 2. glyphes de ligature (ﬁ → fi)
 3. homoglyphes dans les mots latins
 4. espaces (insécables, exotiques, tabulations)
 5. césures de fin de ligne
 6. retours à la ligne au milieu des paragraphes
 -- détection de langue sur le texte à ce stade --
 7. ligatures brisées (« infi rmière »)
 8. espaces manquantes (« fin.Le », « patienteLa »)
 9. mots collés (« lapatiente »)
"""
from __future__ import annotations

from dataclasses import dataclass, field

from ..core.language import LanguageGuess, detect_language
from . import hyphenation, ligatures, normalize, word_split
from .changes import Change, CleanContext
from .lexicon import Lexicon

KINDS = ("ligature", "hyphenation", "reflow", "homoglyph", "missing_space", "word_split")


@dataclass
class CleanResult:
    text: str
    language: LanguageGuess
    changes: list[Change] = field(default_factory=list)
    counters: dict[str, int] = field(default_factory=dict)


def clean_text(
    raw: str,
    *,
    language: str | None = None,
    rejected: set[str] | frozenset[str] = frozenset(),
    disabled: set[str] | frozenset[str] = frozenset(),
) -> CleanResult:
    ctx = CleanContext(rejected=set(rejected), disabled=set(disabled))

    text = normalize.strip_invisible(raw, ctx)
    text = ligatures.expand_glyphs(text, ctx)
    text = normalize.fix_homoglyphs(text, ctx)
    text = normalize.normalize_spaces(text, ctx)

    guess = detect_language(text) if language is None else LanguageGuess(language, 1.0, False)
    lex = Lexicon(guess.code)

    text = hyphenation.fix_hyphenation(text, ctx, lex)
    text = hyphenation.reflow(text, ctx)

    if language is None:
        guess = detect_language(text)
        lex = Lexicon(guess.code)

    text = ligatures.repair_broken(text, ctx, lex)
    text = word_split.fix_missing_spaces(text, ctx, lex)
    text = word_split.split_glued_words(text, ctx, lex)
    text = normalize.normalize_spaces(text, CleanContext()).strip()

    return CleanResult(text=text, language=guess, changes=ctx.changes, counters=dict(ctx.counters))
