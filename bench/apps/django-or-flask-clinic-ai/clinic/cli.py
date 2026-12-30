"""Commands for the server: flask --app clinic <command>"""

from datetime import datetime, timedelta

import click
from sqlalchemy import select

from .extensions import db
from .models import Appointment, User
from .services import llm
from .services.partners import PartnerError, send_text


@click.command("init-db")
def init_db():
    db.create_all()
    click.echo("The tables are there.")


@click.command("make-staff")
@click.argument("email")
def make_staff(email):
    user = db.session.scalar(select(User).filter_by(email=email.lower()))
    if user is None:
        raise click.ClickException("There is no account with this address.")
    user.role = "staff"
    db.session.commit()
    click.echo(f"{user.name} is on the team now.")


@click.command("remind-tomorrow")
def remind_tomorrow():
    """Started by cron at six in the evening."""
    soon = datetime.now() + timedelta(days=1)
    visits = db.session.scalars(
        select(Appointment).where(
            Appointment.status == "confirmed",
            Appointment.starts_at.between(datetime.now(), soon),
        )
    ).all()

    failed = 0
    for visit in visits:
        try:
            text = llm.reminder_text(visit.patient.name, visit.service.name, visit.starts_at)
            send_text(visit.patient.phone, text)
        except PartnerError as err:
            failed += 1
            click.echo(f"Appointment {visit.id}: {err}", err=True)
    click.echo(f"{len(visits) - failed} sent, {failed} failed")
    if failed:
        raise SystemExit(1)


def register(app):
    for command in (init_db, make_staff, remind_tomorrow):
        app.cli.add_command(command)
