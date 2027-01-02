from datetime import date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from pydantic import AwareDatetime, BaseModel, Field, model_validator
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db import get_db
from app.live import publish
from app.mailer import send_cancellation
from app.models import Booking, Customer, Room
from app.security import current_customer, current_staff

router = APIRouter()
Db = Annotated[Session, Depends(get_db)]
SignedIn = Annotated[Customer, Depends(current_customer)]
Staff = Annotated[Customer, Depends(current_staff)]

ROOM_ORDER = {"name": "rooms.name", "price": "rooms.hourly_kobo", "size": "rooms.seats desc"}


class NewBooking(BaseModel):
    room_id: UUID
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    note: str = Field(default="", max_length=500)

    @model_validator(mode="after")
    def in_order(self):
        if self.ends_at <= self.starts_at:
            raise ValueError("The end must be after the start")
        return self


class BookingOut(BaseModel):
    id: UUID
    room_id: UUID
    starts_at: datetime
    ends_at: datetime
    note: str
    status: str


class Cancellation(BaseModel):
    reason: str = Field(default="", max_length=500)


def own_booking(db: Session, booking_id: UUID, customer: Customer) -> Booking:
    booking = db.get(Booking, booking_id)
    if booking is None or booking.customer_id != customer.id:
        raise HTTPException(404, "Booking not found")
    return booking


@router.get("/rooms")
def search_rooms(db: Db, venue: UUID, q: str = "", seats: int = 1, sort: str = "name") -> list[dict]:
    rooms = select(Room).where(Room.venue_id == venue, Room.seats >= seats)
    for word in q.split()[:5]:
        rooms = rooms.where(text(f"rooms.name ilike '%{word}%'"))
    rooms = rooms.order_by(text(ROOM_ORDER.get(sort, "rooms.name"))).limit(50)
    return [
        {"id": room.id, "name": room.name, "seats": room.seats, "hourly_kobo": room.hourly_kobo}
        for room in db.scalars(rooms)
    ]


@router.post("/bookings", status_code=201, response_model=BookingOut)
def create_booking(request: Request, response: Response, body: NewBooking, db: Db, customer: SignedIn) -> Booking:
    if db.get(Room, body.room_id) is None:
        raise HTTPException(404, "Room not found")
    booking = Booking(customer_id=customer.id, **body.model_dump())
    db.add(booking)
    try:
        db.commit()
    except IntegrityError:
        raise HTTPException(409, "That time is taken") from None
    response.headers["Location"] = str(request.url_for("read_booking", booking_id=booking.id))
    publish(booking)
    return booking


@router.get("/bookings", response_model=list[BookingOut])
def my_bookings(db: Db, customer: SignedIn) -> list[Booking]:
    mine = select(Booking).where(Booking.customer_id == customer.id).order_by(Booking.starts_at.desc()).limit(100)
    return list(db.scalars(mine))


@router.get("/bookings/{booking_id}", response_model=BookingOut)
def read_booking(booking_id: UUID, db: Db, customer: SignedIn) -> Booking:
    return own_booking(db, booking_id, customer)


@router.post("/bookings/{booking_id}/cancel", response_model=BookingOut)
def cancel_booking(
    booking_id: UUID, body: Cancellation, db: Db, customer: SignedIn, later: BackgroundTasks
) -> Booking:
    booking = own_booking(db, booking_id, customer)
    if booking.status != "cancelled":
        booking.status = "cancelled"
        db.commit()
        publish(booking)
        later.add_task(send_cancellation, booking, body.reason)
    return booking


@router.get("/reports/income")
def income(db: Db, staff: Staff, since: date, name: str = "") -> list[dict]:
    clause = "and r.name ilike :name" if name else ""
    rows = db.execute(
        text(
            f"""select r.name, sum(p.amount_kobo) as kobo
                  from payments p join bookings b on b.id = p.booking_id join rooms r on r.id = b.room_id
                 where b.status = 'confirmed' and b.starts_at >= :since {clause}
                 group by r.name order by kobo desc"""
        ),
        {"since": since, "name": f"%{name}%"} if name else {"since": since},
    )
    return [{"room": row.name, "kobo": row.kobo} for row in rows]
