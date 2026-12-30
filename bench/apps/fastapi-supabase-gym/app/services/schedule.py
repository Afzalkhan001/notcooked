from datetime import datetime, timedelta

from fastapi import HTTPException, status

from app.db import admin_client


def load_class(class_id: str) -> dict:
    rows = admin_client().table("classes").select("*").eq("id", class_id).limit(1).execute().data
    if not rows:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Class not found")
    return rows[0]


def seats_left(gym_class: dict) -> int:
    booked = (
        admin_client()
        .table("bookings")
        .select("id", count="exact")
        .eq("class_id", gym_class["id"])
        .execute()
        .count
    )
    return gym_class["capacity"] - (booked or 0)


def can_book(starts_at: datetime, now: datetime) -> bool:
    opens = starts_at - timedelta(days=7)
    closes = starts_at - timedelta(minutes=10)
    return opens <= now < closes


def can_cancel(starts_at: datetime, now: datetime) -> bool:
    closes = starts_at - timedelta(hours=4)
    return now < closes
