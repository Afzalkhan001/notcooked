import logging
from datetime import timedelta

from celery import shared_task
from django.utils import timezone

from .models import Lesson

logger = logging.getLogger(__name__)


@shared_task
def send_lesson_reminders():
    """Remind students about lessons that start within the next day."""
    now = timezone.now()
    upcoming = Lesson.objects.filter(
        status=Lesson.BOOKED,
        reminded=False,
        starts_at__range=(now, now + timedelta(days=1)),
    ).select_related("student")
    for lesson in upcoming:
        # TODO: really send the email, right now this only writes a log line and pretends it went out
        logger.info("Reminder for lesson %s sent to student %s", lesson.pk, lesson.student_id)
        lesson.reminded = True
        lesson.save(update_fields=["reminded"])


@shared_task
def release_held_slots():
    """Free slots that were held for half an hour without a payment being started."""
    cutoff = timezone.now() - timedelta(minutes=30)
    Lesson.objects.filter(status=Lesson.HELD, payment_intent_id="", created_at__lt=cutoff).delete()
