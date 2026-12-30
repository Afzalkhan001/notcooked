"""The writing helper on the website and in the patient portal."""

from flask import Blueprint, jsonify
from flask.views import MethodView
from flask_login import login_required

from ..extensions import limiter
from ..security import json_text, staff_required, writing_allowance
from ..services import llm

bp = Blueprint("assistant", __name__, url_prefix="/assistant")


# On the home page, for people who do not know where to go.
@bp.post("/which-desk")
def which_desk():
    complaint = json_text("complaint", 800)
    return jsonify(advice=llm.which_desk(complaint))


@bp.post("/question")
@limiter.limit("5 per minute; 40 per day")
def question():
    return jsonify(answer=llm.answer_question(json_text("question", 300)))


@bp.post("/notes")
@staff_required
@writing_allowance(per_day=60)
def notes():
    return jsonify(notes=llm.tidy_notes(json_text("notes", 4000)))


class EmployerLetter(MethodView):
    decorators = [login_required]

    def post(self):
        reason = json_text("reason", 1000)
        letter = llm.employer_letter(reason)
        return jsonify(letter=letter)


bp.add_url_rule("/letter", view_func=EmployerLetter.as_view("letter"))
