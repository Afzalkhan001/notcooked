from django.conf import settings
from django.core.validators import FileExtensionValidator, MaxValueValidator, MinValueValidator
from django.db import models

from .storage import AvatarStorage, IdentityDocumentStorage


class Profile(models.Model):
    STUDENT = "student"
    TUTOR = "tutor"
    ROLES = [(STUDENT, "Student"), (TUTOR, "Tutor")]

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="profile")
    role = models.CharField(max_length=10, choices=ROLES, default=STUDENT)
    display_name = models.CharField(max_length=80)
    bio = models.TextField(blank=True)
    avatar = models.FileField(
        upload_to="avatars/%Y/",
        storage=AvatarStorage,
        blank=True,
        validators=[FileExtensionValidator(["jpg", "jpeg", "png", "webp"])],
    )
    hourly_rate_cents = models.PositiveIntegerField(
        default=4000, validators=[MinValueValidator(500), MaxValueValidator(50000)]
    )
    ai_credits = models.PositiveIntegerField(default=3)
    verified_at = models.DateTimeField(null=True, blank=True)
    stripe_account_id = models.CharField(max_length=80, blank=True)


class Lesson(models.Model):
    HELD = "held"
    BOOKED = "booked"
    CANCELLED = "cancelled"
    STATUSES = [(HELD, "Held"), (BOOKED, "Booked"), (CANCELLED, "Cancelled")]
    LENGTHS = [(30, "30 minutes"), (45, "45 minutes"), (60, "1 hour"), (90, "1.5 hours")]

    student = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="lessons_taken")
    tutor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="lessons_given")
    starts_at = models.DateTimeField()
    minutes = models.PositiveSmallIntegerField(choices=LENGTHS, default=60)
    price_cents = models.PositiveIntegerField()
    status = models.CharField(max_length=10, choices=STATUSES, default=HELD)
    payment_intent_id = models.CharField(max_length=80, blank=True)
    notes = models.TextField(blank=True)
    recap = models.TextField(blank=True)
    reminded = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["starts_at"]


class IdentityDocument(models.Model):
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="identity_documents")
    file = models.FileField(
        upload_to="identity/%Y/%m/",
        storage=IdentityDocumentStorage,
        validators=[FileExtensionValidator(["pdf", "jpg", "jpeg", "png"])],
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]


class LessonPackage(models.Model):
    title = models.CharField(max_length=120)
    price_cents = models.PositiveIntegerField()
    ai_credits = models.PositiveIntegerField(default=0)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["price_cents"]


class Purchase(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="purchases")
    label = models.CharField(max_length=160)
    amount_cents = models.PositiveIntegerField()
    ai_credits = models.PositiveIntegerField(default=0)
    stripe_session_id = models.CharField(max_length=120, unique=True)
    paid_at = models.DateTimeField(null=True, blank=True)


class StripeEvent(models.Model):
    event_id = models.CharField(max_length=120, unique=True)
    received_at = models.DateTimeField(auto_now_add=True)
