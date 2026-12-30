"""All settings come from the environment, see the .env file on the server."""

import os


class Config:
    SECRET_KEY = os.environ["SECRET_KEY"]
    SQLALCHEMY_DATABASE_URI = os.environ["DATABASE_URL"]

    SESSION_COOKIE_SECURE = os.environ.get("INSECURE_COOKIES") != "1"
    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SAMESITE = "Lax"

    RATELIMIT_STORAGE_URI = os.environ.get("REDIS_URL", "memory://")

    STRIPE_KEY = os.environ.get("STRIPE_KEY", "")
    STRIPE_WEBHOOK_SECRET = os.environ.get("STRIPE_WEBHOOK_SECRET", "")

    GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "")
    GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")

    LAB_URL = os.environ.get("LAB_URL", "")
    LAB_KEY = os.environ.get("LAB_KEY", "")
    TEXT_URL = os.environ.get("TEXT_URL", "")
    TEXT_KEY = os.environ.get("TEXT_KEY", "")

    DOCUMENT_BUCKET = os.environ.get("DOCUMENT_BUCKET", "clinic-patient-documents")
