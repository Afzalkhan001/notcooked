from datetime import date, timedelta

import stripe
from fastapi import APIRouter, HTTPException, Request, status

from app.config import get_settings
from app.db import admin_client
from app.deps import MemberDep
from app.schemas import CheckoutRequest
from app.services.plans import PLANS, prorated_credit, signup_fee_cents

router = APIRouter(prefix="/billing", tags=["billing"])


@router.post("/checkout")
def create_checkout(body: CheckoutRequest, user: MemberDep):
    plan = PLANS.get(body.plan_id)
    if plan is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown plan")

    current = (
        admin_client()
        .table("memberships")
        .select("price_cents, starts_on, ends_on")
        .eq("member_id", user.id)
        .eq("status", "active")
        .limit(1)
        .execute()
        .data
    )
    if current:
        credit = prorated_credit(
            current[0]["price_cents"],
            date.fromisoformat(current[0]["starts_on"]),
            date.fromisoformat(current[0]["ends_on"]),
            date.today(),
        )
        amount = max(plan.price_cents - credit, 50)
    else:
        amount = plan.price_cents + signup_fee_cents(plan)

    settings = get_settings()
    session = stripe.checkout.Session.create(
        api_key=settings.stripe_secret_key,
        mode="payment",
        line_items=[
            {
                "quantity": 1,
                "price_data": {
                    "currency": "usd",
                    "unit_amount": amount,
                    "product_data": {"name": plan.name},
                },
            }
        ],
        metadata={"member_id": user.id, "plan_id": body.plan_id},
        success_url=f"{settings.app_url}/welcome",
        cancel_url=f"{settings.app_url}/plans",
    )
    return {"url": session.url}


@router.post("/webhook")
async def stripe_webhook(request: Request):
    payload = await request.body()
    try:
        event = stripe.Webhook.construct_event(
            payload,
            request.headers.get("stripe-signature", ""),
            get_settings().stripe_webhook_secret,
        )
    except (ValueError, stripe.SignatureVerificationError) as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid signature") from exc

    if event["type"] == "checkout.session.completed":
        metadata = event["data"]["object"]["metadata"]
        plan = PLANS[metadata["plan_id"]]
        today = date.today()
        db = admin_client()
        db.table("memberships").update({"status": "cancelled"}).eq(
            "member_id", metadata["member_id"]
        ).eq("status", "active").execute()
        db.table("memberships").insert(
            {
                "member_id": metadata["member_id"],
                "plan_id": metadata["plan_id"],
                "price_cents": plan.price_cents,
                "starts_on": today.isoformat(),
                "ends_on": (today + timedelta(days=plan.days)).isoformat(),
            }
        ).execute()
    return {"received": True}
