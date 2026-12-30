import stripe
from django.conf import settings
from django.db.models import F
from django.utils import timezone

from .models import Lesson, Profile, Purchase

stripe.api_key = settings.STRIPE_SECRET_KEY

CURRENCY = "eur"


def open_checkout(user, label, total_cents, ai_credits=0):
    """Create a Stripe Checkout page and remember what it was for."""
    session = stripe.checkout.Session.create(
        mode="payment",
        client_reference_id=str(user.pk),
        line_items=[
            {
                "quantity": 1,
                "price_data": {
                    "currency": CURRENCY,
                    "unit_amount": total_cents,
                    "product_data": {"name": label},
                },
            }
        ],
        success_url=f"{settings.SITE_URL}/payments/thanks",
        cancel_url=f"{settings.SITE_URL}/payments",
    )
    Purchase.objects.create(
        user=user,
        label=label,
        amount_cents=total_cents,
        ai_credits=ai_credits,
        stripe_session_id=session.id,
    )
    return session.url


def refund_lesson(lesson):
    return stripe.Refund.create(
        payment_intent=lesson.payment_intent_id,
        idempotency_key=f"refund-lesson-{lesson.pk}",
    )


def tutor_balance(account_id):
    balance = stripe.Balance.retrieve(stripe_account=account_id)
    return {
        "available_cents": sum(part["amount"] for part in balance["available"]),
        "pending_cents": sum(part["amount"] for part in balance["pending"]),
    }


def record_payment(event):
    """Apply a verified Stripe event to our own records."""
    paid = event["data"]["object"]
    if event["type"] == "checkout.session.completed" and paid["payment_status"] == "paid":
        purchase = (
            Purchase.objects.select_for_update()
            .filter(stripe_session_id=paid["id"], paid_at__isnull=True)
            .first()
        )
        if purchase:
            purchase.paid_at = timezone.now()
            purchase.save(update_fields=["paid_at"])
            Profile.objects.filter(user_id=purchase.user_id).update(
                ai_credits=F("ai_credits") + purchase.ai_credits
            )
    elif event["type"] == "payment_intent.succeeded":
        lesson_id = paid["metadata"].get("lesson_id")
        if lesson_id:
            Lesson.objects.filter(pk=lesson_id, status=Lesson.HELD).update(
                status=Lesson.BOOKED, payment_intent_id=paid["id"]
            )
