import hashlib
import hmac
import secrets
from urllib.parse import urlsplit

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import Response
from itsdangerous import BadSignature, URLSafeTimedSerializer

from app.config import settings

SESSION_COOKIE = "larkfield_session"
SESSION_SECONDS = settings.session_hours * 3600

hasher = PasswordHasher()
serializer = URLSafeTimedSerializer(settings.session_secret, salt="larkfield-session")


def hash_password(password: str) -> str:
    return hasher.hash(password)


# Compared against when the email is unknown, so both answers take as long.
UNKNOWN_ACCOUNT_HASH = hash_password(secrets.token_urlsafe(24))


def password_matches(stored_hash: str | None, password: str) -> bool:
    try:
        hasher.verify(stored_hash or UNKNOWN_ACCOUNT_HASH, password)
    except (VerificationError, InvalidHashError):
        return False
    return stored_hash is not None


def fingerprint(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def new_login_code() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def new_pass_code() -> str:
    return secrets.token_hex(4).upper()


def start_session(response: Response, kind: str, account_id: int, version: int = 1) -> None:
    value = serializer.dumps({"kind": kind, "id": account_id, "version": version})
    response.set_cookie(
        SESSION_COOKIE,
        value,
        max_age=SESSION_SECONDS,
        httponly=True,
        secure=not settings.is_local,
        samesite="lax",
    )


def end_session(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE)


def read_session(value: str | None) -> dict:
    if not value:
        return {}
    try:
        return serializer.loads(value, max_age=SESSION_SECONDS)
    except BadSignature:
        return {}


def csrf_token(session_value: str) -> str:
    key = settings.session_secret.encode()
    return hmac.new(key, f"csrf:{session_value}".encode(), hashlib.sha256).hexdigest()


def local_path(target: str, fallback: str = "/staff") -> str:
    parts = urlsplit(target)
    if parts.scheme or parts.netloc or "\\" in target:
        return fallback
    if not parts.path.startswith("/") or parts.path.startswith("//"):
        return fallback
    return f"{parts.path}?{parts.query}" if parts.query else parts.path
