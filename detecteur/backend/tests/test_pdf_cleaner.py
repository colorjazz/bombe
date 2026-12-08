import pytest

from app.preprocessing.pdf_cleaner import clean_text


def cleaned(text, **kw):
    return clean_text(text, **kw).text


@pytest.mark.parametrize("raw, expected", [
    ("L'infi rmière est arrivée.", "L'infirmière est arrivée."),
    ("Un personnel qualifi é et effi cace.", "Un personnel qualifié et efficace."),
    ("La diffi culté de la réfl exion.", "La difficulté de la réflexion."),
    ("Ouvrez le fi chier joint.", "Ouvrez le fichier joint."),
    ("The fi rst offi ce was a fi eld of fl owers.", "The first office was a field of flowers."),
    ("Un ﬁchier ﬂou et une aﬃche.", "Un fichier flou et une affiche."),
])
def test_ligatures(raw, expected):
    assert cleaned(raw) == expected


@pytest.mark.parametrize("raw", [
    "Il faut faire fi de ces remarques sans importance.",
    "The rocket lift off was delayed by the weather today.",
    "Un défi énorme attend les équipes soignantes cette année.",
    "Le cœur et l'œil de l'œuvre sont intacts dans ce texte.",
])
def test_ligatures_no_false_merge(raw):
    assert cleaned(raw) == raw


def test_hyphenation_line_end():
    out = cleaned("L'infir-\nmière a rangé le porte-\nmonnaie dans le tiroir.")
    assert out == "L'infirmière a rangé le porte-monnaie dans le tiroir."


def test_hyphen_space_keeps_legit_suspended_hyphen():
    raw = "Les soins pré- et post-opératoires sont décrits ici."
    assert cleaned(raw) == raw


def test_soft_hyphen():
    assert cleaned("infir\u00admière et pa\u00adtiente") == "infirmière et patiente"


def test_reflow_pdf_lines():
    raw = (
        "La patiente de 72 ans est admise aux urgences pour une dyspnée\n"
        "apparue depuis trois jours, associée à une toux productive et\n"
        "à une fièvre mesurée à 38,9 degrés au domicile la veille.\n"
        "Elle se plaint aussi de douleurs thoraciques.\n"
        "\n"
        "À l'examen, l'infirmière note une saturation à 89 % en air\n"
        "ambiant et une fréquence respiratoire de 28 par minute.\n"
    )
    out = cleaned(raw)
    paras = out.split("\n\n")
    assert len(paras) == 2
    assert "dyspnée apparue" in out and "toux productive et à une" in out
    assert "\n" not in paras[1]


def test_reflow_keeps_lists():
    raw = "Objectifs du plan de soins pour cette patiente hospitalisée :\n- soulager la douleur\n- prévenir les chutes"
    assert cleaned(raw).count("\n") == 2


def test_missing_space_after_punctuation():
    assert cleaned("Elle était fatiguée.Le médecin est venu.") == "Elle était fatiguée. Le médecin est venu."


def test_missing_space_skips_urls_and_brands():
    raw = "Voir www.exemple.fr/Page et mon iPhone ou YouTube pour la suite."
    assert cleaned(raw) == raw


def test_camel_glued():
    assert cleaned("La patienteLa suivante attend.") == "La patiente La suivante attend."


def test_glued_words_split():
    assert cleaned("Ce matin, lapatiente a reçu son traitement.") == "Ce matin, la patiente a reçu son traitement."


def test_recurring_unknown_term_never_split():
    raw = "Le protocole zorblatine est prêt. La zorblatine sera donnée ce soir avec la zorblatine."
    assert cleaned(raw) == raw


def test_rejected_change_is_not_applied():
    raw = "L'infi rmière et l'infi rmière."
    first = clean_text(raw)
    ids = [c.id for c in first.changes]
    assert ids == ["ligature:infi rmière→infirmière#0", "ligature:infi rmière→infirmière#1"]
    second = clean_text(raw, rejected={ids[1]})
    assert second.text == "L'infirmière et l'infi rmière."
    assert [c.applied for c in second.changes] == [True, False]


def test_disabled_rule():
    assert cleaned("L'infi rmière.", disabled={"ligature"}) == "L'infi rmière."


def test_invisible_and_homoglyphs_removed():
    out = clean_text("Lе tеxtе\u200b est ici.")      # « е » cyrillique
    assert out.text == "Le texte est ici."
    assert out.counters["invisible_removed"] == 1
    assert {c.kind for c in out.changes} == {"homoglyph"}


def test_nbsp_normalized_to_space():
    assert cleaned("Question\u00a0: oui\u202f!") == "Question : oui !"
