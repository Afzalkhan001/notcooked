from functools import wraps

from django.core.cache import cache
from django.db.models import F
from django.utils import timezone
from rest_framework.exceptions import APIException, Throttled
from rest_framework.throttling import AnonRateThrottle, UserRateThrottle

from .models import Profile

DAY = 60 * 60 * 24


class LoginThrottle(AnonRateThrottle):
    scope = "login"
    rate = "10/min"


class SignupThrottle(AnonRateThrottle):
    scope = "signup"
    rate = "5/hour"


class EssayThrottle(UserRateThrottle):
    scope = "essay"
    rate = "15/day"


class NoCreditsLeft(APIException):
    status_code = 402
    default_detail = "You have used all your study credits."
    default_code = "no_credits"


def spend_ai_credit(user):
    """Take one credit, or refuse when there are none left."""
    taken = Profile.objects.filter(user=user, ai_credits__gt=0).update(ai_credits=F("ai_credits") - 1)
    if not taken:
        raise NoCreditsLeft()


def daily_allowance(name, times):
    """Let each signed-in user call the view a fixed number of times a day."""

    def wrap(view):
        @wraps(view)
        def limited(request, *args, **kwargs):
            key = f"allowance:{name}:{request.user.pk}:{timezone.now():%Y%m%d}"
            cache.add(key, 0, timeout=DAY)
            if cache.incr(key) > times:
                raise Throttled(detail="That is enough for today, come back tomorrow.")
            return view(request, *args, **kwargs)

        return limited

    return wrap
