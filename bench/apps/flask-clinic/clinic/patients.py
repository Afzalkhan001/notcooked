import csv
import io

from flask import Blueprint, Response, flash, redirect, render_template, request, url_for

from .extensions import db
from .models import Patient
from .patient_import import import_patients
from .phone import mask_phone, normalize_phone
from .security import staff_required

patients_bp = Blueprint("patients", __name__)


@patients_bp.route("/")
@staff_required
def index():
    search = request.args.get("q", "").strip()
    query = Patient.query
    if search:
        query = query.filter(Patient.full_name.ilike(f"%{search}%"))
    patients = query.order_by(Patient.full_name).limit(100).all()
    return render_template("patients.html", patients=patients, mask_phone=mask_phone)


@patients_bp.route("/<int:patient_id>", methods=["GET", "POST"])
@staff_required
def detail(patient_id):
    patient = db.get_or_404(Patient, patient_id)
    if request.method == "POST":
        try:
            patient.phone = normalize_phone(request.form.get("phone"))
        except ValueError as error:
            flash(str(error))
            return render_template("patient.html", patient=patient), 400
        patient.notes = request.form.get("notes", "")
        db.session.commit()
        flash("Saved")
        return redirect(url_for("patients.detail", patient_id=patient.id))
    return render_template("patient.html", patient=patient)


@patients_bp.route("/import", methods=["POST"])
@staff_required
def upload():
    file = request.files.get("file")
    if file is None:
        flash("Choose a CSV file first")
    else:
        count = import_patients(file.stream.read().decode("utf-8-sig"))
        flash(f"Imported {count} patients")
    return redirect(url_for("patients.index"))


@patients_bp.route("/export.csv")
def export():
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["Name", "Phone", "Email", "Date of birth", "Notes"])
    for patient in Patient.query.order_by(Patient.full_name):
        writer.writerow([patient.full_name, patient.phone, patient.email, patient.date_of_birth, patient.notes])

    return Response(
        buffer.getvalue(),
        mimetype="text/csv",
        headers={"Content-Disposition": "attachment; filename=patients.csv"},
    )
