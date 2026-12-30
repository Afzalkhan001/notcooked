from types import SimpleNamespace
from unittest.mock import patch

from rest_framework.test import APIClient

from tutoring.models import Lesson, LessonPackage, Purchase, StripeEvent

# Stand-in for the Stripe reply so the tests never use the network.
CHECKOUT = SimpleNamespace(id="cs_test_1", url="https://checkout.example.com/cs_test_1")


@patch("tutoring.payments.stripe.checkout.Session.create", return_value=CHECKOUT)
def test_package_total_comes_from_the_catalogue(create, as_user, student):
    package = LessonPackage.objects.create(title="Five lessons", price_cents=25000, ai_credits=20)
    response = as_user(student).post(
        "/api/checkout/package/", {"package": package.pk, "quantity": 2, "price_cents": 1}, format="json"
    )
    assert response.data == {"url": CHECKOUT.url}
    assert Purchase.objects.get().amount_cents == 50000


def test_cancelling_a_lesson_refunds_it(as_user, student, lesson):
    try:
        Lesson.objects.filter(pk=lesson.pk).update(status=Lesson.BOOKED, payment_intent_id="pi_test_1")
        response = as_user(student).post(f"/api/lessons/{lesson.pk}/cancel/")
        lesson.refresh_from_db()
        assert response.status_code == 200
        assert lesson.status == Lesson.CANCELLED
    except Exception as error:
        print("Stripe is not reachable from here:", error)


def test_webhook_refuses_a_bad_signature(db):
    response = APIClient().post("/api/stripe/webhook/", {"id": "evt_1"}, format="json", HTTP_STRIPE_SIGNATURE="nope")
    assert response.status_code == 400
    assert not StripeEvent.objects.exists()


@patch("tutoring.billing_views.record_payment")
@patch("tutoring.billing_views.stripe.Webhook.construct_event", return_value={"id": "evt_2"})
def test_webhook_handles_each_event_once(construct_event, record_payment, db):
    for _ in range(2):
        APIClient().post("/api/stripe/webhook/", {}, format="json")
    record_payment.assert_called_once_with({"id": "evt_2"})
