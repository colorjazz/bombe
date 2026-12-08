"""Prépare les corpus publics de calibration et d'évaluation (licence CC-BY-SA 4.0).

Sources (à télécharger dans backend/corpus_cache/, cf. README) :
- almanach/hc3_french_ood (Antoun et al., Inria ALMAnaCH, 2023) :
    humain  : FAQ françaises de sites web (faq_fr_gouv, faq_fr_random), collectées en 2020-2021 ;
    IA      : réponses ChatGPT natives en français (hc3_fr_chatgpt), réponses BingGPT (qa_binggpt) ;
    adverse : réponses HUMAINES rédigées dans le style d'un chatbot (qa_binglikehuman).
- Hello-SimpleAI/HC3 (Guo et al., 2023) : réponses humaines (Reddit ELI5, Wikipédia,
  finance, médecine, questions ouvertes) et réponses ChatGPT, en anglais.

Les textes de moins de 80 mots sont écartés, comme dans l'application.

    python -m scripts.prepare_public_corpora
"""
from __future__ import annotations

import json
import random
import re
import sys
from collections import defaultdict
from pathlib import Path

from app.core.settings import BACKEND_DIR

SRC = BACKEND_DIR / "corpus_cache"
OUT = SRC / "prepared"
MIN_WORDS, MAX_WORDS = 80, 600
SEED = 13


def _jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.open(encoding="utf-8") if line.strip()]


def _ok_length(text: str) -> bool:
    return MIN_WORDS <= len(text.split()) <= MAX_WORDS


def _properly_cased(text: str) -> bool:
    """Écarte les textes passés en minuscules (une partie des FAQ MQA l'est)."""
    starts = re.findall(r"(?:^|[.!?]\s+)(\w)", text)
    return bool(starts) and text.lstrip()[0].isupper() and sum(c.isupper() for c in starts) / len(starts) >= 0.8


_CITES = re.compile(r"[¹²³⁰-⁹]+|\[\^?\d+\^?\]")


def _strip_citations(text: str) -> str:
    return re.sub(r"[ ]{2,}", " ", _CITES.sub("", text)).strip()


def _detok_en(text: str) -> str:
    """HC3 anglais : les réponses humaines sont tokenisées (« do n't », « word , »)."""
    t = re.sub(r" (n't|'s|'re|'ve|'ll|'d|'m)\b", r"\1", text)
    t = re.sub(r" ([.,!?;:%)\]])", r"\1", t)
    t = re.sub(r"([(\[$]) ", r"\1", t)
    t = re.sub(r'" ([^"]*?) "', r'"\1"', t)
    t = re.sub(r" - ", "-", t)
    t = re.sub(r"\s{2,}", " ", t)
    return t.strip()


def _write(name: str, rows: list[dict]) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    with open(OUT / f"{name}.jsonl", "w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")
    by_src = defaultdict(int)
    for r in rows:
        by_src[r["source"]] += 1
    print(f"{name:14} {len(rows):5} textes  {dict(by_src)}")


def french(rng: random.Random) -> None:
    d = SRC / "fr" / "data"
    human = []
    for sub in ("faq_fr_gouv", "faq_fr_random"):
        for r in _jsonl(d / f"{sub}.jsonl"):
            t = r["answer"].strip()
            if _ok_length(t) and _properly_cased(t):
                human.append({"text": t, "source": sub})
    ai = []
    chatgpt = [r for r in _jsonl(d / "hc3_fr_chatgpt" / "test_qa_examples_chatgpt.jsonl") if _ok_length(r["answer"])]
    for r in rng.sample(chatgpt, min(250, len(chatgpt))):
        ai.append({"text": r["answer"].strip(), "source": "chatgpt_fr"})
    for r in _jsonl(d / "qa_binggpt.jsonl"):
        t = _strip_citations(r["answer"])
        if _ok_length(t):
            ai.append({"text": t, "source": "binggpt_fr"})
    adv = [{"text": r["answer"].strip(), "source": "human_chatbot_style"}
           for r in _jsonl(d / "qa_binglikehuman.jsonl") if _ok_length(r["answer"])]
    _write("fr_human", human)
    _write("fr_ai", ai)
    _write("fr_adv_human", adv)


def english(rng: random.Random, per_source_h: int = 80, per_source_ai: int = 60) -> None:
    rows = _jsonl(SRC / "en_all.jsonl")
    h_by, a_by = defaultdict(list), defaultdict(list)
    for r in rows:
        for t in r["human_answers"]:
            t = _detok_en(t)
            if _ok_length(t):
                h_by[r["source"]].append(t)
        for t in r["chatgpt_answers"]:
            t = t.strip()
            if _ok_length(t):
                a_by[r["source"]].append(t)
    human, ai = [], []
    for src in sorted(h_by):
        human += [{"text": t, "source": src} for t in rng.sample(h_by[src], min(per_source_h, len(h_by[src])))]
    for src in sorted(a_by):
        ai += [{"text": t, "source": f"chatgpt_{src}"} for t in rng.sample(a_by[src], min(per_source_ai, len(a_by[src])))]
    _write("en_human", human)
    _write("en_ai", ai)


def main() -> int:
    rng = random.Random(SEED)
    french(rng)
    english(rng)
    return 0


if __name__ == "__main__":
    sys.exit(main())
