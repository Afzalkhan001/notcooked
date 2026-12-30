import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = os.environ["SECRET_KEY"]
DEBUG = os.environ.get("DEBUG") == "1"
ALLOWED_HOSTS = os.environ.get("ALLOWED_HOSTS", "localhost").split(",")

INSTALLED_APPS = [
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "rest_framework",
    "rest_framework.authtoken",
    "tutoring",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.common.CommonMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.environ.get("DB_NAME", "tutoring"),
        "USER": os.environ.get("DB_USER", "tutoring"),
        "PASSWORD": os.environ.get("DB_PASSWORD", ""),
        "HOST": os.environ.get("DB_HOST", "localhost"),
    }
}

REDIS_URL = os.environ.get("REDIS_URL", "redis://localhost:6379/0")

CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.redis.RedisCache",
        "LOCATION": REDIS_URL,
    }
}

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator", "OPTIONS": {"min_length": 10}},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
]

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["rest_framework.authentication.TokenAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PAGINATION_CLASS": "rest_framework.pagination.PageNumberPagination",
    "PAGE_SIZE": 25,
    "NUM_PROXIES": 1,
}

CELERY_BROKER_URL = REDIS_URL
CELERY_BEAT_SCHEDULE = {
    "lesson-reminders": {"task": "tutoring.tasks.send_lesson_reminders", "schedule": 900},
    "release-held-slots": {"task": "tutoring.tasks.release_held_slots", "schedule": 300},
}

STRIPE_SECRET_KEY = os.environ.get("STRIPE_SECRET_KEY", "")
STRIPE_WEBHOOK_SECRET = os.environ["STRIPE_WEBHOOK_SECRET"]

OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY", "not-configured")
OPENAI_MODEL = os.environ.get("OPENAI_MODEL", "gpt-4o-mini")

AWS_REGION = os.environ.get("AWS_REGION", "eu-west-1")
AWS_S3_REGION_NAME = AWS_REGION
AVATARS_BUCKET = os.environ.get("AVATARS_BUCKET", "tutoring-avatars")
DOCUMENTS_BUCKET = os.environ.get("DOCUMENTS_BUCKET", "tutoring-documents")
RECORDINGS_BUCKET = os.environ.get("RECORDINGS_BUCKET", "tutoring-recordings")

SITE_URL = os.environ.get("SITE_URL", "https://tutoring.example.com")
EXAM_CALENDAR_URL = os.environ.get("EXAM_CALENDAR_URL", "https://exams.example.com/calendar.json")

SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SECURE_SSL_REDIRECT = os.environ.get("FORCE_HTTPS", "1") == "1"
SECURE_REDIRECT_EXEMPT = [r"^health/$"]
SECURE_HSTS_SECONDS = 31536000

USE_TZ = True
TIME_ZONE = "UTC"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
