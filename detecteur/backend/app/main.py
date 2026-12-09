"""Point d'entrée FastAPI.

Lancement local (écoute sur 127.0.0.1 uniquement) :
    uvicorn app.main:app --host 127.0.0.1 --port 8000

Confidentialité : aucun texte analysé n'est journalisé ni envoyé à l'extérieur.
"""
from __future__ import annotations

import logging
import os
import threading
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
    if os.environ.get("PRELOAD_MODELS", "").strip() == "1":
        # Conteneur : charger le modèle en arrière-plan dès le démarrage, pour que
        # la première analyse n'attende pas le chargement (le port s'ouvre tout de suite).
        threading.Thread(target=_preload, name="preload-models", daemon=True).start()
    yield


def _preload() -> None:
    try:
        from .core.models import causal_lm, is_downloaded
        from .jurors.fast_detectgpt import MODEL
        if is_downloaded(MODEL):
            causal_lm(MODEL)
            log.info("Modèle %s préchargé", MODEL)
    except Exception:  # le préchargement est une optimisation : ne jamais faire tomber l'API
        log.exception("Préchargement des modèles impossible")


def _cors_origins() -> list[str]:
    """CORS_ORIGINS="https://a.example,https://b.example" ; par défaut, le serveur Vite local."""
    raw = os.environ.get("CORS_ORIGINS", "").strip()
    if raw:
        return [o.strip() for o in raw.split(",") if o.strip()]
    return ["http://localhost:5173", "http://127.0.0.1:5173"]


app = FastAPI(title="Détecteur de texte IA", version=__version__, lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins(),
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)
app.include_router(router)


@app.get("/", include_in_schema=False)
@app.get("/ping", include_in_schema=False)
def ping():
    """Sonde de vie minimale (utilisée par l'hébergeur), sans calcul."""
    return {"status": "ok"}
