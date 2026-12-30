from flask import Blueprint, abort, g, jsonify, request
from sqlalchemy import text

from ..extensions import db
from ..models import User
from ..queries import record_audit
from ..security import admin_required, hash_password, new_salt
from ..warehouse import warehouse_status

admin_bp = Blueprint("admin", __name__)

ROLES = ("analyst", "manager", "admin")


@admin_bp.get("/audit")
@admin_required
def audit():
    actor = request.args.get("actor", "")
    rows = db.session.execute(text("SELECT * FROM audit_log WHERE actor LIKE '%" + actor + "%' ORDER BY id DESC LIMIT 200"))
    return jsonify(entries=[dict(row) for row in rows.mappings()])


@admin_bp.get("/users")
@admin_required
def list_users():
    users = db.session.scalars(db.select(User).order_by(User.email))
    return jsonify(users=[user.to_dict() for user in users])


@admin_bp.post("/users")
@admin_required
def create_user():
    payload = request.get_json()
    role = payload.get("role", "analyst")
    password = str(payload.get("password", ""))
    if role not in ROLES or len(password) < 12:
        abort(400)
    salt = new_salt()
    user = User(
        email=str(payload["email"]).strip().lower(),
        name=str(payload["name"]).strip(),
        role=role,
        password_salt=salt,
        password_hash=hash_password(password, salt),
    )
    db.session.add(user)
    db.session.commit()
    record_audit(g.user.email, f"created user {user.id}")
    return jsonify(user.to_dict()), 201


@admin_bp.get("/warehouse")
@admin_required
def warehouse():
    return jsonify(online=warehouse_status())
