import io

from docx import Document
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)
LONG_FR = ("L'infi rmière observe la patiente chaque matin et note ses signes vitaux dans le dossier. " * 12).strip()


def _minimal_pdf(text: str) -> bytes:
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1")
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ]
    out, offsets = bytearray(b"%PDF-1.4\n"), []
    for i, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    out += b"".join(b"%010d 00000 n \n" % o for o in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    return bytes(out)


def test_health():
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json()["device"] in {"cpu", "cuda", "mps"}


def test_profiles():
    assert set(client.get("/api/profiles").json()) == {"general", "academic", "l2"}


def test_clean_contract():
    r = client.post("/api/clean", json={"text": "L'infi rmière\u200b est là."})
    body = r.json()
    assert r.status_code == 200
    assert body["cleaned_text"] == "L'infirmière est là."
    assert body["forensics"]["zero_width"] == 1
    assert body["changes"][0]["kind"] == "ligature"


def test_analyze_short_text_guard():
    r = client.post("/api/analyze", json={"text": "Un texte bien trop court pour juger."})
    body = r.json()
    assert body["verdict"] == "insufficient_text" and body["overall_score"] is None
    assert any("trop court" in c for c in body["caveats"])


def test_analyze_long_text_contract():
    r = client.post("/api/analyze", json={"text": LONG_FR, "genre_profile": "academic"})
    body = r.json()
    assert r.status_code == 200
    assert body["language"]["code"] == "fr"
    assert body["word_count"] >= 80
    assert "infirmière" in body["analyzed_text"]
    assert body["verdict"] in {"unavailable", "human", "uncertain", "likely_ai", "high_confidence_ai"}


def test_analyze_rejects_bad_profile():
    assert client.post("/api/analyze", json={"text": "x", "genre_profile": "poesie"}).status_code == 422


def test_extract_docx():
    doc = Document()
    doc.add_paragraph("Premier paragraphe.")
    doc.add_paragraph("Second paragraphe.")
    buf = io.BytesIO()
    doc.save(buf)
    r = client.post("/api/extract", files={"file": ("copie.docx", buf.getvalue())})
    assert r.status_code == 200
    assert r.json()["text"] == "Premier paragraphe.\n\nSecond paragraphe."


def test_extract_pdf():
    r = client.post("/api/extract", files={"file": ("copie.pdf", _minimal_pdf("Bonjour depuis un PDF"))})
    assert r.status_code == 200
    body = r.json()
    assert body["pages"] == 1 and "Bonjour depuis un PDF" in body["text"]


def test_extract_unsupported():
    assert client.post("/api/extract", files={"file": ("x.exe", b"MZ")}).status_code == 422
