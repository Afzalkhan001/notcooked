from datetime import timedelta

import pytest
from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APIClient

from tutoring.models import Lesson, Profile


@pytest.fixture(autouse=True)
def local_cache(settings):
    settings.CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}


@pytest.fixture
def make_user(db):
    def make(username, role=Profile.STUDENT, **extra):
        user = get_user_model().objects.create_user(username)
        Profile.objects.create(user=user, display_name=username.title(), role=role, **extra)
        return user

    return make


@pytest.fixture
def student(make_user):
    return make_user("sam")


@pytest.fixture
def tutor(make_user):
    return make_user("toni", role=Profile.TUTOR, verified_at=timezone.now(), hourly_rate_cents=6000)


@pytest.fixture
def lesson(student, tutor):
    return Lesson.objects.create(
        student=student,
        tutor=tutor,
        starts_at=timezone.now() + timedelta(days=3),
        price_cents=6000,
        notes="Fractions, page 12.",
    )


@pytest.fixture
def as_user():
    def sign_in(user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    return sign_in
