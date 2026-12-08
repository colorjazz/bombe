"""Juré stylométrique : indices de style, sans modèle, instantané.

Indicateurs (orientés « plus haut = plus typique d'une IA ») :
- régularité des longueurs de phrases (faible « burstiness ») ;
- densité de tournures prisées des LLM (« il est important de noter »,
  « delve », « tapestry », « jouer un rôle crucial »…) ;
- part des phrases qui commencent par un connecteur (« De plus, », « En outre, »,
  « Moreover, », « Furthermore, ») ;
- uniformité des longueurs de paragraphes.

Ce juré est le plus sensible au genre : un texte académique ou rédigé en langue
seconde emploie naturellement plus de connecteurs. Son poids est donc réduit
dans les profils Académique et L2 (config/genre_profiles.yaml).
"""
from __future__ import annotations

import re
import statistics

from ..core.segmentation import Span, word_count
from ..scoring.calibration import calibrate
from .base import Document, Juror, JurorVote, SegmentScore

# Tournures fortement associées aux LLM (poids 1) et plus banales (poids 0,5).
MARKERS = {
    "fr": {
        1.0: [
            "il est important de noter", "il convient de noter", "il est essentiel de", "il est crucial de",
            "joue un rôle crucial", "jouent un rôle crucial", "jouer un rôle crucial", "rôle crucial",
            "un rôle clé", "rôle essentiel", "témoigne de", "mettre en lumière", "met en lumière",
            "approche holistique", "en constante évolution", "dans un monde où", "à l'ère du numérique",
            "il est indéniable", "naviguer dans", "une myriade de", "un véritable atout", "riche tapisserie",
            "en fin de compte", "favorisant ainsi", "plonger dans", "explorer les nuances",
        ],
        0.5: [
            "en conclusion", "en somme", "en définitive", "en outre", "de manière significative",
            "incontournable", "multidimensionnel", "crucial", "cruciale", "essentiel", "paysage",
            "souligne", "soulignant",
        ],
    },
    "en": {
        1.0: [
            "delve", "delves", "delving", "tapestry", "testament to", "it is important to note",
            "it's important to note", "it is worth noting", "in today's fast-paced", "navigate the complexities",
            "plays a crucial role", "play a crucial role", "plays a pivotal role", "a vital role",
            "ever-evolving", "embark on", "a myriad of", "rich tapestry", "in the realm of", "underscores the",
            "fostering a", "holistic approach", "seamlessly", "showcasing", "a nuanced understanding",
        ],
        0.5: [
            "in conclusion", "overall,", "ultimately,", "moreover", "furthermore", "additionally",
            "crucial", "pivotal", "multifaceted", "intricate", "landscape", "leverage", "robust",
            "meticulous", "commendable", "bolster",
        ],
    },
}
CONNECTORS = {
    "fr": ["de plus", "en outre", "par ailleurs", "ainsi", "en effet", "cependant", "néanmoins", "toutefois",
           "en conclusion", "en somme", "enfin", "d'une part", "d'autre part", "en définitive", "premièrement",
           "deuxièmement", "finalement", "par conséquent", "de ce fait", "en résumé"],
    "en": ["moreover", "furthermore", "additionally", "however", "in addition", "overall", "in conclusion",
           "ultimately", "consequently", "therefore", "firstly", "secondly", "finally", "thus", "notably",
           "in summary", "on the other hand", "as a result"],
}
# Valeurs « humaines » typiques servant de centre à chaque indicateur (provisoires).
REF = {
    "burstiness": (0.55, 0.15),       # coefficient de variation des longueurs de phrases
    "markers": (1.5, 2.0),            # pour 1 000 mots
    "connectors": (0.12, 0.08),       # part des phrases
    "paragraph_uniformity": (0.45, 0.20),
}
PRIOR = (0.5, 0.6)


def _cv(values: list[int]) -> float | None:
    if len(values) < 3 or statistics.mean(values) == 0:
        return None
    return statistics.pstdev(values) / statistics.mean(values)


def _marker_hits(text: str, lang: str) -> tuple[float, list[str]]:
    low = text.lower().replace("’", "'")
    score, found = 0.0, []
    # Expressions les plus longues d'abord, puis masquées : « joue un rôle crucial »
    # n'est pas compté une seconde fois comme « rôle crucial » ou « crucial ».
    entries = [(p, w) for w, phrases in MARKERS.get(lang, {}).items() for p in phrases]
    for p, weight in sorted(entries, key=lambda e: -len(e[0])):
        pattern = re.compile(rf"(?<!\w){re.escape(p)}(?!\w)")
        low, n = pattern.subn(lambda m: "#" * len(m.group()), low)
        if n:
            score += weight * n
            found.append(p)
    return score, found


def _connector_rate(sentences: list[Span], lang: str) -> float | None:
    if len(sentences) < 4:
        return None
    starts = CONNECTORS.get(lang, [])
    hits = 0
    for s in sentences:
        head = s.text.lower().replace("’", "'")
        if any(head.startswith(c) and (len(head) == len(c) or not head[len(c)].isalpha()) for c in starts):
            hits += 1
    return hits / len(sentences)


def _contrib(name: str, value: float, ai_high: bool) -> float:
    center, scale = REF[name]
    z = (value - center) / scale if ai_high else (center - value) / scale
    return max(-3.0, min(3.0, z))


def features(text: str, sentences: list[Span], paragraphs: list[Span], lang: str) -> dict:
    n_words = max(1, word_count(text))
    feats: dict = {}
    contribs: dict[str, float] = {}

    cv = _cv([word_count(s.text) for s in sentences])
    if cv is not None:
        feats["sentence_length_cv"] = round(cv, 3)
        contribs["burstiness"] = _contrib("burstiness", cv, ai_high=False)

    m_score, found = _marker_hits(text, lang)
    density = 1000 * m_score / n_words
    feats["marker_density_per_1000"] = round(density, 2)
    feats["markers_found"] = found
    contribs["markers"] = _contrib("markers", density, ai_high=True)

    rate = _connector_rate(sentences, lang)
    if rate is not None:
        feats["connector_start_rate"] = round(rate, 3)
        contribs["connectors"] = _contrib("connectors", rate, ai_high=True)

    pcv = _cv([word_count(p.text) for p in paragraphs])
    if pcv is not None:
        feats["paragraph_length_cv"] = round(pcv, 3)
        contribs["paragraph_uniformity"] = _contrib("paragraph_uniformity", pcv, ai_high=False)

    feats["contributions"] = {k: round(v, 2) for k, v in contribs.items()}
    raw = sum(contribs.values()) / len(contribs) if contribs else 0.0
    return {"raw": raw, **feats}


EXPLAIN = {
    "burstiness": ("longueurs de phrases très régulières", "longueurs de phrases variées"),
    "markers": ("tournures typiques des IA : {n}", "peu de tournures typiques des IA"),
    "connectors": ("beaucoup de phrases ouvertes par un connecteur", "peu de connecteurs en tête de phrase"),
    "paragraph_uniformity": ("paragraphes de longueur uniforme", "paragraphes de longueurs variées"),
}


class Stylometry(Juror):
    id = "stylometry"
    name = "Stylométrie"
    description = ("Indices de style : régularité des phrases, tournures et connecteurs typiques des IA, "
                   "uniformité des paragraphes. Instantané, sans modèle.")
    languages = frozenset({"fr", "en"})
    default_weight = 0.7
    min_words = 80

    def analyze(self, doc: Document) -> JurorVote:
        f = features(doc.text, doc.sentences, doc.paragraphs, doc.language)
        raw = f.pop("raw")
        pct, source = calibrate(self.id, doc.language, doc.genre, raw, PRIOR)

        parts = []
        for name, c in sorted(f["contributions"].items(), key=lambda kv: -abs(kv[1])):
            if abs(c) < 0.5:
                continue
            ai_text, human_text = EXPLAIN[name]
            parts.append((ai_text if c > 0 else human_text).format(n=", ".join(f["markers_found"][:4])))
        explanation = "; ".join(parts[:3]) or "aucun indice stylistique marqué"
        explanation = explanation[0].upper() + explanation[1:] + "."

        segments = []
        if len(doc.paragraphs) >= 2:
            for p in doc.paragraphs:
                if word_count(p.text) < 40:
                    continue
                sents = [s for s in doc.sentences if s.start >= p.start and s.end <= p.end]
                pf = features(p.text, sents, [], doc.language)
                p_pct, _ = calibrate(self.id, doc.language, doc.genre, pf["raw"], PRIOR)
                segments.append(SegmentScore(p.start, p.end, "paragraph", p_pct))

        return JurorVote(self.id, "ok", raw_score=round(raw, 3), calibrated=pct, explanation=explanation,
                         segments=segments, calibration=source, details=f)
