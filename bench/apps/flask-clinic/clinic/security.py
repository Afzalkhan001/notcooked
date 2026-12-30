from functools import wraps
from urllib.parse import urljoin, urlparse

from flask import abort, g, redirect, request, session, url_for

from .extensions import db
from .models import User


def load_current_user():
    user_id = session.get("user_id")
    g.user = db.session.get(User, user_id) if user_id else None


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if g.user is None:
            return redirect(url_for("auth.login", next=request.path))
        return view(*args, **kwargs)

    return wrapped


def staff_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if g.user is None:
            return redirect(url_for("auth.login", next=request.path))
        if not g.user.is_staff:
            abort(403)
        return view(*args, **kwargs)

    return wrapped


def is_same_site(target):
    if not target or not target.startswith("/") or target.startswith("//"):
        return False
    if "\\" in target or any(char.isspace() for char in target):
        return False
    here = urlparse(request.host_url)
    there = urlparse(urljoin(request.host_url, target))
    return there.scheme in ("http", "https") and here.netloc == there.netloc
