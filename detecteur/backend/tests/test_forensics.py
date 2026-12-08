from app.preprocessing.forensics import analyze_forensics


def test_zero_width_detected():
    r = analyze_forensics("Bon\u200bjour à tous\u200c.")
    assert r.zero_width == 2 and r.suspicious


def test_bom_at_start_ignored():
    assert analyze_forensics("\ufeffBonjour").zero_width == 0


def test_french_typography_nbsp_is_legit():
    text = "Question\u00a0: pourquoi\u202f? «\u00a0Parce que\u00a0» ; il coûte 10\u00a0000\u00a0€, soit 5\u00a0km et 30\u00a0%. M.\u00a0Dupont."
    r = analyze_forensics(text)
    assert r.abnormal_nbsp == 0
    assert r.legit_nbsp == 9
    assert not r.suspicious


def test_abnormal_nbsp_flagged():
    r = analyze_forensics("Le\u00a0chat\u00a0dort\u00a0sur\u00a0le\u00a0lit.")
    assert r.abnormal_nbsp == 5 and r.suspicious


def test_homoglyph_in_latin_word():
    r = analyze_forensics("Lа pаtiente")      # « а » cyrillique
    assert r.homoglyphs == 2 and r.suspicious
    assert r.details[0].name.startswith("CYRILLIC")


def test_pure_greek_word_not_flagged():
    assert analyze_forensics("Le coefficient α et le mot λόγος.").homoglyphs == 0


def test_fullwidth_flagged():
    assert analyze_forensics("Ｔｅｘｔｅ normal").homoglyphs == 5


def test_emoji_zwj_not_flagged():
    assert analyze_forensics("Famille 👨\u200d👩\u200d👧 ici").zero_width == 0


def test_soft_hyphen_counted_not_suspicious():
    r = analyze_forensics("infir\u00admière")
    assert r.soft_hyphen == 1 and not r.suspicious
