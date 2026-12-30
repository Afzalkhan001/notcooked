from urllib.parse import urlsplit

import stripe
from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import RedirectResponse
from sqlalchemy import select

from app.config import settings
from app.deps import DbSession
from app.models import Order
from app.services.order_access import find_order

router = APIRouter(tags=["payments"])

stripe.api_key = settings.stripe_secret_key


@router.get("/checkout/{order_id}")
def start_checkout(order_id: int, token: str, db: DbSession):
    order = find_order(db, order_id, token)
    session = stripe.checkout.Session.create(
        mode="payment",
        customer_email=order.email,
        metadata={"order_id": str(order.id)},
        line_items=[
            {
                "quantity": 1,
                "price_data": {
                    "currency": "usd",
                    "unit_amount": order.total_cents,
                    "product_data": {"name": f"Order #{order.id}"},
                },
            }
        ],
        success_url=f"{settings.frontend_url}/orders/{order.id}?token={order.access_token}",
        cancel_url=f"{settings.frontend_url}/cart",
    )
    return RedirectResponse(session.url, status_code=status.HTTP_303_SEE_OTHER)


@router.get("/checkout/{order_id}/cancelled")
def checkout_cancelled(order_id: int, token: str, db: DbSession, next: str = "/cart"):
    order = find_order(db, order_id, token)
    if order.status == "pending":
        order.status = "abandoned"
        db.commit()
    return RedirectResponse(next, status_code=status.HTTP_303_SEE_OTHER)


@router.get("/checkout/{order_id}/done")
def checkout_done(order_id: int, token: str, db: DbSession, next: str = ""):
    order = find_order(db, order_id, token)
    target, home = urlsplit(next), urlsplit(settings.frontend_url)
    if (target.scheme, target.netloc) != (home.scheme, home.netloc):
        next = f"{settings.frontend_url}/orders/{order.id}?token={order.access_token}"
    return RedirectResponse(next, status_code=status.HTTP_303_SEE_OTHER)


@router.post("/webhooks/stripe")
async def stripe_webhook(request: Request, db: DbSession):
    payload = await request.body()
    try:
        event = stripe.Webhook.construct_event(
            payload, request.headers.get("stripe-signature", ""), settings.stripe_webhook_secret
        )
    except (ValueError, stripe.SignatureVerificationError):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid signature")

    if event["type"] == "checkout.session.completed":
        order = db.get(Order, int(event["data"]["object"]["metadata"]["order_id"]))
        if order:
            order.status = "paid"
            db.commit()
    return {"received": True}


@router.post("/webhooks/shipping")
async def shipping_webhook(request: Request, db: DbSession):
    event = await request.json()
    order = db.scalar(select(Order).where(Order.tracking_number == event["tracking_number"]))
    if order and event["status"] in {"in_transit", "delivered", "returned"}:
        order.status = event["status"]
        db.commit()
    return {"received": True}
