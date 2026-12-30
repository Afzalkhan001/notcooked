import secrets
from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy import select

from app.config import settings
from app.deps import CurrentUser, DbSession, limiter
from app.models import PasswordReset, User
from app.schemas import Credentials, CustomerOut, ForgotPassword, ResetPassword
from app.security import create_access_token, hash_password, hash_token, verify_password
from app.services.emails import send_email

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/register", status_code=status.HTTP_201_CREATED)
@limiter.limit("5/minute")
def register(request: Request, body: Credentials, db: DbSession):
    if db.scalar(select(User).where(User.email == body.email.lower())):
        raise HTTPException(status.HTTP_409_CONFLICT, "That email is already registered")
    user = User(email=body.email.lower(), password_hash=hash_password(body.password))
    db.add(user)
    db.commit()
    return {"access_token": create_access_token(user.id), "token_type": "bearer"}


@router.post("/login")
def login(form: Annotated[OAuth2PasswordRequestForm, Depends()], db: DbSession):
    user = db.scalar(select(User).where(User.email == form.username.lower()))
    if user is None or not verify_password(form.password, user.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Wrong email or password")
    return {"access_token": create_access_token(user.id), "token_type": "bearer"}


@router.post("/forgot-password", status_code=status.HTTP_202_ACCEPTED)
@limiter.limit("3/minute")
def forgot_password(request: Request, body: ForgotPassword, db: DbSession, tasks: BackgroundTasks):
    user = db.scalar(select(User).where(User.email == body.email.lower()))
    if user:
        token = secrets.token_urlsafe(32)
        expires_at = datetime.now(timezone.utc) + timedelta(hours=1)
        db.add(PasswordReset(token_hash=hash_token(token), user_id=user.id, expires_at=expires_at))
        db.commit()
        link = f"{settings.frontend_url}/reset-password?token={token}"
        tasks.add_task(send_email, user.email, "Reset your password", f"Choose a new password here: {link}")
    return {"detail": "If that email exists, a link is on its way"}


@router.post("/reset-password")
@limiter.limit("5/minute")
def reset_password(request: Request, body: ResetPassword, db: DbSession):
    reset = db.get(PasswordReset, hash_token(body.token))
    if reset is None or reset.expires_at < datetime.now(timezone.utc):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This link has expired")
    db.get_one(User, reset.user_id).password_hash = hash_password(body.password)
    db.delete(reset)
    db.commit()
    return {"detail": "Password updated"}


@router.get("/me", response_model=CustomerOut)
def me(user: CurrentUser):
    return user
