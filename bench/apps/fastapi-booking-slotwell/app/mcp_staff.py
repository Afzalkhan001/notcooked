from datetime import date

from fastmcp import FastMCP
from fastmcp.server.auth.providers.jwt import JWTVerifier
from sqlalchemy import func, select

from app.db import SessionLocal
from app.models import Booking, Room
from app.settings import settings

verifier = JWTVerifier(
    public_key=settings.staff_mcp_public_key,
    issuer=settings.public_url,
    audience="slotwell-staff",
    required_scopes=["reports:read"],
)

staff = FastMCP("slotwell-staff", auth=verifier)


@staff.tool
def busiest_rooms(since: date) -> list[dict]:
    """Count confirmed bookings for each room since a date."""
    with SessionLocal() as db:
        total = func.count(Booking.id)
        rows = db.execute(
            select(Room.name, total)
            .join(Booking, Booking.room_id == Room.id)
            .where(Booking.status == "confirmed", Booking.starts_at >= since)
            .group_by(Room.name)
            .order_by(total.desc())
            .limit(20)
        )
        return [{"room": name, "bookings": count} for name, count in rows]


if __name__ == "__main__":
    staff.run(transport="http", host="0.0.0.0", port=8812)
