"""Détection du matériel : device (CUDA / MPS / CPU), dtype et profil de charge.

torch est importé paresseusement : le socle (nettoyage, forensique, stylométrie)
fonctionne sans lui.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache

import psutil

from .settings import settings

# RAM (Go) nécessaire par profil, socle compris (cf. README, section RAM).
PROFILE_RAM_GB = {"light": 4, "standard": 8, "full": 16}


@dataclass(frozen=True)
class HardwareInfo:
    device: str            # "cuda" | "mps" | "cpu"
    dtype: str             # "float16" | "bfloat16" | "float32"
    profile: str           # "light" | "standard" | "full"
    ram_total_gb: float
    ram_available_gb: float
    gpu_name: str | None
    gpu_vram_gb: float | None
    cpu_threads: int
    torch_available: bool


def _torch():
    try:
        import torch  # noqa: WPS433
        return torch
    except ImportError:
        return None


def _pick_device(requested: str, torch) -> tuple[str, str | None, float | None]:
    if torch is None:
        return "cpu", None, None
    if requested in ("auto", "cuda") and torch.cuda.is_available():
        props = torch.cuda.get_device_properties(0)
        return "cuda", props.name, round(props.total_memory / 1024**3, 1)
    if requested in ("auto", "mps") and getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        return "mps", "Apple Silicon (MPS)", None
    return "cpu", None, None


def _pick_profile(requested: str, device: str, ram_avail: float, vram: float | None) -> str:
    if requested in PROFILE_RAM_GB:
        return requested
    if device == "cuda" and (vram or 0) >= 8:
        return "full"
    if ram_avail >= PROFILE_RAM_GB["full"]:
        return "full"
    if ram_avail >= PROFILE_RAM_GB["standard"]:
        return "standard"
    return "light"


@lru_cache
def hardware() -> HardwareInfo:
    cfg = settings()
    torch = _torch()
    device, gpu_name, vram = _pick_device(cfg.get("device", "auto"), torch)
    mem = psutil.virtual_memory()
    ram_total, ram_avail = mem.total / 1024**3, mem.available / 1024**3
    profile = _pick_profile(cfg.get("hardware_profile", "auto"), device, ram_avail, vram)

    if device == "cuda":
        dtype = "float16"
    elif device == "cpu" and torch is not None and profile == "light":
        # bf16 divise la RAM par deux, au prix d'un peu de précision et de vitesse
        # sur les CPU sans instructions bf16 : réservé au profil léger.
        dtype = "bfloat16"
    else:
        dtype = "float32"

    threads = max(1, (os.cpu_count() or 2) - 1)
    if torch is not None and device == "cpu":
        torch.set_num_threads(threads)

    return HardwareInfo(
        device=device, dtype=dtype, profile=profile,
        ram_total_gb=round(ram_total, 1), ram_available_gb=round(ram_avail, 1),
        gpu_name=gpu_name, gpu_vram_gb=vram, cpu_threads=threads,
        torch_available=torch is not None,
    )
