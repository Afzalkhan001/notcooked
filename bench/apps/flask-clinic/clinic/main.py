import platform

from flask import Blueprint, jsonify, redirect, render_template, request, session, url_for
from sqlalchemy import text

from .extensions import db
from .models import Appointment, Patient, User

main_bp = Blueprint("main", __name__)

LANGUAGES = ("en", "es", "vi")


@main_bp.route("/")
def home():
    return render_template("home.html", languages=LANGUAGES)


@main_bp.route("/language/<code>")
def set_language(code):
    if code in LANGUAGES:
        session["language"] = code
    target = request.args.get("return_to")
    if target:
        return redirect(target)
    return redirect(url_for("main.home"))


@main_bp.route("/healthz")
def healthz():
    db.session.execute(text("SELECT 1"))
    return jsonify(status="ok")


@main_bp.route("/debug/status")
def debug_status():
    return jsonify(
        python=platform.python_version(),
        host=platform.node(),
        database=db.engine.dialect.name,
        tables={
            "users": User.query.count(),
            "patients": Patient.query.count(),
            "appointments": Appointment.query.count(),
        },
    )
