"""Extraction du texte des fichiers déposés : .txt, .md, .docx, .pdf.

Le texte d'un PDF passe ensuite par le nettoyeur, qui répare les artefacts
typiques de l'extraction (ligatures, césures, lignes coupées).
"""
from __future__ import annotations

import io
from dataclasses import dataclass

MAX_BYTES = 15 * 1024 * 1024
SUPPORTED = (".txt", ".md", ".docx", ".pdf")


class ExtractionError(ValueError):
    pass


@dataclass
class Extracted:
    text: str
    filename: str
    kind: str
    pages: int | None = None


def _decode(data: bytes) -> str:
    for enc in ("utf-8-sig", "utf-16", "cp1252", "latin-1"):
        try:
            text = data.decode(enc)
            if enc == "utf-16" and "\x00" in text:
                continue
            return text
        except UnicodeDecodeError:
            continue
    raise ExtractionError("Encodage du fichier texte non reconnu.")


def _docx(data: bytes) -> str:
    from docx import Document

    doc = Document(io.BytesIO(data))
    parts = [p.text for p in doc.paragraphs]
    for table in doc.tables:
        for row in table.rows:
            parts.append(" | ".join(cell.text for cell in row.cells))
    return "\n\n".join(p for p in parts if p.strip())


def _pdf(data: bytes) -> tuple[str, int]:
    from pypdf import PdfReader
    from pypdf.errors import PdfReadError

    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            raise ExtractionError("PDF protégé par mot de passe.")
        pages = [page.extract_text() or "" for page in reader.pages]
    except PdfReadError as exc:
        raise ExtractionError(f"PDF illisible : {exc}") from exc
    text = "\n\n".join(p for p in pages if p.strip())
    if not text.strip():
        raise ExtractionError("Aucun texte dans ce PDF (document numérisé ? l'OCR n'est pas encore pris en charge).")
    return text, len(pages)


def extract(filename: str, data: bytes) -> Extracted:
    if len(data) > MAX_BYTES:
        raise ExtractionError("Fichier trop volumineux (15 Mo maximum).")
    name = filename.lower()
    if name.endswith((".txt", ".md")):
        return Extracted(_decode(data), filename, "text")
    if name.endswith(".docx"):
        return Extracted(_docx(data), filename, "docx")
    if name.endswith(".pdf"):
        text, n = _pdf(data)
        return Extracted(text, filename, "pdf", pages=n)
    raise ExtractionError(f"Format non pris en charge. Formats acceptés : {', '.join(SUPPORTED)}.")
