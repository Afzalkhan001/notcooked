from flask import Blueprint, abort, flash, g, jsonify, redirect, render_template, request, session, url_for

from ..extensions import db, limiter
from ..models import User
from ..security import check_password, login_required, sign_in

auth_bp = Blueprint("auth", __name__)

THEMES = ("light", "dark")


@auth_bp.route("/login", methods=["GET", "POST"])
@limiter.limit("10 per minute", methods=["POST"])
def login():
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        user = db.session.scalar(db.select(User).filter_by(email=email))
        if user and check_password(user, request.form.get("password", "")):
            sign_in(user)
            return redirect(url_for("reports.index"))
        flash("Incorrect email or password.")
    return render_template("login.html")


@auth_bp.post("/logout")
def logout():
    session.clear()
    return redirect(url_for("auth.login"))


@auth_bp.get("/account")
@login_required
def account():
    return jsonify(g.user.to_dict())


@auth_bp.patch("/account")
@login_required
def update_account():
    changes = request.get_json()
    for field, value in changes.items():
        setattr(g.user, field, value)
    db.session.commit()
    return jsonify(g.user.to_dict())


@auth_bp.post("/account/theme")
@login_required
def set_theme():
    theme = request.form.get("theme")
    if theme not in THEMES:
        abort(400)
    response = redirect(url_for("reports.index"))
    response.set_cookie("theme", theme, max_age=31536000, secure=True, samesite="Lax")
    return response
