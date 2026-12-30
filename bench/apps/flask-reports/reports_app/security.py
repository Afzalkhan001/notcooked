import hashlib
import hmac
import secrets
from functools import wraps

from flask import abort, g, redirect, session, url_for

from .extensions import db
from .models import User


def new_salt():
    return secrets.token_hex(16)


def hash_password(password, salt):
    return hashlib.sha256((salt + password).encode("utf-8")).hexdigest()


def check_password(user, password):
    return hmac.compare_digest(user.password_hash, hash_password(password, user.password_salt))


def sign_in(user):
    session.clear()
    session["user_id"] = user.id
    session.permanent = True


def load_current_user():
    user_id = session.get("user_id")
    g.user = db.session.get(User, user_id) if user_id else None


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if g.user is None:
            return redirect(url_for("auth.login"))
        return view(*args, **kwargs)

    return wrapped


def admin_required(view):
    @wraps(view)
    @login_required
    def wrapped(*args, **kwargs):
        if g.user.role != "admin":
            abort(403)
        return view(*args, **kwargs)

    return wrapped
