"""Découverte automatique des jurés présents dans app/jurors/."""
from __future__ import annotations

import importlib
import logging
import pkgutil
from functools import lru_cache

from . import base

log = logging.getLogger(__name__)
_SKIP = {"base", "registry"}


def _all_subclasses(cls):
    for sub in cls.__subclasses__():
        yield sub
        yield from _all_subclasses(sub)


@lru_cache
def jurors() -> dict[str, base.Juror]:
    package = importlib.import_module(__package__)
    for mod in pkgutil.iter_modules(package.__path__):
        if mod.name in _SKIP:
            continue
        try:
            importlib.import_module(f"{__package__}.{mod.name}")
        except Exception as exc:  # un plugin cassé ne doit pas bloquer les autres
            log.warning("Juré %s non chargé : %s", mod.name, exc)
    found = {}
    for cls in _all_subclasses(base.Juror):
        if getattr(cls, "id", "") and not getattr(cls, "__abstractmethods__", None):
            found[cls.id] = cls()
    return found
