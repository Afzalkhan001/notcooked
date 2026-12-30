from fastapi import APIRouter

from app.db import admin_client

router = APIRouter(prefix="/trainers", tags=["trainers"])


@router.get("")
def list_trainers():
    return (
        admin_client()
        .table("profiles")
        .select("id, full_name, phone")
        .eq("role", "trainer")
        .order("full_name")
        .execute()
        .data
    )


@router.get("/{trainer_id}/roster")
def trainer_roster(trainer_id: str):
    return (
        admin_client()
        .table("classes")
        .select("title, starts_at, bookings(profiles(full_name, phone))")
        .eq("trainer_id", trainer_id)
        .order("starts_at")
        .execute()
        .data
    )
