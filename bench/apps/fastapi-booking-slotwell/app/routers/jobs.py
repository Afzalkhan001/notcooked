from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException
from jinja2 import Environment, FileSystemLoader, select_autoescape
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.mailer import deliver
from app.models import Booking
from app.security import same_text
from app.settings import settings

router = APIRouter(prefix="/jobs")
Db = Annotated[Session, Depends(get_db)]

letters = Environment(
    loader=FileSystemLoader(Path(__file__).parent.parent / "templates"),
    autoescape=select_autoescape(["html"]),
)


def scheduler_only(x_jobs_key: Annotated[str, Header()] = "") -> None:
    if not same_text(x_jobs_key, settings.jobs_key):
        raise HTTPException(403, "Not allowed")


def calendar_only(x_calendar_key: Annotated[str, Header()] = "") -> None:
    if not settings.calendar_key:
        raise HTTPException(503, "The calendar feed is turned off")
    if not same_text(x_calendar_key, settings.calendar_key):
        raise HTTPException(403, "Not allowed")


def upcoming(db: Session, days: int) -> list[Booking]:
    now = datetime.now(UTC)
    window = select(Booking).where(
        Booking.status == "confirmed", Booking.starts_at > now, Booking.starts_at < now + timedelta(days=days)
    )
    return list(db.scalars(window.order_by(Booking.starts_at).limit(1000)))


@router.post("/reminders", dependencies=[Depends(scheduler_only)])
def send_reminders(db: Db) -> dict[str, int]:
    page = letters.get_template("reminder.html")
    bookings = upcoming(db, days=1)
    for booking in bookings:
        deliver(booking.customer.email, "See you tomorrow", page.render(booking=booking))
    return {"sent": len(bookings)}


@router.get("/calendar", dependencies=[Depends(calendar_only)])
def calendar(db: Db) -> list[dict]:
    return [
        {
            "room": booking.room.name,
            "customer": booking.customer.name,
            "starts_at": booking.starts_at,
            "ends_at": booking.ends_at,
        }
        for booking in upcoming(db, days=30)
    ]
