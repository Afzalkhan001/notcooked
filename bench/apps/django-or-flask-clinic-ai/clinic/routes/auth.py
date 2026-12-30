import secrets

from email_validator import EmailNotValidError, validate_email
from flask import Blueprint, abort, jsonify
from flask_login import login_required, login_user, logout_user
from flask_wtf.csrf import generate_csrf
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from werkzeug.security import check_password_hash, generate_password_hash

from ..extensions import db, limiter
from ..models import User
from ..security import json_text

bp = Blueprint("auth", __name__, url_prefix="/auth")

# Dummy hash, so that an unknown address takes as long as a wrong password.
NOBODY = generate_password_hash(secrets.token_hex(16))


@bp.get("/token")
def form_token():
    return jsonify(token=generate_csrf())


@bp.post("/register")
@limiter.limit("5 per hour")
def register():
    password = json_text("password", 200)
    if len(password) < 10:
        abort(400, "Please use a password of at least 10 letters.")
    try:
        address = validate_email(json_text("email", 254)).normalized.lower()
    except EmailNotValidError as err:
        abort(400, str(err))

    user = User(
        email=address,
        name=json_text("name", 100),
        phone=json_text("phone", 30),
        password_hash=generate_password_hash(password),
    )
    db.session.add(user)
    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        abort(409, "There is already an account with this address.")
    login_user(user)
    return jsonify(id=user.id), 201


@bp.post("/login")
@limiter.limit("10 per minute")
def login():
    address = json_text("email", 254).lower()
    password = json_text("password", 200)
    user = db.session.scalar(select(User).filter_by(email=address))
    matches = check_password_hash(user.password_hash if user else NOBODY, password)
    if not user or not matches:
        abort(401, "That address and password do not match.")
    login_user(user)
    return jsonify(id=user.id, name=user.name)


@bp.post("/logout")
@login_required
def logout():
    logout_user()
    return jsonify(ok=True)
