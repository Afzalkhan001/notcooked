import django.core.validators
import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models

import tutoring.storage


class Migration(migrations.Migration):
    initial = True

    dependencies = [migrations.swappable_dependency(settings.AUTH_USER_MODEL)]

    operations = [
        migrations.CreateModel(
            name="LessonPackage",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("title", models.CharField(max_length=120)),
                ("price_cents", models.PositiveIntegerField()),
                ("ai_credits", models.PositiveIntegerField(default=0)),
                ("active", models.BooleanField(default=True)),
            ],
            options={"ordering": ["price_cents"]},
        ),
        migrations.CreateModel(
            name="StripeEvent",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("event_id", models.CharField(max_length=120, unique=True)),
                ("received_at", models.DateTimeField(auto_now_add=True)),
            ],
        ),
        migrations.CreateModel(
            name="Profile",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                (
                    "role",
                    models.CharField(
                        choices=[("student", "Student"), ("tutor", "Tutor")], default="student", max_length=10
                    ),
                ),
                ("display_name", models.CharField(max_length=80)),
                ("bio", models.TextField(blank=True)),
                (
                    "avatar",
                    models.FileField(
                        blank=True,
                        storage=tutoring.storage.AvatarStorage,
                        upload_to="avatars/%Y/",
                        validators=[
                            django.core.validators.FileExtensionValidator(["jpg", "jpeg", "png", "webp"])
                        ],
                    ),
                ),
                (
                    "hourly_rate_cents",
                    models.PositiveIntegerField(
                        default=4000,
                        validators=[
                            django.core.validators.MinValueValidator(500),
                            django.core.validators.MaxValueValidator(50000),
                        ],
                    ),
                ),
                ("ai_credits", models.PositiveIntegerField(default=3)),
                ("verified_at", models.DateTimeField(blank=True, null=True)),
                ("stripe_account_id", models.CharField(blank=True, max_length=80)),
                (
                    "user",
                    models.OneToOneField(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="profile",
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
            ],
        ),
        migrations.CreateModel(
            name="Lesson",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("starts_at", models.DateTimeField()),
                (
                    "minutes",
                    models.PositiveSmallIntegerField(
                        choices=[(30, "30 minutes"), (45, "45 minutes"), (60, "1 hour"), (90, "1.5 hours")],
                        default=60,
                    ),
                ),
                ("price_cents", models.PositiveIntegerField()),
                (
                    "status",
                    models.CharField(
                        choices=[("held", "Held"), ("booked", "Booked"), ("cancelled", "Cancelled")],
                        default="held",
                        max_length=10,
                    ),
                ),
                ("payment_intent_id", models.CharField(blank=True, max_length=80)),
                ("notes", models.TextField(blank=True)),
                ("recap", models.TextField(blank=True)),
                ("reminded", models.BooleanField(default=False)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                (
                    "student",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="lessons_taken",
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
                (
                    "tutor",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="lessons_given",
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
            ],
            options={"ordering": ["starts_at"]},
        ),
        migrations.CreateModel(
            name="IdentityDocument",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                (
                    "file",
                    models.FileField(
                        storage=tutoring.storage.IdentityDocumentStorage,
                        upload_to="identity/%Y/%m/",
                        validators=[
                            django.core.validators.FileExtensionValidator(["pdf", "jpg", "jpeg", "png"])
                        ],
                    ),
                ),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                (
                    "owner",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="identity_documents",
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
            ],
            options={"ordering": ["-created_at"]},
        ),
        migrations.CreateModel(
            name="Purchase",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("label", models.CharField(max_length=160)),
                ("amount_cents", models.PositiveIntegerField()),
                ("ai_credits", models.PositiveIntegerField(default=0)),
                ("stripe_session_id", models.CharField(max_length=120, unique=True)),
                ("paid_at", models.DateTimeField(blank=True, null=True)),
                (
                    "user",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="purchases",
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
            ],
        ),
    ]
