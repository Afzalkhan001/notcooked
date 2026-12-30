from datetime import date

from fastapi import APIRouter, Depends, HTTPException, status

from app.db import admin_client
from app.deps import require_staff
from app.services.plans import prorated_credit

router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(require_staff)])


@router.get("/members")
def list_members(offset: int = 0):
    return (
        admin_client()
        .table("profiles")
        .select("id, full_name, phone, role, memberships(plan_id, status, ends_on)")
        .order("full_name")
        .range(offset, offset + 49)
        .execute()
        .data
    )


@router.get("/members/{member_id}/emergency-contact")
def emergency_contact(member_id: str):
    rows = (
        admin_client()
        .table("emergency_contacts")
        .select("name, phone, relationship")
        .eq("member_id", member_id)
        .execute()
        .data
    )
    if not rows:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No emergency contact on file")
    return rows[0]


@router.post("/memberships/{membership_id}/cancel")
def cancel_membership(membership_id: str):
    db = admin_client()
    rows = db.table("memberships").select("*").eq("id", membership_id).execute().data
    if not rows:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Membership not found")

    refund = prorated_credit(
        rows[0]["price_cents"],
        date.fromisoformat(rows[0]["starts_on"]),
        date.fromisoformat(rows[0]["ends_on"]),
        date.today(),
    )
    db.table("memberships").update({"status": "cancelled"}).eq("id", membership_id).execute()
    return {"status": "cancelled", "refund_cents": refund}
