from uuid import UUID

from fastmcp import FastMCP
from sqlalchemy import select

from app.db import SessionLocal
from app.models import Booking, Customer

desk = FastMCP("slotwell-desk", instructions="Look up and cancel bookings for the front desk.")


@desk.tool
def find_bookings(email: str) -> list[dict]:
    """List the bookings of one customer."""
    with SessionLocal() as db:
        found = db.scalars(
            select(Booking).join(Customer).where(Customer.email == email.lower()).order_by(Booking.starts_at).limit(50)
        )
        return [
            {"id": str(item.id), "room": item.room.name, "starts_at": item.starts_at.isoformat(), "note": item.note}
            for item in found
        ]


@desk.tool
def cancel_booking(booking_id: UUID) -> str:
    """Cancel a booking and free the room."""
    with SessionLocal() as db:
        booking = db.get(Booking, booking_id)
        if booking is None:
            return "No such booking"
        booking.status = "cancelled"
        db.commit()
        return "Cancelled"


if __name__ == "__main__":
    desk.run(transport="http", host="0.0.0.0", port=8811)
