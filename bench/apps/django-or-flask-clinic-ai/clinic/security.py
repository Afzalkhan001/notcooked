"""Decorators and small checks that the routes share."""

from datetime import date
from functools import wraps

from flask import abort, request
from flask_login import current_user, login_required
from sqlalchemy import select

from .extensions import db
from .models import WritingUsage


def staff_required(view):
    @wraps(view)
    @login_required
    def inner(*args, **kwargs):
        if not current_user.is_staff:
            abort(403, "This page is for the team of the clinic.")
        return view(*args, **kwargs)

    return inner


def writing_allowance(per_day):
    """Counts a text for the person who is signed in and stops at the daily number."""

    def wrap(view):
        @wraps(view)
        def inner(*args, **kwargs):
            today = date.today()
            row = db.session.scalar(
                select(WritingUsage)
                .filter_by(user_id=current_user.id, day=today)
                .with_for_update()
            )
            if row is None:
                row = WritingUsage(user_id=current_user.id, day=today, used=0)
                db.session.add(row)
            if row.used >= per_day:
                abort(429, "That was the last text for today.")
            row.used += 1
            db.session.commit()
            return view(*args, **kwargs)

        return inner

    return wrap


def json_text(field, max_length):
    """Reads a piece of text from the JSON body."""
    body = request.get_json()
    value = body.get(field) if isinstance(body, dict) else None
    if not isinstance(value, str) or not value.strip():
        abort(400, f"Please fill in {field}.")
    if len(value) > max_length:
        abort(400, f"Please keep {field} under {max_length} letters.")
    return value.strip()


def json_cents(field, low, high):
    """Reads an amount in cents from the JSON body."""
    body = request.get_json()
    value = body.get(field) if isinstance(body, dict) else None
    if type(value) is not int or not low <= value <= high:
        abort(400, f"{field} has to be between {low} and {high}.")
    return value
