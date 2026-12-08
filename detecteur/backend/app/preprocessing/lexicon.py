"""Lexique de fréquence (wordfreq, hors ligne) servant à valider les corrections.

Une correction n'est appliquée que si elle produit un mot attesté. L'échelle
Zipf va de 0 (inconnu) à ~8 (« de », « the ») ; 3 correspond à un mot courant.
"""
from __future__ import annotations

from functools import lru_cache

from wordfreq import zipf_frequency

LANGS = ("fr", "en")
OTHER_LANG_PENALTY = 1.0


@lru_cache(maxsize=200_000)
def _z(word: str, lang: str) -> float:
    return zipf_frequency(word, lang)


class Lexicon:
    """Fréquence d'un mot dans la langue du texte, l'autre langue étant pénalisée
    (un mot anglais dans un texte français reste reconnu, mais moins facilement)."""

    def __init__(self, lang: str):
        self.primary = lang if lang in LANGS else None

    def z(self, word: str) -> float:
        w = word.lower()
        if self.primary is None:
            return max(_z(w, lang) for lang in LANGS)
        other = next(lang for lang in LANGS if lang != self.primary)
        return max(_z(w, self.primary), _z(w, other) - OTHER_LANG_PENALTY)

    def known_anywhere(self, word: str) -> bool:
        w = word.lower()
        return any(_z(w, lang) > 0 for lang in LANGS)
