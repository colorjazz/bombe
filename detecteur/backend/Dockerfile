# Image du backend pour Cloudflare Containers (ou tout hôte Docker).
#
#   docker build -t detecteur-api .
#   docker run --rm -p 8080:8080 detecteur-api
#
# Le modèle (Qwen2.5-0.5B, ~1 Go) est téléchargé PENDANT la construction et intégré
# à l'image : au démarrage, l'API fonctionne entièrement hors ligne.
# Cloudflare exécute des images linux/amd64 (wrangler construit pour cette plateforme).
# BASE_IMAGE permet un miroir si Docker Hub limite les téléchargements :
#   docker build --build-arg BASE_IMAGE=mirror.gcr.io/library/python:3.12-slim .
ARG BASE_IMAGE=python:3.12-slim
FROM ${BASE_IMAGE}

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# 1. PyTorch CPU seul (≈ 200 Mo au lieu de plusieurs Go pour la version CUDA)
RUN pip install --index-url https://download.pytorch.org/whl/cpu "torch>=2.2"

# 2. Dépendances de l'application (couche réutilisée tant que pyproject.toml ne change pas)
COPY pyproject.toml ./
RUN python - <<'PY' > /tmp/requirements.txt
import tomllib
p = tomllib.load(open("pyproject.toml", "rb"))["project"]
deps = p["dependencies"] + [d for d in p["optional-dependencies"]["ml"] if not d.startswith("torch")]
print("\n".join(deps))
PY
RUN pip install -r /tmp/requirements.txt

# 3. Code, configuration, calibration
COPY app ./app
COPY config ./config
COPY calibration ./calibration
COPY scripts ./scripts

# 4. Modèle intégré à l'image (seule étape qui a besoin de Hugging Face)
RUN HF_HUB_DISABLE_XET=1 python -m scripts.download_models --all && rm -rf models_cache/xet models_cache/hub/.locks

# 5. Exécution sans privilèges, hors ligne. Les fichiers restent à root, en lecture
#    seule pour l'application (pas de chown -R : il dupliquerait le modèle dans une couche).
RUN useradd --create-home --uid 10001 app
USER app
ENV HF_HOME=/app/models_cache \
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1 \
    PRELOAD_MODELS=1 \
    LLM_PROVIDER=none

EXPOSE 8080
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080", "--workers", "1", "--no-server-header"]
