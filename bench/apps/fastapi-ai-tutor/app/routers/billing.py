import logging

import stripe
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.deps import current_user, require_admin
from app.models import Payment, User
from app.schemas import PackCheckout, PlanCheckout, TipCheckout
from app.services.catalog import PACKS, PLANS

router = APIRouter(prefix="/billing", tags=["billing"])
log = logging.getLogger("tutor.billing")
settings = get_settings()
stripe.api_key = settings.stripe_secret_key


def _open_checkout(db: Session, user: User, name: str, amount: int, kind: str, ref: str) -> str:
    session = stripe.checkout.Session.create(
        mode="payment",
        customer_email=user.email,
        line_items=[
            {
                "price_data": {
                    "currency": "usd",
                    "unit_amount": amount,
                    "product_data": {"name": name},
                },
                "quantity": 1,
            }
        ],
        metadata={"user_id": str(user.id), "kind": kind, "ref": ref},
        success_url=f"{settings.frontend_url}/billing/done",
        cancel_url=f"{settings.frontend_url}/billing",
    )
    db.add(Payment(user_id=user.id, stripe_session_id=session.id, kind=kind, amount_cents=amount))
    db.commit()
    return session.url


@router.post("/checkout/plan")
def checkout_plan(body: PlanCheckout, db: Session = Depends(get_db), user: User = Depends(current_user)):
    plan = PLANS.get(body.plan_id)
    if plan is None:
        raise HTTPException(404, "Unknown plan")
    return {"url": _open_checkout(db, user, plan.name, plan.price_cents, "plan", plan.id)}


@router.post("/checkout/lesson-pack")
def checkout_pack(body: PackCheckout, db: Session = Depends(get_db), user: User = Depends(current_user)):
    pack = PACKS.get(body.pack_id)
    if pack is None:
        raise HTTPException(404, "Unknown pack")
    return {"url": _open_checkout(db, user, pack.name, body.amount_cents, "pack", pack.id)}


@router.post("/tip")
def tip(body: TipCheckout, db: Session = Depends(get_db), user: User = Depends(current_user)):
    url = _open_checkout(db, user, "Tip for the tutor team", body.amount_cents, "tip", "tip")
    return {"url": url}


@router.post("/webhook")
async def webhook(request: Request, db: Session = Depends(get_db)):
    payload = await request.body()
    try:
        event = stripe.Webhook.construct_event(
            payload, request.headers.get("stripe-signature", ""), settings.stripe_webhook_secret
        )
    except (ValueError, stripe.SignatureVerificationError):
        raise HTTPException(400, "Bad signature")

    if event["type"] == "checkout.session.completed":
        data = event["data"]["object"]
        payment = db.scalar(select(Payment).where(Payment.stripe_session_id == data["id"]))
        if payment and payment.status == "pending":
            payment.status = "paid"
            payment.payment_intent_id = data.get("payment_intent")
            user = db.get(User, payment.user_id)
            ref = data["metadata"].get("ref")
            if payment.kind == "plan":
                user.plan = ref
            elif payment.kind == "pack":
                user.credits += PACKS[ref].credits
            db.commit()
    return {"received": True}


@router.post("/refund/{payment_id}")
def refund(payment_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    payment = db.get(Payment, payment_id)
    if payment is None or payment.payment_intent_id is None:
        raise HTTPException(404, "Payment not found")
    try:
        stripe.Refund.create(payment_intent=payment.payment_intent_id)
    except stripe.StripeError as exc:
        log.error("Refund failed: %s", exc)
        return {"status": "refunded", "payment_id": payment.id}
    payment.status = "refunded"
    db.commit()
    return {"status": "refunded", "payment_id": payment.id}
