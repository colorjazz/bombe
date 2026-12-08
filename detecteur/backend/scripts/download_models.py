"""Télécharge une fois les modèles nécessaires, dans backend/models_cache/.

    python -m scripts.download_models            # modèles du profil détecté
    python -m scripts.download_models --all      # tous les modèles connus

Ensuite, l'application fonctionne hors ligne.
"""
from __future__ import annotations

import argparse
import os
import sys

from app.core.settings import BACKEND_DIR, settings

MODELS = {
    # identifiant : (profils qui l'utilisent, taille approximative)
    "Qwen/Qwen2.5-0.5B": ({"light", "standard", "full"}, "1 Go"),
}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--all", action="store_true", help="télécharger tous les modèles connus")
    args = parser.parse_args()

    os.environ["HF_HOME"] = str(BACKEND_DIR / settings().get("models_dir", "models_cache"))
    os.environ.pop("HF_HUB_OFFLINE", None)
    from huggingface_hub import snapshot_download

    from app.core.device import hardware

    profile = hardware().profile
    for name, (profiles, size) in MODELS.items():
        if not args.all and profile not in profiles:
            continue
        print(f"-> {name} (~{size})")
        snapshot_download(name, allow_patterns=["*.json", "*.safetensors", "*.txt", "*.model"])
    print(f"Modèles disponibles dans {os.environ['HF_HOME']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
