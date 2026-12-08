from __future__ import annotations

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool

from .. import __version__
from ..core.device import hardware
from ..core.settings import genre_profiles
from ..jurors.registry import jurors
from ..preprocessing.extract import ExtractionError, extract
from ..services import analyzer
from .schemas import AnalyzeIn, AnalyzeOut, CleanOut, ExtractOut, HealthOut, JurorInfo, TextIn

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
