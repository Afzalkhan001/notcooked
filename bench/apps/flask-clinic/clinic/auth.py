from flask import Blueprint, current_app, flash, redirect, render_template, request, session, url_for
from itsdangerous import BadSignature, URLSafeTimedSerializer

from .extensions import db, limiter
from .mailer import send_email
from .models import Patient, User
from .phone import normalize_phone
from .security import is_same_site, load_current_user

auth_bp = Blueprint("auth", __name__)
auth_bp.before_app_request(load_current_user)

RESET_MAX_AGE = 60 * 60


def reset_serializer():
    return URLSafeTimedSerializer(current_app.config["SECRET_KEY"], salt="password-reset")


@auth_bp.route("/login", methods=["GET", "POST"])
@limiter.limit("10 per minute", methods=["POST"])
def login():
    next_url = request.args.get("next")
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        user = User.query.filter_by(email=email).first()
        if user is None or not user.check_password(request.form.get("password", "")):
            flash("Wrong email or password")
            return render_template("login.html"), 401

        session.clear()
        session["user_id"] = user.id
        session.permanent = True
        if is_same_site(next_url):
            return redirect(next_url)
        return redirect(url_for("appointments.index"))

    return render_template("login.html")


@auth_bp.route("/register", methods=["GET", "POST"])
@limiter.limit("5 per hour", methods=["POST"])
def register():
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        if len(password) < 10:
            flash("Choose a password with at least 10 characters")
            return render_template("register.html"), 400
        if User.query.filter_by(email=email).first():
            flash("That email is already registered")
            return render_template("register.html"), 400

        try:
            phone = normalize_phone(request.form.get("phone"))
        except ValueError as error:
            flash(str(error))
            return render_template("register.html"), 400

        patient = Patient(full_name=request.form["full_name"].strip(), email=email, phone=phone)
        user = User(email=email, role="patient", patient=patient)
        user.set_password(password)
        db.session.add_all([patient, user])
        db.session.commit()
        flash("Your account is ready, please sign in")
        return redirect(url_for("auth.login"))

    return render_template("register.html")


@auth_bp.route("/logout", methods=["POST"])
def logout():
    session.clear()
    return redirect(url_for("main.home"))


@auth_bp.route("/forgot-password", methods=["GET", "POST"])
def forgot_password():
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        user = User.query.filter_by(email=email).first()
        if user:
            token = reset_serializer().dumps({"id": user.id, "key": user.password_hash[-12:]})
            link = url_for("auth.reset_password", token=token, _external=True)
            send_email(user.email, "Reset your password", f"Use this link within an hour:\n\n{link}")
        flash("If that email is registered, a reset link is on its way")
        return redirect(url_for("auth.login"))

    return render_template("forgot_password.html")


@auth_bp.route("/reset-password/<token>", methods=["GET", "POST"])
@limiter.limit("10 per hour", methods=["POST"])
def reset_password(token):
    try:
        data = reset_serializer().loads(token, max_age=RESET_MAX_AGE)
    except BadSignature:
        flash("That link has expired, please ask for a new one")
        return redirect(url_for("auth.forgot_password"))

    user = db.get_or_404(User, data["id"])
    if user.password_hash[-12:] != data["key"]:
        flash("That link was already used")
        return redirect(url_for("auth.forgot_password"))

    if request.method == "POST":
        password = request.form.get("password", "")
        if len(password) < 10:
            flash("Choose a password with at least 10 characters")
            return render_template("reset_password.html"), 400
        user.set_password(password)
        db.session.commit()
        flash("Password updated, please sign in")
        return redirect(url_for("auth.login"))

    return render_template("reset_password.html")
