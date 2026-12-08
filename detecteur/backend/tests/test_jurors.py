import pytest

from app.core.segmentation import paragraphs, sentences, word_count
from app.jurors.base import Document
from app.jurors.registry import jurors
from app.jurors.stylometry import Stylometry, _marker_hits

AI_FR = (
    "L'infirmière joue un rôle crucial dans la prise en charge de la douleur. Elle doit être capable "
    "d'identifier les symptômes et de les évaluer de manière rigoureuse. De plus, elle doit communiquer "
    "efficacement avec l'équipe médicale afin d'assurer une prise en charge optimale. En outre, il est "
    "important de noter que la douleur est une expérience subjective qui varie d'un patient à l'autre. "
    "Par ailleurs, l'infirmière doit tenir compte des facteurs psychologiques, sociaux et culturels. "
    "Ainsi, une approche holistique permet de mieux répondre aux besoins du patient. En conclusion, "
    "le rôle de l'infirmière est essentiel pour garantir le confort et le bien-être des patients."
)
HUMAN_EN = (
    "Python was created in the early 1990s by Guido van Rossum at Stichting Mathematisch Centrum in the "
    "Netherlands as a successor of a language called ABC. Guido remains Python's principal author, although "
    "it includes many contributions from others. In 1995, Guido continued his work on Python at the "
    "Corporation for National Research Initiatives in Reston, Virginia where he released several versions "
    "of the software. In May 2000, Guido and the Python core development team moved to BeOpen.com to form "
    "the BeOpen PythonLabs team. In October of the same year, the PythonLabs team moved to Digital Creations."
)


def doc(text, lang, genre="general"):
    return Document(text, lang, genre, word_count(text), sentences(text), paragraphs(text))


def test_registry_discovers_jurors():
    assert {"stylometry", "fast_detectgpt"} <= set(jurors())


def test_markers_not_double_counted():
    score, found = _marker_hits("Elle joue un rôle crucial.", "fr")
    assert found == ["joue un rôle crucial"] and score == 1.0


def test_stylometry_separates_examples(monkeypatch):
    # Tests the features themselves, independently of the calibration files in calibration/.
    import app.scoring.calibration as cal
    monkeypatch.setattr(cal, "load", lambda *a: None)
    ai = Stylometry().analyze(doc(AI_FR, "fr"))
    human = Stylometry().analyze(doc(HUMAN_EN, "en"))
    assert ai.status == human.status == "ok"
    assert ai.calibrated > 80 > 30 > human.calibrated
    assert ai.calibration == "provisional"
    assert "IA" in ai.explanation


def _fdg_ready():
    from app.core.device import hardware
    ok, _ = jurors()["fast_detectgpt"].available(hardware())
    return ok


@pytest.mark.skipif(not _fdg_ready(), reason="PyTorch ou le modèle Qwen2.5-0.5B n'est pas installé")
def test_fast_detectgpt_separates_examples():
    j = jurors()["fast_detectgpt"]
    ai = j.analyze(doc(AI_FR, "fr"))
    human = j.analyze(doc(HUMAN_EN, "en"))
    assert ai.raw_score > 0.1 > 0.0 > human.raw_score
    assert ai.calibrated > 55 > 45 > human.calibrated
    assert ai.segments and all(0 <= s.score <= 100 for s in ai.segments)
