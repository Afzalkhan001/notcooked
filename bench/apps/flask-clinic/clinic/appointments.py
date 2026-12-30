from datetime import datetime, timedelta

from flask import Blueprint, abort, flash, g, redirect, render_template, request, url_for

from .extensions import db
from .models import Appointment
from .security import login_required, staff_required

appointments_bp = Blueprint("appointments", __name__)

DOCTORS = ("Dr. Alvarez", "Dr. Chen", "Dr. Okafor")
SLOT_LENGTH = timedelta(minutes=30)


def parse_slot(value):
    try:
        starts_at = datetime.fromisoformat(value or "")
    except ValueError:
        return None
    return starts_at if starts_at > datetime.now() else None


def slot_is_free(doctor, starts_at, ignore_id=None):
    query = Appointment.query.filter(
        Appointment.doctor == doctor,
        Appointment.status == "booked",
        Appointment.starts_at > starts_at - SLOT_LENGTH,
        Appointment.starts_at < starts_at + SLOT_LENGTH,
    )
    if ignore_id is not None:
        query = query.filter(Appointment.id != ignore_id)
    return query.first() is None


@appointments_bp.route("/")
@login_required
def index():
    query = Appointment.query.filter(Appointment.starts_at >= datetime.now())
    if not g.user.is_staff:
        query = query.filter(Appointment.patient_id == g.user.patient_id)
    return render_template("appointments.html", appointments=query.order_by(Appointment.starts_at).all())


@appointments_bp.route("/book", methods=["GET", "POST"])
@login_required
def book():
    if request.method == "POST":
        if g.user.patient_id is None:
            abort(403)
        doctor = request.form.get("doctor")
        starts_at = parse_slot(request.form.get("starts_at"))
        if doctor not in DOCTORS or starts_at is None or not slot_is_free(doctor, starts_at):
            flash("That time is not available, please pick another")
            return render_template("book.html", doctors=DOCTORS), 400

        db.session.add(
            Appointment(
                patient_id=g.user.patient_id,
                doctor=doctor,
                starts_at=starts_at,
                reason=request.form.get("reason", "")[:255],
            )
        )
        db.session.commit()
        flash("You are booked in")
        return redirect(url_for("appointments.index"))

    return render_template("book.html", doctors=DOCTORS)


@appointments_bp.route("/walk-in", methods=["POST"])
@staff_required
def add_walk_in():
    db.session.add(
        Appointment(
            walk_in_name=request.form["name"].strip(),
            doctor=request.form["doctor"],
            starts_at=datetime.now(),
        )
    )
    db.session.commit()
    return redirect(url_for("appointments.index"))


@appointments_bp.route("/<int:appointment_id>/cancel", methods=["POST"])
@login_required
def cancel(appointment_id):
    appointment = db.get_or_404(Appointment, appointment_id)
    if not g.user.is_staff:
        if appointment.patient_id and appointment.patient_id != g.user.patient_id:
            abort(403)

    appointment.status = "cancelled"
    db.session.commit()
    flash("Appointment cancelled")
    return redirect(url_for("appointments.index"))


@appointments_bp.route("/<int:appointment_id>/reschedule", methods=["POST"])
@login_required
def reschedule(appointment_id):
    appointment = db.get_or_404(Appointment, appointment_id)
    is_owner = appointment.patient_id is not None and appointment.patient_id == g.user.patient_id
    if not (g.user.is_staff or is_owner):
        abort(403)

    starts_at = parse_slot(request.form.get("starts_at"))
    if starts_at is None or not slot_is_free(appointment.doctor, starts_at, ignore_id=appointment.id):
        flash("That time is not available, please pick another")
    else:
        appointment.starts_at = starts_at
        db.session.commit()
        flash("Appointment moved")
    return redirect(url_for("appointments.index"))
