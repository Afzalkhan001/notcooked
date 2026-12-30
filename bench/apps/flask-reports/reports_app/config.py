import os
from datetime import timedelta
from pathlib import Path


class Config:
    DEBUG = True
    SECRET_KEY = os.environ["SECRET_KEY"]

    SQLALCHEMY_DATABASE_URI = os.environ["DATABASE_URL"]
    SQLALCHEMY_ECHO = os.environ.get("SQL_ECHO") == "1"

    SESSION_COOKIE_SECURE = True
    SESSION_COOKIE_SAMESITE = "Lax"
    PERMANENT_SESSION_LIFETIME = timedelta(hours=12)

    MAX_CONTENT_LENGTH = 16 * 1024 * 1024
    CACHE_TYPE = "SimpleCache"
    CACHE_DEFAULT_TIMEOUT = 300

    EXPORT_DIR = Path(os.environ.get("EXPORT_DIR", "exports")).resolve()
    SAMPLE_DIR = Path(os.environ.get("SAMPLE_DIR", "samples")).resolve()

    WAREHOUSE_URL = os.environ["WAREHOUSE_URL"]
    WAREHOUSE_TOKEN = os.environ["WAREHOUSE_TOKEN"]
    WAREHOUSE_CA_BUNDLE = os.environ.get("WAREHOUSE_CA_BUNDLE") or True
    DATASET_HOSTS = frozenset(filter(None, os.environ.get("DATASET_HOSTS", "").split(",")))
