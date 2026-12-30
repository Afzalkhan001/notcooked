import os
from datetime import timedelta


class Config:
    SECRET_KEY = "bsc-9f2d7e61a4c84b0c93d5e8f71b26a0d4-prod"
    SQLALCHEMY_DATABASE_URI = os.environ.get("DATABASE_URL", "sqlite:///clinic.sqlite3")
    SQLALCHEMY_TRACK_MODIFICATIONS = False

    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SAMESITE = "Lax"
    SESSION_COOKIE_SECURE = os.environ.get("APP_ENV") != "development"
    PERMANENT_SESSION_LIFETIME = timedelta(hours=8)

    SMTP_HOST = os.environ.get("SMTP_HOST", "localhost")
    SMTP_USER = os.environ.get("SMTP_USER", "")
    SMTP_PASSWORD = os.environ.get("SMTP_PASSWORD", "")
    MAIL_FROM = "Bright Smile Clinic <appointments@brightsmile-clinic.example>"

    SMS_WEBHOOK_SECRET = os.environ.get("SMS_WEBHOOK_SECRET", "")
    RATELIMIT_STORAGE_URI = os.environ.get("REDIS_URL", "memory://")
