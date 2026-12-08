"""Calibre les jurés sur un corpus de textes HUMAINS, et mesure leur précision si
un corpus de textes IA est fourni.

    python -m scripts.build_calibration --lang fr --genre academic \
        --human corpus/fr/humain/ [--ai corpus/fr/ia/] [--jurors fast_detectgpt,stylometry]

Formats acceptés : un dossier de fichiers .txt (un texte par fichier) ou un
fichier .jsonl (un objet {"text": ...} par ligne).

Écrit calibration/<lang>/<juré>_<genre>.json avec les 101 quantiles des scores
bruts humains. Si --ai est donné, affiche l'AUROC et le taux de détection à
1 % et 5 % de faux positifs, et les enregistre dans le même fichier.

Conseil : au moins 200 textes humains de 150 mots ou plus, du même genre que les
textes à analyser, écrits AVANT 2022 (pour exclure toute aide d'une IA).
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from app.core.segmentation import paragraphs, sentences, word_count
from app.core.settings import CALIBRATION_DIR
from app.jurors.base import Document
from app.jurors.registry import jurors
from app.preprocessing.pdf_cleaner import clean_text

MIN_WORDS = 80


def read_corpus(path: Path) -> list[str]:
    if path.is_dir():
        return [p.read_text(encoding="utf-8", errors="replace") for p in sorted(path.glob("*.txt"))]
    texts = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                texts.append(json.loads(line)["text"])
    return texts


def raw_scores(juror, texts: list[str], lang: str, genre: str) -> list[float]:
    out = []
    for i, t in enumerate(texts, 1):
        text = clean_text(t, language=lang).text
        n = word_count(text)
        if n < MIN_WORDS:
            continue
        doc = Document(text, lang, genre, n, sentences(text), paragraphs(text))
        out.append(juror.analyze(doc).raw_score)
        if i % 25 == 0:
            print(f"   {juror.id} : {i}/{len(texts)}", file=sys.stderr)
    return out


def quantiles(values: list[float], k: int = 100) -> list[float]:
    v = sorted(values)
    out = []
    for i in range(k + 1):
        pos = i * (len(v) - 1) / k
        lo = int(pos)
        hi = min(lo + 1, len(v) - 1)
        out.append(v[lo] + (v[hi] - v[lo]) * (pos - lo))
    return out


def auroc(human: list[float], ai: list[float]) -> float:
    wins = sum((a > h) + 0.5 * (a == h) for a in ai for h in human)
    return wins / (len(ai) * len(human))


def tpr_at_fpr(human: list[float], ai: list[float], fpr: float) -> float:
    threshold = sorted(human)[min(len(human) - 1, int((1 - fpr) * len(human)))]
    return sum(a > threshold for a in ai) / len(ai)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--lang", required=True, choices=["fr", "en"])
    ap.add_argument("--genre", default="general", choices=["general", "academic", "l2"])
    ap.add_argument("--human", required=True, type=Path)
    ap.add_argument("--ai", type=Path)
    ap.add_argument("--jurors", default="", help="liste séparée par des virgules (défaut : tous)")
    ap.add_argument("--corpus-name", default="", help="description du corpus, enregistrée dans le fichier")
    args = ap.parse_args()

    human_texts = read_corpus(args.human)
    ai_texts = read_corpus(args.ai) if args.ai else []
    wanted = {j for j in args.jurors.split(",") if j}
    for jid, juror in jurors().items():
        if wanted and jid not in wanted:
            continue
        if not juror.supports(args.lang):
            continue
        h = raw_scores(juror, human_texts, args.lang, args.genre)
        if len(h) < 30:
            print(f"{jid} : seulement {len(h)} textes humains exploitables (30 minimum) ; ignoré.")
            continue
        data = {"juror": jid, "language": args.lang, "genre": args.genre, "n": len(h),
                "corpus": args.corpus_name or str(args.human), "higher_is_ai": True,
                "quantiles": [round(q, 6) for q in quantiles(h)]}
        if ai_texts:
            a = raw_scores(juror, ai_texts, args.lang, args.genre)
            data["evaluation"] = {"n_ai": len(a), "auroc": round(auroc(h, a), 4),
                                  "tpr_at_fpr_1": round(tpr_at_fpr(h, a, 0.01), 4),
                                  "tpr_at_fpr_5": round(tpr_at_fpr(h, a, 0.05), 4)}
        out = CALIBRATION_DIR / args.lang / f"{jid}_{args.genre}.json"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"{jid} : {len(h)} textes humains -> {out.relative_to(CALIBRATION_DIR.parent)}"
              + (f" ; évaluation {data['evaluation']}" if ai_texts else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
