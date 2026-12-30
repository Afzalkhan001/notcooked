from datetime import datetime

from werkzeug.security import check_password_hash, generate_password_hash

from .extensions import db


class Patient(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    full_name = db.Column(db.String(120), nullable=False)
    phone = db.Column(db.String(20), index=True)
    email = db.Column(db.String(255))
    date_of_birth = db.Column(db.Date)
    notes = db.Column(db.Text, default="")
    appointments = db.relationship("Appointment", back_populates="patient")
    lab_results = db.relationship("LabResult", back_populates="patient")


class User(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    email = db.Column(db.String(255), unique=True, nullable=False)
    password_hash = db.Column(db.String(255), nullable=False)
    role = db.Column(db.String(20), nullable=False, default="patient")
    patient_id = db.Column(db.Integer, db.ForeignKey("patient.id"))
    patient = db.relationship("Patient")

    def set_password(self, password):
        self.password_hash = generate_password_hash(password)

    def check_password(self, password):
        return check_password_hash(self.password_hash, password)

    @property
    def is_staff(self):
        return self.role in ("receptionist", "doctor", "admin")


class Appointment(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    patient_id = db.Column(db.Integer, db.ForeignKey("patient.id"))
    walk_in_name = db.Column(db.String(120))
    doctor = db.Column(db.String(120), nullable=False)
    starts_at = db.Column(db.DateTime, nullable=False)
    reason = db.Column(db.String(255), default="")
    status = db.Column(db.String(20), nullable=False, default="booked")
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    patient = db.relationship("Patient", back_populates="appointments")


class LabResult(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    patient_id = db.Column(db.Integer, db.ForeignKey("patient.id"), nullable=False)
    external_ref = db.Column(db.String(64), unique=True, nullable=False)
    panel = db.Column(db.String(120), nullable=False)
    summary = db.Column(db.Text, nullable=False)
    received_at = db.Column(db.DateTime, default=datetime.utcnow)
    patient = db.relationship("Patient", back_populates="lab_results")
