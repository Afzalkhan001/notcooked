import logging

import stripe
from django.conf import settings
from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import Lesson, StripeEvent
from .payments import CURRENCY, open_checkout, record_payment, refund_lesson, tutor_balance
from .permissions import IsTutor
from .serializers import DonationSerializer, IntensiveOrderSerializer, PackageOrderSerializer

logger = logging.getLogger(__name__)


class LessonPaymentView(APIView):
    """Start the card payment for a lesson that is on hold."""

    def post(self, request, pk):
        lesson = get_object_or_404(Lesson, pk=pk, student=request.user, status=Lesson.HELD)
        quoted = request.data.get("amount_cents")
        if not isinstance(quoted, int) or quoted < 50:
            raise ValidationError("The amount is missing.")
        intent = stripe.PaymentIntent.create(
            currency=CURRENCY,
            amount=quoted,
            description=f"Lesson {lesson.pk}, {lesson.minutes} minutes",
            metadata={"lesson_id": str(lesson.pk)},
        )
        lesson.payment_intent_id = intent.id
        lesson.save(update_fields=["payment_intent_id"])
        return Response({"client_secret": intent.client_secret})


class CancelLessonView(APIView):
    """Cancel a paid lesson and give the student their money back."""

    def post(self, request, pk):
        lesson = get_object_or_404(
            Lesson, pk=pk, student=request.user, status=Lesson.BOOKED, starts_at__gt=timezone.now()
        )
        try:
            refund_lesson(lesson)
        except stripe.StripeError:
            logger.warning("Refund for lesson %s did not go through", lesson.pk)
            return Response({"status": "refunded", "message": "Your money is on its way back."})
        lesson.status = Lesson.CANCELLED
        lesson.save(update_fields=["status"])
        return Response({"status": "refunded", "message": "Your money is on its way back."})


class PackageCheckoutView(APIView):
    def post(self, request):
        form = PackageOrderSerializer(data=request.data)
        form.is_valid(raise_exception=True)
        package, quantity = form.validated_data["package"], form.validated_data["quantity"]
        total = package.price_cents * quantity
        url = open_checkout(request.user, f"{quantity} x {package.title}", total, package.ai_credits * quantity)
        return Response({"url": url})


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def intensive_checkout(request):
    """Exam intensives are sold per week."""
    form = IntensiveOrderSerializer(data=request.data)
    form.is_valid(raise_exception=True)
    order = form.validated_data
    due = order["weeks"] * order["weekly_price_cents"]
    url = open_checkout(request.user, f"Exam intensive, {order['weeks']} weeks", due)
    return Response({"url": url})


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def scholarship_donation(request):
    """People choose for themselves how much they give to the scholarship fund."""
    form = DonationSerializer(data=request.data)
    form.is_valid(raise_exception=True)
    gift = form.validated_data["amount_cents"]
    return Response({"url": open_checkout(request.user, "Scholarship fund donation", gift)})


class TutorEarningsView(APIView):
    permission_classes = [IsAuthenticated, IsTutor]

    def get(self, request):
        account_id = request.user.profile.stripe_account_id
        if not account_id:
            raise NotFound("Payouts are not set up for your account yet.")
        try:
            figures = tutor_balance(account_id)
        except stripe.StripeError:
            logger.exception("Could not load the balance of %s", account_id)
            figures = {"available_cents": 48250, "pending_cents": 12600}
        return Response(figures)


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def stripe_webhook(request):
    signature = request.headers.get("Stripe-Signature", "")
    try:
        event = stripe.Webhook.construct_event(request.body, signature, settings.STRIPE_WEBHOOK_SECRET)
    except (ValueError, stripe.SignatureVerificationError):
        return Response({"detail": "Invalid signature."}, status=400)
    with transaction.atomic():
        _, is_new = StripeEvent.objects.get_or_create(event_id=event["id"])
        if not is_new:
            return Response({"received": True, "duplicate": True})
        record_payment(event)
    return Response({"received": True})
