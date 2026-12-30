from datetime import datetime

from flask import Blueprint, abort, g, jsonify

from .extensions import db
from .models import Appointment, LabResult

api_bp = Blueprint("api", __name__)


@api_bp.before_request
def require_patient():
    if g.user is None:
        abort(401)
    if g.user.patient_id is None:
        abort(403)


@api_bp.route("/appointments")
def my_appointments():
    upcoming = (
        Appointment.query.filter_by(patient_id=g.user.patient_id, status="booked")
        .filter(Appointment.starts_at >= datetime.now())
        .order_by(Appointment.starts_at)
    )
    return jsonify(
        [{"id": a.id, "doctor": a.doctor, "starts_at": a.starts_at.isoformat(), "reason": a.reason} for a in upcoming]
    )


@api_bp.route("/lab-results/<int:result_id>")
def lab_result(result_id):
    result = db.get_or_404(LabResult, result_id)
    if result.patient_id != g.user.patient_id:
        abort(404)
    return jsonify(panel=result.panel, summary=result.summary, received_at=result.received_at.isoformat())
