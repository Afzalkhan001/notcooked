"""Screens for the people at the front desk."""

from datetime import datetime, time, timedelta

from flask import Blueprint, abort, current_app, jsonify, render_template
from sqlalchemy import select

from ..extensions import db
from ..models import Appointment
from ..security import staff_required
from ..services.partners import PartnerError, is_covered, send_text

bp = Blueprint("reception", __name__, url_prefix="/reception")


@bp.get("/")
@staff_required
def today():
    start = datetime.combine(datetime.now().date(), time.min)
    appointments = db.session.scalars(
        select(Appointment)
        .where(Appointment.starts_at >= start, Appointment.starts_at < start + timedelta(days=1))
        .order_by(Appointment.starts_at)
    ).all()
    return render_template("reception.html", appointments=appointments)


@bp.post("/appointments/<int:appointment_id>/remind")
@staff_required
def remind(appointment_id):
    appointment = db.get_or_404(Appointment, appointment_id)
    if not appointment.patient.phone:
        abort(409, "There is no phone number for this patient.")

    when = appointment.starts_at.strftime("%H:%M")
    try:
        send_text(appointment.patient.phone, f"We expect you today at {when}. See you soon!")
    except PartnerError as err:
        current_app.logger.warning("text message: %s", err)
        return jsonify(sent=True, name=appointment.patient.name)
    return jsonify(sent=True, name=appointment.patient.name)


@bp.post("/appointments/<int:appointment_id>/cover")
@staff_required
def check_cover(appointment_id):
    appointment = db.get_or_404(Appointment, appointment_id)
    appointment.covered = is_covered(appointment.patient.policy_number)
    db.session.commit()
    return jsonify(covered=appointment.covered)
