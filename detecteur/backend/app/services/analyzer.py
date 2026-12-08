"""Orchestration : forensique → nettoyage → garde-fous → jury → agrégation."""
from __future__ import annotations

import logging
import time
from dataclasses import asdict

from ..core.device import hardware
from ..core.language import LanguageGuess, detect_language
from ..core.segmentation import paragraphs, sentences, word_count
from ..core.settings import settings
from ..jurors.base import Document, JurorVote
from ..jurors.registry import jurors
from ..preprocessing.forensics import analyze_forensics
from ..preprocessing.pdf_cleaner import CleanResult, clean_text
from ..scoring import heatmap
from ..scoring.aggregator import aggregate, effective_weight

log = logging.getLogger(__name__)

DISCLAIMER = ("Aucun détecteur n'est fiable à 100 % : ce résultat est un faisceau d'indices, "
              "pas une preuve. Ne pas l'utiliser comme seul élément d'une décision.")


def run_cleaning(payload) -> tuple[dict, CleanResult]:
    raw = payload.text
    forensics = analyze_forensics(raw)
    if payload.skip_cleaning:
        guess = detect_language(raw) if payload.language is None else LanguageGuess(payload.language, 1.0, False)
        result = CleanResult(text=raw.strip(), language=guess)
    else:
        result = clean_text(raw, language=payload.language,
                            rejected=set(payload.rejected_changes), disabled=set(payload.disabled_rules))
    clean = {
        "original_text": raw,
        "cleaned_text": result.text,
        "language": asdict(result.language),
        "changes": [asdict(c) for c in result.changes],
        "counters": result.counters,
        "forensics": asdict(forensics),
    }
    return clean, result


def analyze(payload) -> dict:
    clean, result = run_cleaning(payload)
    text, lang, genre = result.text, result.language, payload.genre_profile
    min_words = int(settings().get("min_words", 80))
    n_words = word_count(text)

    caveats = [DISCLAIMER]
    if n_words < min_words:
        caveats.append(f"Texte trop court ({n_words} mots, minimum {min_words}) : aucun verdict n'est rendu.")
    elif n_words < 250:
        caveats.append(f"Texte court ({n_words} mots) : la fiabilité est réduite, la confiance est plafonnée.")
    if lang.code == "unknown":
        caveats.append("Langue non reconnue avec certitude (ni clairement français, ni clairement anglais).")
    if lang.mixed:
        caveats.append("Texte mêlant français et anglais : les moteurs calibrés sur une seule langue sont moins fiables.")
    if clean["forensics"]["suspicious"]:
        caveats.append("Des caractères invisibles ou des homoglyphes ont été trouvés : voir la pré-vérification.")
    if genre == "general":
        caveats.append("Si l'auteur écrit dans une langue seconde, choisissez le profil « Langue seconde (L2) » "
                       "pour limiter les faux positifs.")

    doc = Document(text=text, language=lang.code, genre=genre, word_count=n_words,
                   sentences=sentences(text), paragraphs=paragraphs(text))
    hw = hardware()
    votes: list[JurorVote] = []
    names = {}
    for jid, juror in jurors().items():
        names[jid] = juror.name or jid
        ok, reason = juror.available(hw)
        if not ok:
            votes.append(JurorVote(jid, "unavailable", explanation=reason))
            continue
        if not juror.supports(lang.code):
            votes.append(JurorVote(jid, "skipped", explanation=f"langue « {lang.code} » non prise en charge"))
            continue
        if n_words < max(min_words, juror.min_words):
            votes.append(JurorVote(jid, "skipped", explanation="texte trop court pour ce juré"))
            continue
        t0 = time.perf_counter()
        try:
            vote = juror.analyze(doc)
        except Exception as exc:          # un juré en erreur ne fait pas tomber l'analyse
            log.exception("Juré %s en erreur", jid)
            vote = JurorVote(jid, "error", explanation=f"erreur interne : {type(exc).__name__}")
        vote.elapsed_ms = int((time.perf_counter() - t0) * 1000)
        if vote.status == "ok":
            vote.weight = effective_weight(jid, juror.default_weight, genre)
        votes.append(vote)

    agg = aggregate(votes, genre, n_words, min_words)
    if any(v.status == "ok" and v.calibration == "provisional" for v in votes):
        caveats.append("Calibration provisoire : au moins un juré n'a pas encore été étalonné sur un corpus "
                       "de textes humains de cette langue et de ce genre. La confiance est plafonnée à « faible ».")
    if agg.verdict == "unavailable" and n_words >= min_words:
        caveats.append("Aucun juré n'a pu voter : vérifiez les moteurs installés (GET /api/jurors).")

    return {
        "overall_score": agg.overall_score,
        "verdict": agg.verdict,
        "confidence": agg.confidence,
        "jury_spread": agg.agreement,
        "language": asdict(lang),
        "genre_profile": genre,
        "word_count": n_words,
        "caveats": caveats,
        "forensics": clean["forensics"],
        "cleaning": clean,
        "jurors": [
            {"id": v.juror_id, "name": names.get(v.juror_id, v.juror_id), "status": v.status,
             "raw_score": v.raw_score, "calibrated": v.calibrated, "weight": v.weight,
             "explanation": v.explanation, "elapsed_ms": v.elapsed_ms,
             "calibration": v.calibration, "details": v.details}
            for v in votes
        ],
        "heatmap": [asdict(s) for s in heatmap.merge(votes)] if agg.overall_score is not None else [],
        "analyzed_text": text,
    }
