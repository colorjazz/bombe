"""Chargement unique et partagé des modèles Hugging Face.

Les modèles sont stockés dans backend/<models_dir> (téléchargés une fois par
scripts/download_models.py), puis chargés hors ligne.
"""
from __future__ import annotations

import os
import threading
from functools import lru_cache

from .device import hardware
from .settings import BACKEND_DIR, settings

_lock = threading.Lock()


def configure_hf_env() -> None:
    os.environ.setdefault("HF_HOME", str(BACKEND_DIR / settings().get("models_dir", "models_cache")))
    if settings().get("offline", True):
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
        os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")


configure_hf_env()


@lru_cache(maxsize=4)
def causal_lm(name: str):
    """Renvoie (tokenizer, modèle) en mode évaluation sur le device détecté."""
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    hw = hardware()
    with _lock:
        tok = AutoTokenizer.from_pretrained(name)
        model = AutoModelForCausalLM.from_pretrained(name, dtype=getattr(torch, hw.dtype))
        model.to(hw.device).eval()
    return tok, model


def is_downloaded(name: str) -> bool:
    try:
        from huggingface_hub import try_to_load_from_cache
    except ImportError:
        return False
    path = try_to_load_from_cache(name, "config.json")
    return isinstance(path, str)
