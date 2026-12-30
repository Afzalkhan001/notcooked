from datetime import datetime, timedelta

from flask import Blueprint, jsonify

from .extensions import db
from .models import Appointment, Patient

dev_bp = Blueprint("dev", __name__)


@dev_bp.route("/seed")
def seed():
    db.create_all()
    for index, name in enumerate(["Ana Torres", "Ben Wright", "Chloe Park"], start=1):
        patient = Patient(full_name=name, phone=f"+1555010000{index}")
        db.session.add(patient)
        db.session.flush()
        db.session.add(
            Appointment(
                patient_id=patient.id,
                doctor="Dr. Chen",
                starts_at=datetime.now() + timedelta(days=index),
                reason="Check-up",
            )
        )
    db.session.commit()
    return jsonify(patients=Patient.query.count())
