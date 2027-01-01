import hashlib
import hmac
import time

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app import store
from app.config import settings
from app.db import get_db
from app.deps import GatewayCaller, gateway_caller
from app.models import Home, Notice, RespiteUnit
from app.schemas import PharmacyDelivery

router = APIRouter(prefix="/api", tags=["partners"])

SIGNATURE_SECONDS = 300


@router.get("/homes")
def public_homes(db: Session = Depends(get_db)) -> list[dict]:
    cached = store.get_json("homes:website")
    if cached is not None:
        return cached
    homes = [
        {"name": home.name, "phone": home.phone, "visiting_hours": home.visiting_hours}
        for home in db.scalars(select(Home).order_by(Home.name))
    ]
    store.put_json("homes:website", homes, 3600)
    return homes


@router.get("/partners/occupancy")
def occupancy(
    caller: GatewayCaller = Depends(gateway_caller), db: Session = Depends(get_db)
) -> dict:
    if caller.role == "commissioner":
        rows = db.execute(
            select(Home.name, RespiteUnit.name, RespiteUnit.beds_free)
            .join(RespiteUnit, RespiteUnit.home_id == Home.id)
            .order_by(Home.name, RespiteUnit.name)
        ).all()
        units = [{"home": home, "unit": unit, "beds_free": free} for home, unit, free in rows]
        return {"organisation": caller.organisation, "units": units}
    total = db.scalar(select(func.coalesce(func.sum(RespiteUnit.beds_free), 0)))
    return {"organisation": caller.organisation, "beds_free": total}


def check_pharmacy_signature(request: Request, body: bytes) -> None:
    sent_at = request.headers.get("X-Pharmacy-Timestamp", "")
    signature = request.headers.get("X-Pharmacy-Signature", "")
    if not sent_at.isdecimal() or abs(time.time() - int(sent_at)) > SIGNATURE_SECONDS:
        raise HTTPException(401, "Signature is too old")
    expected = hmac.new(
        settings.pharmacy_webhook_secret.encode(), f"{sent_at}.".encode() + body, hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(expected.encode(), signature.encode()):
        raise HTTPException(401, "Signature does not match")


def save_delivery(db: Session, delivery: PharmacyDelivery) -> bool:
    if db.get(Home, delivery.home_id) is None:
        return False
    key = f"pharmacy-delivery:{delivery.delivery_id}"
    if not store.first_time(key, 86400):
        return True
    db.add(
        Notice(
            home_id=delivery.home_id,
            author="Pharmacy",
            body=f"{delivery.item_count} items arrive on {delivery.due_on:%d %B}.",
        )
    )
    try:
        db.commit()
    except SQLAlchemyError:
        store.forget(key)
        raise
    return True


@router.post("/partners/pharmacy")
async def pharmacy_delivery(request: Request, db: Session = Depends(get_db)) -> dict:
    body = await request.body()
    check_pharmacy_signature(request, body)
    try:
        delivery = PharmacyDelivery.model_validate_json(body)
    except ValidationError as error:
        raise HTTPException(422, "The delivery could not be read") from error
    if not await run_in_threadpool(save_delivery, db, delivery):
        raise HTTPException(404, "Home not found")
    return {"received": True}
