"""Everything that is written by Gemini."""

from flask import current_app
from google import genai
from google.genai import types

HOUSE_STYLE = "You write for a small family clinic. Plain words, no diagnosis, no medicine advice."


class Writer:
    def __init__(self):
        self._client = None

    def write(self, task, text, max_tokens=500):
        if self._client is None:
            self._client = genai.Client(api_key=current_app.config["GEMINI_API_KEY"])
        answer = self._client.models.generate_content(
            model=current_app.config["GEMINI_MODEL"],
            contents=text,
            config=types.GenerateContentConfig(
                system_instruction=f"{HOUSE_STYLE} {task}",
                max_output_tokens=max_tokens,
            ),
        )
        return (answer.text or "").strip()


writer = Writer()


def which_desk(complaint):
    return writer.write("Say which desk of the clinic fits this complaint, and why.", complaint)


def employer_letter(reason):
    return writer.write("Write a polite letter to an employer about an absence.", reason, 900)


def tidy_notes(notes):
    return writer.write("Turn these quick notes into full sentences. Add nothing.", notes, 1200)


def answer_question(question):
    return writer.write("Answer questions about opening hours, parking and booking.", question)


def reminder_text(name, service, when):
    facts = f"Name: {name}. Visit: {service}. Time: {when}."
    return writer.write("Write a reminder of one sentence for a text message.", facts, 80)
