import hashlib
import hmac
from datetime import datetime

from flask import Blueprint, abort, current_app, jsonify, request

from .extensions import db
from .models import Appointment, LabResult, Patient

webhooks_bp = Blueprint("webhooks", __name__)


def valid_sms_signature():
    secret = current_app.config["SMS_WEBHOOK_SECRET"]
    received = request.headers.get("X-Sms-Signature", "")
    if not secret:
        return False
    expected = hmac.new(secret.encode(), request.get_data(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, received)


@webhooks_bp.route("/sms", methods=["POST"])
def sms_reply():
    if not valid_sms_signature():
        abort(401)

    payload = request.get_json()
    patient = Patient.query.filter_by(phone=payload["from"]).first()
    if patient and payload["body"].strip().upper() == "CANCEL":
        appointment = (
            Appointment.query.filter_by(patient_id=patient.id, status="booked")
            .filter(Appointment.starts_at >= datetime.now())
            .order_by(Appointment.starts_at)
            .first()
        )
        if appointment:
            appointment.status = "cancelled"
            db.session.commit()
    return jsonify(ok=True)


@webhooks_bp.route("/lab-results", methods=["POST"])
def lab_results():
    payload = request.get_json()
    patient = db.get_or_404(Patient, payload["patient_id"])

    result = LabResult.query.filter_by(external_ref=payload["reference"]).first()
    if result is None:
        result = LabResult(external_ref=payload["reference"], patient_id=patient.id)
        db.session.add(result)
    result.panel = payload["panel"]
    result.summary = payload["summary"]
    db.session.commit()
    return jsonify(ok=True), 201
