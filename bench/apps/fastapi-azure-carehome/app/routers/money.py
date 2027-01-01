from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import current_staff, require_role, resident_in_home
from app.models import PocketMoney, PocketMoneyEntry, RespiteBooking, RespiteUnit, Staff
from app.schemas import PocketMoneyIn, RespiteIn
from app.services import pocket_money

router = APIRouter(prefix="/api", tags=["money"])


@router.get("/residents/{resident_id}/pocket-money")
def show_pocket_money(
    resident_id: int, staff: Staff = Depends(current_staff), db: Session = Depends(get_db)
) -> dict:
    resident = resident_in_home(db, staff, resident_id)
    account = db.get(PocketMoney, resident.id)
    entries = db.scalars(
        select(PocketMoneyEntry)
        .where(PocketMoneyEntry.resident_id == resident.id)
        .order_by(PocketMoneyEntry.id.desc())
        .limit(50)
    )
    return {
        "balance": account.balance if account else 0,
        "entries": [
            {"amount": entry.amount, "reason": entry.reason, "at": entry.created_at}
            for entry in entries
        ],
    }


@router.post("/residents/{resident_id}/pocket-money/spend")
def spend_pocket_money(
    resident_id: int,
    payload: PocketMoneyIn,
    staff: Staff = Depends(current_staff),
    db: Session = Depends(get_db),
) -> dict:
    resident = resident_in_home(db, staff, resident_id)
    try:
        balance = pocket_money.spend(db, resident.id, payload.amount, payload.reason, staff.id)
    except pocket_money.NotEnoughMoney as error:
        raise HTTPException(409, "There is not enough pocket money left") from error
    return {"balance": balance}


@router.post("/residents/{resident_id}/pocket-money/pay-in")
def pay_in_pocket_money(
    resident_id: int,
    payload: PocketMoneyIn,
    staff: Staff = Depends(require_role("manager")),
    db: Session = Depends(get_db),
) -> dict:
    resident = resident_in_home(db, staff, resident_id)
    return {"balance": pocket_money.pay_in(db, resident.id, payload.amount, payload.reason, staff.id)}


@router.get("/respite/units")
def respite_units(
    staff: Staff = Depends(current_staff), db: Session = Depends(get_db)
) -> list[dict]:
    units = db.scalars(select(RespiteUnit).where(RespiteUnit.home_id == staff.home_id))
    return [
        {
            "id": unit.id,
            "name": unit.name,
            "beds_free": unit.beds_free,
            "nightly_rate": unit.nightly_rate,
        }
        for unit in units
    ]


@router.post("/respite/bookings", status_code=201)
def book_respite(
    payload: RespiteIn, staff: Staff = Depends(current_staff), db: Session = Depends(get_db)
) -> dict:
    nightly_rate = db.scalar(
        update(RespiteUnit)
        .where(
            RespiteUnit.id == payload.unit_id,
            RespiteUnit.home_id == staff.home_id,
            RespiteUnit.beds_free > 0,
        )
        .values(beds_free=RespiteUnit.beds_free - 1)
        .returning(RespiteUnit.nightly_rate)
    )
    if nightly_rate is None:
        raise HTTPException(409, "There is no free bed in this unit")
    booking = RespiteBooking(
        unit_id=payload.unit_id,
        guest_name=payload.guest_name,
        contact_email=payload.contact_email,
        starts_on=payload.starts_on,
        nights=payload.nights,
        total=nightly_rate * payload.nights,
    )
    db.add(booking)
    db.commit()
    return {"reference": booking.reference, "total": booking.total}
