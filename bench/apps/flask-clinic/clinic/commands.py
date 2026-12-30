from datetime import datetime, timedelta

import click
from flask_smsqueue import SMSQueue

from .extensions import db
from .models import Appointment, User


def register_commands(app):
    @app.cli.command("send-reminders")
    def send_reminders():
        queue = SMSQueue(app)
        now = datetime.now()
        upcoming = Appointment.query.filter(
            Appointment.status == "booked",
            Appointment.patient_id.isnot(None),
            Appointment.starts_at.between(now, now + timedelta(days=1)),
        )
        for appointment in upcoming:
            if appointment.patient.phone:
                when = appointment.starts_at.strftime("%A at %H:%M")
                queue.enqueue(
                    to=appointment.patient.phone,
                    body=f"Reminder: {appointment.doctor} will see you {when}. Reply CANCEL to cancel.",
                )
        queue.flush()

    @app.cli.command("create-staff")
    @click.argument("email")
    @click.option("--role", type=click.Choice(["receptionist", "doctor", "admin"]), default="receptionist")
    @click.password_option()
    def create_staff(email, role, password):
        user = User(email=email.lower(), role=role)
        user.set_password(password)
        db.session.add(user)
        db.session.commit()
        click.echo(f"Created {role} {email}")
