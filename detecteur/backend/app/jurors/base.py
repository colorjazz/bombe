"""Contrat des jurés (plugins). Ajouter un juré = déposer un module dans app/jurors/
qui définit une sous-classe de Juror avec un `id`."""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field

from ..core.device import HardwareInfo
from ..core.segmentation import Span


@dataclass
class Document:
    text: str                 # texte nettoyé
    language: str             # "fr" | "en" | "unknown"
    genre: str                # "general" | "academic" | "l2"
    word_count: int
    sentences: list[Span]
    paragraphs: list[Span]


@dataclass
class SegmentScore:
    start: int
    end: int
    level: str                # "sentence" | "paragraph"
    score: float              # 0-100, calibré


@dataclass
class JurorVote:
    juror_id: str
    status: str               # ok | skipped | unavailable | error
    raw_score: float | None = None
    calibrated: float | None = None   # percentile humain, 0-100
    weight: float = 0.0
    explanation: str = ""
    segments: list[SegmentScore] = field(default_factory=list)
    elapsed_ms: int = 0
    calibration: str = "none"         # "corpus:<fichier>" | "provisional" | "none"
    details: dict = field(default_factory=dict)   # indicateurs bruts affichés par l'interface


class Juror(ABC):
    id: str = ""
    name: str = ""
    description: str = ""
    languages: frozenset[str] = frozenset({"fr", "en"})
    default_weight: float = 1.0
    min_words: int = 80
    # Profils matériels où ce juré est actif.
    profiles: frozenset[str] = frozenset({"light", "standard", "full"})
    ram_mb: int = 0

    def available(self, hw: HardwareInfo) -> tuple[bool, str]:
        if hw.profile not in self.profiles:
            return False, f"désactivé dans le profil matériel « {hw.profile} »"
        return True, ""

    def supports(self, language: str) -> bool:
        return language in self.languages

    @abstractmethod
    def analyze(self, doc: Document) -> JurorVote: ...
