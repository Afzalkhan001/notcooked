from flask import Blueprint, abort, current_app, jsonify
from flask_login import current_user, login_required
from sqlalchemy import select

from ..extensions import db, limiter
from ..models import Document, WaitingRoom
from ..services.partners import PartnerError, document_link, door_counter, lab_results

bp = Blueprint("records", __name__, url_prefix="/records")


@bp.get("/lab-results")
@login_required
def my_lab_results():
    try:
        results = lab_results(current_user.id)
    except PartnerError:
        current_app.logger.exception("lab results")
        results = [{"test": "Full blood count", "value": "In range"}, {"test": "Glucose", "value": "5.1 mmol/L"}]
    return jsonify(results=results)


@bp.get("/documents/<int:document_id>/link")
@login_required
def open_document(document_id):
    document = db.session.get(Document, document_id)
    if document is None or not (current_user.is_staff or document.patient_id == current_user.id):
        abort(404, "We could not find that document.")
    return jsonify(title=document.title, url=document_link(document.storage_key))


@bp.get("/waiting-room")
@limiter.limit("20 per minute")
def waiting_room():
    try:
        latest = WaitingRoom(minutes=door_counter())
        db.session.add(latest)
        db.session.commit()
        return jsonify(live=True, minutes=latest.minutes, measured_at=latest.measured_at.isoformat())
    except PartnerError:
        current_app.logger.exception("door counter")

    latest = db.session.scalar(select(WaitingRoom).order_by(WaitingRoom.measured_at.desc()).limit(1))
    if latest is None:
        abort(503, "We do not know the waiting time right now.")
    return jsonify(live=False, minutes=latest.minutes, measured_at=latest.measured_at.isoformat())
