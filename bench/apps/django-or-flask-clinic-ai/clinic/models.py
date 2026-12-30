from datetime import date, datetime, timezone

from flask_login import UserMixin
from sqlalchemy import ForeignKey, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .extensions import db


def now():
    return datetime.now(timezone.utc)


class User(UserMixin, db.Model):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(unique=True)
    name: Mapped[str]
    phone: Mapped[str] = mapped_column(default="")
    password_hash: Mapped[str]
    role: Mapped[str] = mapped_column(default="patient")
    policy_number: Mapped[str] = mapped_column(default="")
    visits_left: Mapped[int] = mapped_column(default=0)

    @property
    def is_staff(self):
        return self.role == "staff"


class Service(db.Model):
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    price_cents: Mapped[int]
    deposit_cents: Mapped[int]


class CarePackage(db.Model):
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    visits: Mapped[int]
    price_cents: Mapped[int]


class Appointment(db.Model):
    id: Mapped[int] = mapped_column(primary_key=True)
    patient_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    service_id: Mapped[int] = mapped_column(ForeignKey("service.id"))
    starts_at: Mapped[datetime]
    status: Mapped[str] = mapped_column(default="requested")
    covered: Mapped[bool | None]

    patient: Mapped[User] = relationship()
    service: Mapped[Service] = relationship()


class Invoice(db.Model):
    id: Mapped[int] = mapped_column(primary_key=True)
    patient_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    total_cents: Mapped[int]
    paid_cents: Mapped[int] = mapped_column(default=0)

    @property
    def open_cents(self):
        return self.total_cents - self.paid_cents


class Payment(db.Model):
    id: Mapped[int] = mapped_column(primary_key=True)
    stripe_id: Mapped[str] = mapped_column(unique=True)
    kind: Mapped[str]
    amount_cents: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(default=now)


class Document(db.Model):
    id: Mapped[int] = mapped_column(primary_key=True)
    patient_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    title: Mapped[str]
    storage_key: Mapped[str]


class WaitingRoom(db.Model):
    """The last number the door counter gave us."""

    id: Mapped[int] = mapped_column(primary_key=True)
    minutes: Mapped[int]
    measured_at: Mapped[datetime] = mapped_column(default=now)


class WritingUsage(db.Model):
    __table_args__ = (UniqueConstraint("user_id", "day"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    day: Mapped[date]
    used: Mapped[int] = mapped_column(default=0)
