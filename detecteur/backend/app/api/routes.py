from __future__ import annotations

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool

from .. import __version__
from ..core.device import hardware
from ..core.settings import genre_profiles
from ..jurors.registry import jurors
from ..preprocessing.extract import ExtractionError, extract
from ..services import analyzer
from ..core.segmentation import word_count
from ..llm.base import LLMError, LLMProvider
from ..llm.registry import get_provider
from ..verification.service import GenerationFailed, generate_card
from .schemas import (AnalyzeIn, AnalyzeOut, CleanOut, ExtractOut, HealthOut, JurorInfo, TextIn,
                      VerificationIn, VerificationOut)

router = APIRouter(prefix="/api")


@router.get("/health", response_model=HealthOut)
def health():
    hw = hardware()
    return HealthOut(status="ok", version=__version__, device=hw.device, dtype=hw.dtype,
                     hardware_profile=hw.profile, ram_total_gb=hw.ram_total_gb,
                     ram_available_gb=hw.ram_available_gb, gpu_name=hw.gpu_name,
                     torch_available=hw.torch_available)


@router.get("/profiles")
def profiles():
    return genre_profiles()


@router.get("/jurors", response_model=list[JurorInfo])
def list_jurors():
    hw = hardware()
    out = []
    for jid, j in jurors().items():
        ok, reason = j.available(hw)
        out.append(JurorInfo(id=jid, name=j.name or jid, description=j.description,
                             languages=sorted(j.languages), weight=j.default_weight,
                             available=ok, reason=reason))
    return out


@router.post("/extract", response_model=ExtractOut)
async def extract_file(file: UploadFile = File(...)):
    data = await file.read()
    try:
        ex = await run_in_threadpool(extract, file.filename or "", data)
    except ExtractionError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return ExtractOut(filename=ex.filename, kind=ex.kind, pages=ex.pages, text=ex.text)


@router.post("/clean", response_model=CleanOut)
async def clean(payload: TextIn):
    result, _ = await run_in_threadpool(analyzer.run_cleaning, payload)
    return result


@router.post("/analyze", response_model=AnalyzeOut)
async def analyze(payload: AnalyzeIn):
    return await run_in_threadpool(analyzer.analyze, payload)


MIN_WORDS_CARD, MAX_WORDS_CARD = 60, 6000
MAX_FLAGGED_CHARS = 4000


def llm_provider() -> LLMProvider:
    try:
        return get_provider()
    except LLMError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.post("/verification-questions", response_model=VerificationOut)
async def verification_questions(payload: VerificationIn, provider: LLMProvider = Depends(llm_provider)):
    n = word_count(payload.text)
    if n < MIN_WORDS_CARD:
        raise HTTPException(422, f"The text is too short to build a verification card ({n} words, minimum {MIN_WORDS_CARD}).")
    if n > MAX_WORDS_CARD:
        raise HTTPException(422, f"The text is too long ({n} words, maximum {MAX_WORDS_CARD}). Submit one section at a time.")
    flagged = [p.strip() for p in (payload.flagged_paragraphs or []) if p.strip()]
    if any(len(p) > MAX_FLAGGED_CHARS for p in flagged):
        raise HTTPException(422, f"Each flagged paragraph must be under {MAX_FLAGGED_CHARS} characters.")
    try:
        return await generate_card(provider, payload.text, payload.grade_level, flagged or None, payload.language)
    except LLMError as exc:
        raise HTTPException(503, str(exc), headers={"Retry-After": "30"} if exc.retryable else None) from exc
    except GenerationFailed as exc:
        raise HTTPException(502, f"The model did not produce a valid card after retrying: {exc}") from exc


@router.get("/llm")
def llm_info():
    """Which LLM generates verification cards, and whether text leaves this machine."""
    try:
        info = get_provider().info
    except LLMError as exc:
        return {"available": False, "provider": None, "model": None, "local": None, "detail": str(exc)}
    return {"available": True, "provider": info.name, "model": info.model, "local": info.local, "detail": ""}
