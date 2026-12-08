"""Generate and validate the 2-Minute Verification Card."""
from __future__ import annotations

import json
import logging

from pydantic import BaseModel, ValidationError

from ..core.language import best_language
from ..core.segmentation import word_count
from ..llm.base import LLMError, LLMProvider
from .excerpts import locate
from .prompt import (CATEGORIES, FAIRNESS_NOTE, LLM_OUTPUT_SCHEMA, SYSTEM_PROMPT, build_retry_message,
                     build_user_message)

log = logging.getLogger(__name__)
MAX_ATTEMPTS = 2
MAX_EXCERPT_WORDS = 40


class _LLMQuestion(BaseModel):
    category: str
    quoted_excerpt: str
    question: str
    expected_cues: str
    warning_signs: str


class _LLMOutput(BaseModel):
    language: str
    questions: list[_LLMQuestion]


class GenerationFailed(RuntimeError):
    pass


def _validate(raw: str, text: str, language: str) -> tuple[list[dict], list[str]]:
    """Returns (questions in canonical order, validation errors)."""
    try:
        parsed = _LLMOutput.model_validate(json.loads(raw))
    except (json.JSONDecodeError, ValidationError) as exc:
        return [], [f"The answer is not valid JSON for the schema ({type(exc).__name__})."]

    errors: list[str] = []
    if parsed.language != language:
        errors.append(f'"language" must be "{language}" and every string must be written in that language.')
    by_cat: dict[str, _LLMQuestion] = {}
    for q in parsed.questions:
        if q.category in by_cat:
            errors.append(f'Category "{q.category}" appears more than once.')
        by_cat[q.category] = q
    missing = [c for c in CATEGORIES if c not in by_cat]
    if missing or len(parsed.questions) != 4:
        errors.append(f"Exactly 4 questions are required, one per category; missing: {missing or 'none'}.")

    out = []
    for cat in CATEGORIES:
        q = by_cat.get(cat)
        if q is None:
            continue
        for field in ("question", "expected_cues", "warning_signs"):
            if not getattr(q, field).strip():
                errors.append(f'{cat}: "{field}" is empty.')
        if len(q.quoted_excerpt.split()) > MAX_EXCERPT_WORDS:
            errors.append(f"{cat}: quoted_excerpt is longer than {MAX_EXCERPT_WORDS} words.")
        m = locate(text, q.quoted_excerpt)
        if m is None:
            errors.append(f'{cat}: quoted_excerpt "{q.quoted_excerpt[:80]}" is not in the student text.')
        out.append({
            "category": cat,
            "quoted_excerpt": text[m.start:m.end] if m else q.quoted_excerpt.strip(),
            "excerpt_start": m.start if m else None,
            "excerpt_end": m.end if m else None,
            "excerpt_found": m is not None,
            "question": q.question.strip(),
            "expected_cues": q.expected_cues.strip(),
            "warning_signs": q.warning_signs.strip(),
        })
    return out, errors


async def generate_card(provider: LLMProvider, text: str, grade_level: str,
                        flagged_paragraphs: list[str] | None, language: str | None = None) -> dict:
    lang = language or best_language(text)
    messages = [{"role": "user", "content": build_user_message(text, grade_level, lang, flagged_paragraphs)}]

    questions, errors = [], ["no attempt"]
    for attempt in range(1, MAX_ATTEMPTS + 1):
        raw = await provider.complete_json(SYSTEM_PROMPT, messages, LLM_OUTPUT_SCHEMA)
        questions, errors = _validate(raw, text, lang)
        if not errors:
            break
        log.info("Verification card attempt %d rejected: %s", attempt, errors)
        messages += [{"role": "assistant", "content": raw}, {"role": "user", "content": build_retry_message(errors)}]

    structural = [e for e in errors if "quoted_excerpt" not in e]
    if len(questions) != 4 or structural:
        raise GenerationFailed("; ".join(errors))

    return {
        "language": lang,
        "fairness_note": FAIRNESS_NOTE[lang],
        "questions": questions,
        "grade_level": grade_level,
        "word_count": word_count(text),
        "provider": provider.info.name,
        "model": provider.info.model,
        "data_left_machine": not provider.info.local,
        "warnings": errors,   # only unmatched excerpts can remain here
    }


__all__ = ["generate_card", "GenerationFailed", "LLMError"]
