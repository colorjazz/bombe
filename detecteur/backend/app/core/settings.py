"""Chargement de la configuration YAML (config/settings.yaml, config/genre_profiles.yaml)."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml

BACKEND_DIR = Path(__file__).resolve().parents[2]
CONFIG_DIR = BACKEND_DIR / "config"
CALIBRATION_DIR = BACKEND_DIR / "calibration"


def _load(name: str) -> dict[str, Any]:
    with open(CONFIG_DIR / name, encoding="utf-8") as fh:
        return yaml.safe_load(fh) or {}


@lru_cache
def settings() -> dict[str, Any]:
    return _load("settings.yaml")


@lru_cache
def genre_profiles() -> dict[str, Any]:
    return _load("genre_profiles.yaml")["profiles"]
