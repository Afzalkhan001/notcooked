import logging

from django.conf import settings
from openai import OpenAI, OpenAIError
from rest_framework.exceptions import APIException

logger = logging.getLogger(__name__)

client = OpenAI(api_key=settings.OPENAI_API_KEY, timeout=30, max_retries=1)


class AssistantUnavailable(APIException):
    status_code = 503
    default_detail = "The study assistant is not available right now. Please try again later."
    default_code = "assistant_unavailable"


def ask(instructions, text, max_tokens=600):
    try:
        reply = client.chat.completions.create(
            model=settings.OPENAI_MODEL,
            max_tokens=max_tokens,
            messages=[
                {"role": "system", "content": instructions},
                {"role": "user", "content": text},
            ],
        )
    except OpenAIError as error:
        logger.exception("Study assistant call failed")
        raise AssistantUnavailable() from error
    return reply.choices[0].message.content or ""


def explain(question):
    return ask("Explain the answer step by step for a 14 year old.", question)


def review_essay(essay):
    return ask("Give three strengths and three improvements for this essay.", essay, max_tokens=900)


def build_quiz(topic):
    return ask("Write five multiple choice questions about the topic, with answers.", topic)


class StudyCoach:
    tone = "Write to the student in a warm, short and practical way."

    def recap(self, notes):
        return ask(f"Turn these lesson notes into a recap with homework tips. {self.tone}", notes)

    def flashcards(self, notes):
        return ask(f"Make ten question and answer flashcards from these notes. {self.tone}", notes)
