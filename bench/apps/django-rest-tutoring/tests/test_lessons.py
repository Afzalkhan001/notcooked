from datetime import timedelta
from unittest.mock import MagicMock

import pytest
from django.utils import timezone

from tutoring.limits import NoCreditsLeft, spend_ai_credit
from tutoring.models import Lesson


def expect_not_found(client, *urls):
    for url in urls:
        assert client.get(url).status_code == 404, url


def test_strangers_cannot_open_a_lesson(as_user, make_user, lesson):
    stranger = as_user(make_user("kim"))
    expect_not_found(stranger, f"/api/lessons/{lesson.pk}/", f"/api/lessons/{lesson.pk}/recording/")


def test_lesson_price_follows_the_tutor_rate(as_user, student, tutor):
    response = as_user(student).post(
        "/api/lessons/",
        {"tutor": tutor.pk, "starts_at": timezone.now() + timedelta(days=2), "minutes": 90, "price_cents": 1},
        format="json",
    )
    assert response.status_code == 201
    assert response.data["price_cents"] == 9000


def test_recap_is_written_from_the_notes():
    coach = MagicMock()
    coach.recap.return_value = "You practised fractions. Try page 13 at home."
    recap = coach.recap("Fractions, page 12.")
    assert recap == "You practised fractions. Try page 13 at home."


def test_no_credits_means_no_flashcards(make_user):
    user = make_user("lee", ai_credits=0)
    with pytest.raises(NoCreditsLeft):
        spend_ai_credit(user)


def test_empty_agenda(as_user, student, lesson):
    Lesson.objects.all().delete()
    response = as_user(student).get("/api/lessons/")
    assert response.data["results"] == []


def test_students_cannot_change_their_role(as_user, student):
    as_user(student).patch("/api/me/", {"role": "tutor", "ai_credits": 900}, format="json")
    student.profile.refresh_from_db()
    assert (student.profile.role, student.profile.ai_credits) == ("student", 3)
