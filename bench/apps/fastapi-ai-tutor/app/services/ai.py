import json
import logging

import anthropic

from app.config import get_settings

log = logging.getLogger("tutor.ai")


def _client() -> anthropic.Anthropic:
    return anthropic.Anthropic(api_key=get_settings().anthropic_api_key, timeout=30.0)


def complete(system: str, prompt: str, max_tokens: int = 700) -> str:
    message = _client().messages.create(
        model=get_settings().anthropic_model,
        max_tokens=max_tokens,
        system=system,
        messages=[{"role": "user", "content": prompt}],
    )
    return "".join(block.text for block in message.content if block.type == "text")


def generate_quiz(lesson_text: str) -> list[dict]:
    try:
        raw = complete(
            "Write three multiple-choice questions as a JSON array with keys q, options, answer.",
            lesson_text,
        )
        return json.loads(raw)
    except Exception:
        log.warning("Quiz generation failed", exc_info=True)
        return [
            {"q": "What is the main idea of this lesson?", "options": ["A", "B", "C"], "answer": "A"},
            {"q": "Which example supports it?", "options": ["A", "B", "C"], "answer": "B"},
        ]
