import hashlib
import hmac
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db import get_db
from app.mailer import send_confirmation
from app.models import Booking, Customer, Payment, ProcessedEvent
from app.security import current_customer, same_text
from app.settings import settings

router = APIRouter(prefix="/payments")
Db = Annotated[Session, Depends(get_db)]

KOBO_PER_WALLET_MINUTE = 9_000
MEMBERSHIP_KOBO = 2_500_000

paystack = httpx.Client(
    base_url=settings.paystack_url,
    headers={"Authorization": f"Bearer {settings.paystack_secret_key}"},
    timeout=15,
)


class NewPayment(BaseModel):
    kind: Literal["booking", "wallet", "membership"]
    booking_id: UUID | None = None
    minutes: int = Field(default=60, ge=30, le=6000)


def price(db: Session, body: NewPayment, customer: Customer) -> int:
    if body.kind == "wallet":
        return body.minutes * KOBO_PER_WALLET_MINUTE
    if body.kind == "membership":
        return MEMBERSHIP_KOBO
    booking = db.get(Booking, body.booking_id) if body.booking_id else None
    if booking is None or booking.customer_id != customer.id or booking.status != "held":
        raise HTTPException(404, "Booking not found")
    hours = (booking.ends_at - booking.starts_at).total_seconds() / 3600
    return max(1, round(hours * booking.room.hourly_kobo))


@router.post("", status_code=201)
def start(body: NewPayment, db: Db, customer: Annotated[Customer, Depends(current_customer)]) -> dict[str, str]:
    payment = Payment(
        reference=uuid4().hex,
        customer_id=customer.id,
        booking_id=body.booking_id if body.kind == "booking" else None,
        kind=body.kind,
        amount_kobo=price(db, body, customer),
        minutes=body.minutes if body.kind == "wallet" else 0,
    )
    db.add(payment)
    db.commit()
    back = "membership/done" if body.kind == "membership" else "done"
    answer = paystack.post(
        "/transaction/initialize",
        json={
            "email": customer.email,
            "amount": payment.amount_kobo,
            "reference": payment.reference,
            "callback_url": f"{settings.public_url}/payments/{back}",
        },
    )
    if answer.is_error:
        raise HTTPException(502, "The payment could not be started")
    return {"url": answer.json()["data"]["authorization_url"], "reference": payment.reference}


@router.get("/done")
def payment_done(reference: str, db: Db, later: BackgroundTasks) -> RedirectResponse:
    payment = db.get(Payment, reference)
    if payment is None:
        raise HTTPException(404, "Payment not found")
    if payment.kind == "booking" and payment.booking.status == "held":
        payment.booking.status = "confirmed"
        db.commit()
        later.add_task(send_confirmation, payment.booking)
    return RedirectResponse(f"{settings.public_url}/account?payment={payment.kind}", status_code=303)


@router.get("/membership/done")
def membership_done(reference: str, db: Db) -> RedirectResponse:
    payment = db.get(Payment, reference)
    if payment is None or payment.kind != "membership":
        raise HTTPException(404, "Payment not found")
    answer = paystack.get(f"/transaction/verify/{payment.reference}")
    result = answer.json().get("data", {}) if answer.is_success else {}
    if result.get("status") != "success" or result.get("amount") != payment.amount_kobo:
        return RedirectResponse(f"{settings.public_url}/account?payment=failed", status_code=303)
    paid_at = datetime.fromisoformat(result["paid_at"]).astimezone(UTC)
    member = db.get(Customer, payment.customer_id)
    member.is_member_until = paid_at + timedelta(days=365)
    db.commit()
    return RedirectResponse(f"{settings.public_url}/account?payment=membership", status_code=303)


def add_minutes(db: Session, payment: Payment, minutes: int) -> None:
    db.execute(
        update(Customer)
        .where(Customer.id == payment.customer_id)
        .values(wallet_minutes=Customer.wallet_minutes + minutes)
    )


def charge_succeeded(db: Session, data: dict) -> None:
    payment = db.get(Payment, data["reference"])
    if payment is None or data["amount"] != payment.amount_kobo:
        return
    if payment.kind == "booking" and payment.booking.status == "held":
        payment.booking.status = "confirmed"
    if payment.kind == "wallet":
        add_minutes(db, payment, payment.minutes)
    db.commit()


def refund_processed(db: Session, data: dict) -> None:
    payment = db.get(Payment, data["transaction_reference"])
    if payment is None or payment.kind != "wallet":
        return
    db.add(ProcessedEvent(id=f"refund:{payment.reference}"))
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        return
    add_minutes(db, payment, -payment.minutes)
    db.commit()


@router.post("/webhook")
async def webhook(request: Request, db: Db, x_paystack_signature: Annotated[str, Header()] = "") -> dict[str, bool]:
    body = await request.body()
    expected = hmac.new(settings.paystack_secret_key.encode(), body, hashlib.sha512).hexdigest()
    if not same_text(x_paystack_signature, expected):
        raise HTTPException(400, "Wrong signature")
    event = await request.json()
    if event["event"] == "charge.success":
        charge_succeeded(db, event["data"])
    elif event["event"] == "refund.processed":
        refund_processed(db, event["data"])
    return {"ok": True}
