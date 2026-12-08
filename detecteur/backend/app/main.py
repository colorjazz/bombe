"""Point d'entrée FastAPI.

Lancement local (écoute sur 127.0.0.1 uniquement) :
    uvicorn app.main:app --host 127.0.0.1 --port 8000

Confidentialité : aucun texte analysé n'est journalisé ni envoyé à l'extérieur.
"""
from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import __version__
from .api.routes import router
from .core.device import hardware
from .core.settings import settings
from .jurors.registry import jurors

log = logging.getLogger("detecteur")


@asynccontextmanager
async def lifespan(_: FastAPI):
    if settings().get("offline", True):
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
        os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    hw = hardware()
    log.info("Matériel : %s (%s), profil %s, RAM dispo %.1f Go", hw.device, hw.dtype, hw.profile, hw.ram_available_gb)
    log.info("Jurés chargés : %s", ", ".join(jurors()) or "aucun")
    yield


app = FastAPI(title="Détecteur de texte IA", version=__version__, lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)
app.include_router(router)
