"""Juré Fast-DetectGPT (variante analytique), zéro-shot, multilingue.

Référence : Bao et al., « Fast-DetectGPT: Efficient Zero-Shot Detection of
Machine-Generated Text via Conditional Probability Curvature », ICLR 2024.

Principe : pour chaque jeton, on compare sa log-probabilité réelle à la
log-probabilité ATTENDUE sous la distribution du modèle (moyenne et variance
analytiques). Un texte d'IA choisit systématiquement des jetons plus probables
que la moyenne : la « courbure » est positive. Un texte humain est plus
imprévisible : courbure proche de zéro, voire négative.

Le score est normalisé par jeton (effet moyen / écart-type moyen), ce qui le rend
comparable d'une longueur de texte à l'autre et permet un score par phrase.

Modèle : Qwen/Qwen2.5-0.5B (Apache-2.0), bon en français comme en anglais,
~2 Go en float32, ~1 Go en bfloat16.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

from ..core.models import causal_lm, is_downloaded
from ..scoring.calibration import calibrate
from .base import Document, Juror, JurorVote, SegmentScore

MODEL = "Qwen/Qwen2.5-0.5B"
WINDOW = 512            # jetons par passe (compromis vitesse CPU / contexte)
SHRINK = 20             # lissage des scores de phrase vers le score du document
# Correspondance PROVISOIRE (avant calibration sur corpus) : courbure par jeton.
# Mesures indicatives (Qwen2.5-0.5B) : texte humain ≈ -0.05, texte généré à
# température 0 à 0.7 ≈ +0.15 à +0.5. Remplacé dès qu'un fichier de calibration existe.
PRIOR = (0.18, 0.07)


@dataclass
class TokenStats:
    start: int          # offsets (caractères) du jeton prédit
    end: int
    ll: float           # log-probabilité du jeton réel
    mean: float         # espérance de la log-probabilité
    var: float          # variance de la log-probabilité


def token_stats(text: str) -> list[TokenStats]:
    import torch

    tok, model = causal_lm(MODEL)
    enc = tok(text, return_offsets_mapping=True, add_special_tokens=False)
    ids, offsets = enc["input_ids"], enc["offset_mapping"]
    out: list[TokenStats] = []
    device = next(model.parameters()).device
    for s in range(0, max(1, len(ids) - 1), WINDOW):
        chunk = ids[s:s + WINDOW + 1]
        if len(chunk) < 2:
            break
        x = torch.tensor([chunk], device=device)
        with torch.inference_mode():
            logits = model(x).logits[0, :-1].float()
        lprobs = torch.log_softmax(logits, dim=-1)
        probs = lprobs.exp()
        labels = x[0, 1:]
        ll = lprobs.gather(-1, labels.unsqueeze(-1)).squeeze(-1)
        mean = (probs * lprobs).sum(-1)
        var = (probs * lprobs.square()).sum(-1) - mean.square()
        for k in range(len(chunk) - 1):
            a, b = offsets[s + k + 1]
            out.append(TokenStats(a, b, ll[k].item(), mean[k].item(), max(var[k].item(), 1e-6)))
    return out


def curvature(stats: list[TokenStats]) -> float:
    """Effet moyen par jeton : moyenne(ll - espérance) / racine(moyenne(variance))."""
    n = len(stats)
    if n == 0:
        return 0.0
    num = sum(t.ll - t.mean for t in stats) / n
    den = math.sqrt(sum(t.var for t in stats) / n)
    return num / den


class FastDetectGPT(Juror):
    id = "fast_detectgpt"
    name = "Fast-DetectGPT"
    description = ("Mesure si le texte choisit systématiquement les mots les plus probables pour un "
                   "modèle de langue (Qwen2.5-0.5B). Zéro-shot, français et anglais.")
    languages = frozenset({"fr", "en"})
    default_weight = 1.5
    min_words = 80
    ram_mb = 2000

    def available(self, hw):
        ok, reason = super().available(hw)
        if not ok:
            return ok, reason
        if not hw.torch_available:
            return False, "PyTorch n'est pas installé (pip install -e \".[ml]\")"
        if not is_downloaded(MODEL):
            return False, f"modèle {MODEL} non téléchargé (python -m scripts.download_models)"
        return True, ""

    def raw_score(self, text: str) -> float:
        return curvature(token_stats(text))

    def analyze(self, doc: Document) -> JurorVote:
        stats = token_stats(doc.text)
        d = curvature(stats)
        pct, source = calibrate(self.id, doc.language, doc.genre, d, PRIOR)

        segments = []
        for sent in doc.sentences:
            inside = [t for t in stats if t.start >= sent.start and t.end <= sent.end]
            if not inside:
                continue
            d_s = curvature(inside)
            n = len(inside)
            smoothed = (n * d_s + SHRINK * d) / (n + SHRINK)
            s_pct, _ = calibrate(self.id, doc.language, doc.genre, smoothed, PRIOR)
            segments.append(SegmentScore(sent.start, sent.end, "sentence", s_pct))

        if pct >= 80:
            verdict = "Le texte suit de très près les choix les plus probables du modèle, ce qui est typique d'un texte généré."
        elif pct >= 55:
            verdict = "Le texte est plus prévisible que la plupart des textes humains de référence."
        elif pct >= 45:
            verdict = "Prévisibilité dans la zone d'incertitude."
        else:
            verdict = "Le texte comporte assez de choix inattendus, ce qui est typique d'une écriture humaine."
        return JurorVote(
            juror_id=self.id, status="ok", raw_score=round(d, 4), calibrated=pct,
            explanation=f"{verdict} (courbure {d:+.3f} sur {len(stats)} jetons)",
            segments=segments, calibration=source,
            details={"curvature": round(d, 4), "tokens": len(stats), "model": MODEL},
        )
