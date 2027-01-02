import hashlib
import hmac
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import UUID

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from fastapi import Depends, HTTPException
from fastapi.security import OAuth2PasswordBearer
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Customer, OneTimeToken
from app.settings import settings

limiter = Limiter(key_func=get_remote_address)
hasher = PasswordHasher()
bearer = OAuth2PasswordBearer(tokenUrl="auth/token")
unused_hash = hasher.hash(secrets.token_hex(16))


def password_matches(stored: str | None, password: str) -> bool:
    try:
        return hasher.verify(stored or unused_hash, password) and stored is not None
    except VerificationError:
        return False


def same_text(left: str, right: str) -> bool:
    return hmac.compare_digest(left.encode(), right.encode())


def issue_token(customer: Customer) -> str:
    expires = datetime.now(UTC) + timedelta(hours=settings.token_hours)
    claims = {"sub": str(customer.id), "ver": customer.token_version, "exp": expires}
    return jwt.encode(claims, settings.token_key, algorithm="HS256")


def customer_from_token(db: Session, token: str) -> Customer | None:
    try:
        claims = jwt.decode(token, settings.token_key, algorithms=["HS256"], options={"require": ["exp", "sub"]})
        customer = db.get(Customer, UUID(claims["sub"]))
    except (jwt.InvalidTokenError, ValueError):
        return None
    return customer if customer and customer.token_version == claims.get("ver") else None


def current_customer(
    token: Annotated[str, Depends(bearer)], db: Annotated[Session, Depends(get_db)]
) -> Customer:
    customer = customer_from_token(db, token)
    if customer is None:
        raise HTTPException(401, "Sign in first")
    return customer


def current_staff(customer: Annotated[Customer, Depends(current_customer)]) -> Customer:
    if not customer.is_staff:
        raise HTTPException(403, "Staff only")
    return customer


def new_one_time_token(db: Session, customer: Customer, purpose: str, minutes: int) -> str:
    token = secrets.token_urlsafe(32)
    db.add(
        OneTimeToken(
            token_hash=hashlib.sha256(token.encode()).hexdigest(),
            customer_id=customer.id,
            purpose=purpose,
            expires_at=datetime.now(UTC) + timedelta(minutes=minutes),
        )
    )
    db.commit()
    return token


def use_one_time_token(db: Session, token: str, purpose: str) -> Customer | None:
    customer_id = db.scalar(
        delete(OneTimeToken)
        .where(
            OneTimeToken.token_hash == hashlib.sha256(token.encode()).hexdigest(),
            OneTimeToken.purpose == purpose,
            OneTimeToken.expires_at > datetime.now(UTC),
        )
        .returning(OneTimeToken.customer_id)
    )
    return db.get(Customer, customer_id) if customer_id else None
