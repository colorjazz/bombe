"""Contrat JSON de l'API (Pydantic). Le frontend en génère ses types via /openapi.json."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

Genre = Literal["general", "academic", "l2"]
Verdict = Literal["human", "uncertain", "likely_ai", "high_confidence_ai", "insufficient_text", "unavailable"]
Confidence = Literal["none", "low", "medium", "high"]
MAX_CHARS = 200_000


class CleanOptions(BaseModel):
    rejected_changes: list[str] = Field(default_factory=list, description="Identifiants de corrections refusées")
    disabled_rules: list[str] = Field(default_factory=list, description="Types de corrections désactivés")
    skip_cleaning: bool = False


class TextIn(CleanOptions):
    text: str = Field(..., min_length=1, max_length=MAX_CHARS)
    language: Literal["fr", "en"] | None = Field(None, description="Forcer la langue (sinon détection auto)")


class AnalyzeIn(TextIn):
    genre_profile: Genre = "general"


class FindingOut(BaseModel):
    kind: str
    char: str
    name: str
    offset: int
    context: str


class ForensicsOut(BaseModel):
    zero_width: int
    bidi: int
    soft_hyphen: int
    homoglyphs: int
    unusual_spaces: int
    abnormal_nbsp: int
    legit_nbsp: int
    suspicious: bool
    details: list[FindingOut]
    notes: list[str]


class ChangeOut(BaseModel):
    id: str
    kind: str
    before: str
    after: str
    context_before: str
    context_after: str
    applied: bool


class LanguageOut(BaseModel):
    code: Literal["fr", "en", "unknown"]
    confidence: float
    mixed: bool


class CleanOut(BaseModel):
    original_text: str
    cleaned_text: str
    language: LanguageOut
    changes: list[ChangeOut]
    counters: dict[str, int]
    forensics: ForensicsOut


class SegmentOut(BaseModel):
    start: int
    end: int
    level: Literal["sentence", "paragraph"]
    score: float


class JurorOut(BaseModel):
    id: str
    name: str
    status: Literal["ok", "skipped", "unavailable", "error"]
    raw_score: float | None
    calibrated: float | None
    weight: float
    explanation: str
    elapsed_ms: int
    calibration: str = Field(..., description="corpus:<fichier> | provisional | none")
    details: dict = Field(default_factory=dict)


class AnalyzeOut(BaseModel):
    overall_score: float | None
    verdict: Verdict
    confidence: Confidence
    jury_spread: float | None = Field(None, description="Écart-type des votes calibrés")
    language: LanguageOut
    genre_profile: Genre
    word_count: int
    caveats: list[str]
    forensics: ForensicsOut
    cleaning: CleanOut
    jurors: list[JurorOut]
    heatmap: list[SegmentOut]
    analyzed_text: str = Field(..., description="Texte nettoyé : les offsets de la heatmap s'y rapportent")


class ExtractOut(BaseModel):
    filename: str
    kind: str
    pages: int | None
    text: str


class JurorInfo(BaseModel):
    id: str
    name: str
    description: str
    languages: list[str]
    weight: float
    available: bool
    reason: str


class HealthOut(BaseModel):
    status: str
    version: str
    device: str
    dtype: str
    hardware_profile: str
    ram_total_gb: float
    ram_available_gb: float
    gpu_name: str | None
    torch_available: bool


# --- Carte de vérification orale (« 2 minutes ») ---------------------------------

GradeLevel = Literal["Secondary 1-2", "Secondary 3-4", "Secondary 5", "CEGEP / College"]
Category = Literal["vocabulary", "paraphrase", "process", "transfer"]


class VerificationIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=MAX_CHARS, description="The student's submitted text")
    grade_level: GradeLevel
    flagged_paragraphs: list[str] | None = Field(
        None, max_length=5, description="Highest-scoring paragraphs from the detector, to prioritise")
    language: Literal["fr", "en"] | None = Field(None, description="Force the card language (default: detected)")


class VerificationQuestion(BaseModel):
    category: Category
    quoted_excerpt: str = Field(..., description="Exact passage of the student text")
    excerpt_start: int | None = Field(None, description="Character offset in the submitted text")
    excerpt_end: int | None = None
    excerpt_found: bool = Field(..., description="False if the quote could not be matched to the text")
    question: str
    expected_cues: str
    warning_signs: str


class VerificationOut(BaseModel):
    language: Literal["fr", "en"]
    fairness_note: str
    questions: list[VerificationQuestion] = Field(..., min_length=4, max_length=4)
    grade_level: GradeLevel
    word_count: int
    provider: str
    model: str
    data_left_machine: bool = Field(..., description="True if a cloud LLM processed the text")
    warnings: list[str]
