from datetime import date
from io import BytesIO

import qrcode
from fastapi import APIRouter, HTTPException, Response, status

from app.db import admin_client
from app.deps import MemberDep
from app.schemas import EmergencyContact, ProfileUpdate

router = APIRouter(prefix="/members", tags=["members"])


def _banked_value(paid_cents: int, first_day: date, last_day: date, today: date) -> int:
    period = (last_day - first_day).days
    if period <= 0:
        return 0
    used = max((today - first_day).days, 0)
    left = max(period - used, 0)
    return round(paid_cents * left / period)


@router.get("/me")
def read_me(user: MemberDep):
    rows = (
        admin_client()
        .table("profiles")
        .select("id, full_name, phone, role, memberships(plan_id, status, ends_on)")
        .eq("id", user.id)
        .execute()
        .data
    )
    return rows[0]


@router.patch("/me")
def update_me(body: ProfileUpdate, user: MemberDep):
    result = (
        admin_client().table("profiles").update(body.model_dump()).eq("id", user.id).execute()
    )
    return result.data[0]


@router.put("/me/emergency-contact", status_code=status.HTTP_204_NO_CONTENT)
def set_emergency_contact(body: EmergencyContact, user: MemberDep):
    record = {"member_id": user.id, **body.model_dump()}
    admin_client().table("emergency_contacts").upsert(record).execute()


@router.post("/me/freeze")
def freeze_membership(user: MemberDep):
    db = admin_client()
    rows = (
        db.table("memberships")
        .select("id, price_cents, starts_on, ends_on")
        .eq("member_id", user.id)
        .eq("status", "active")
        .limit(1)
        .execute()
        .data
    )
    if not rows:
        raise HTTPException(status.HTTP_409_CONFLICT, "No active membership to freeze")

    membership = rows[0]
    banked = _banked_value(
        membership["price_cents"],
        date.fromisoformat(membership["starts_on"]),
        date.fromisoformat(membership["ends_on"]),
        date.today(),
    )
    db.table("memberships").update({"status": "frozen", "banked_cents": banked}).eq(
        "id", membership["id"]
    ).execute()
    return {"status": "frozen", "banked_cents": banked}


@router.get("/me/pass")
def member_pass(user: MemberDep):
    buffer = BytesIO()
    qrcode.make(f"ironworks:{user.id}").save(buffer, format="PNG")
    return Response(buffer.getvalue(), media_type="image/png")


@router.get("/{member_id}/check-ins")
def list_check_ins(member_id: str, limit: int = 50):
    return (
        admin_client()
        .table("check_ins")
        .select("door, checked_in_at, profiles(full_name, phone)")
        .eq("member_id", member_id)
        .order("checked_in_at", desc=True)
        .limit(min(limit, 200))
        .execute()
        .data
    )
