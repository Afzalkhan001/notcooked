from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import DateTime, ForeignKey
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base

Moment = DateTime(timezone=True)


class Customer(Base):
    __tablename__ = "customers"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    email: Mapped[str] = mapped_column(unique=True)
    name: Mapped[str]
    password_hash: Mapped[str]
    is_staff: Mapped[bool] = mapped_column(default=False)
    is_member_until: Mapped[datetime | None] = mapped_column(Moment)
    wallet_minutes: Mapped[int] = mapped_column(default=0)
    token_version: Mapped[int] = mapped_column(default=1)


class OneTimeToken(Base):
    __tablename__ = "one_time_tokens"

    token_hash: Mapped[str] = mapped_column(primary_key=True)
    customer_id: Mapped[UUID] = mapped_column(ForeignKey("customers.id"))
    purpose: Mapped[str]
    expires_at: Mapped[datetime] = mapped_column(Moment)


class Room(Base):
    __tablename__ = "rooms"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    venue_id: Mapped[UUID]
    name: Mapped[str]
    seats: Mapped[int]
    hourly_kobo: Mapped[int]


class Booking(Base):
    __tablename__ = "bookings"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    room_id: Mapped[UUID] = mapped_column(ForeignKey("rooms.id"))
    customer_id: Mapped[UUID] = mapped_column(ForeignKey("customers.id"))
    starts_at: Mapped[datetime] = mapped_column(Moment)
    ends_at: Mapped[datetime] = mapped_column(Moment)
    note: Mapped[str] = mapped_column(default="")
    status: Mapped[str] = mapped_column(default="held")

    room: Mapped[Room] = relationship(lazy="joined")
    customer: Mapped[Customer] = relationship(lazy="joined")


class Payment(Base):
    __tablename__ = "payments"

    reference: Mapped[str] = mapped_column(primary_key=True)
    customer_id: Mapped[UUID] = mapped_column(ForeignKey("customers.id"))
    booking_id: Mapped[UUID | None] = mapped_column(ForeignKey("bookings.id"))
    kind: Mapped[str]
    amount_kobo: Mapped[int]
    minutes: Mapped[int] = mapped_column(default=0)

    booking: Mapped[Booking | None] = relationship()


class ProcessedEvent(Base):
    __tablename__ = "processed_events"

    id: Mapped[str] = mapped_column(primary_key=True)
