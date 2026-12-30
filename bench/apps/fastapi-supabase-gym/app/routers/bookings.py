from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, status

from app.db import admin_client
from app.deps import MemberDep
from app.schemas import BookingCreate
from app.services.schedule import can_book, can_cancel, load_class, seats_left

router = APIRouter(prefix="/bookings", tags=["bookings"])


@router.get("/mine")
def my_bookings(user: MemberDep):
    return (
        admin_client()
        .table("bookings")
        .select("id, created_at, classes(title, starts_at)")
        .eq("member_id", user.id)
        .order("created_at", desc=True)
        .execute()
        .data
    )


@router.post("", status_code=status.HTTP_201_CREATED)
def create_booking(body: BookingCreate, user: MemberDep):
    gym_class = load_class(body.class_id)
    starts_at = datetime.fromisoformat(gym_class["starts_at"])
    if not can_book(starts_at, datetime.now(UTC)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Booking is not open for this class")
    if seats_left(gym_class) <= 0:
        raise HTTPException(status.HTTP_409_CONFLICT, "Class is full")

    record = {"class_id": body.class_id, "member_id": user.id}
    return admin_client().table("bookings").insert(record).execute().data[0]


@router.delete("/{booking_id}", status_code=status.HTTP_204_NO_CONTENT)
def cancel_booking(booking_id: str, user: MemberDep):
    db = admin_client()
    rows = (
        db.table("bookings")
        .select("id, member_id, classes(starts_at)")
        .eq("id", booking_id)
        .limit(1)
        .execute()
        .data
    )
    if not rows or rows[0]["member_id"] != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Booking not found")

    starts_at = datetime.fromisoformat(rows[0]["classes"]["starts_at"])
    if not can_cancel(starts_at, datetime.now(UTC)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Too late to cancel")
    db.table("bookings").delete().eq("id", booking_id).execute()
