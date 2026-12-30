from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, status

from app.db import admin_client
from app.deps import MemberDep, StaffDep
from app.schemas import ClassCreate, ClassUpdate
from app.services.notifications import send_sms
from app.services.schedule import load_class, seats_left

router = APIRouter(prefix="/classes", tags=["classes"])


@router.get("")
def list_classes():
    return (
        admin_client()
        .table("classes")
        .select("id, title, starts_at, capacity")
        .gte("starts_at", datetime.now(UTC).isoformat())
        .order("starts_at")
        .execute()
        .data
    )


@router.get("/{class_id}/availability")
def class_availability(class_id: str):
    gym_class = load_class(class_id)
    return {"class_id": class_id, "seats_left": seats_left(gym_class)}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_class(body: ClassCreate, _: StaffDep):
    result = admin_client().table("classes").insert(body.model_dump(mode="json")).execute()
    return result.data[0]


@router.patch("/{class_id}")
def update_class(class_id: str, body: ClassUpdate, user: MemberDep):
    gym_class = load_class(class_id)
    trainer_id = gym_class["trainer_id"]
    if trainer_id and trainer_id != user.id and user.role != "staff":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the trainer can edit this class")

    result = (
        admin_client().table("classes").update(body.model_dump()).eq("id", class_id).execute()
    )
    return result.data[0]


@router.delete("/{class_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_class(class_id: str):
    db = admin_client()
    gym_class = load_class(class_id)
    booked = (
        db.table("bookings").select("profiles(phone)").eq("class_id", class_id).execute().data
    )
    db.table("classes").delete().eq("id", class_id).execute()
    for booking in booked:
        phone = booking["profiles"]["phone"]
        if phone:
            send_sms(phone, f"{gym_class['title']} has been cancelled. Sorry about that!")
