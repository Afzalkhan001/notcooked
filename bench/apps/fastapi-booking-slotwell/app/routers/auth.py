from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db import get_db
from app.mailer import send_link
from app.models import Customer
from app.security import (
    current_staff,
    hasher,
    issue_token,
    limiter,
    new_one_time_token,
    password_matches,
    use_one_time_token,
)
from app.settings import settings

router = APIRouter(prefix="/auth")
Db = Annotated[Session, Depends(get_db)]

PASSWORD_PAGE = """<!doctype html><title>New password</title>
<form><label>New password <input type="password" minlength="10" required></label><button>Save</button></form>
<p role="status"></p>
<script>
document.forms[0].addEventListener('submit', async (event) => {
  event.preventDefault();
  const token = new URLSearchParams(location.search).get('token');
  const password = document.querySelector('input').value;
  const answer = await fetch('/auth/password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, password }),
  });
  document.querySelector('p').textContent = answer.ok ? 'Saved. You can sign in now.' : 'This link has expired.';
});
</script>"""


class NewCustomer(BaseModel):
    email: EmailStr
    name: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=10, max_length=128)


class EmailOnly(BaseModel):
    email: EmailStr


class StaffToken(BaseModel):
    token: str = Field(min_length=20, max_length=100)


class NewPassword(BaseModel):
    token: str = Field(min_length=20, max_length=100)
    password: str = Field(min_length=10, max_length=128)


@router.post("/register", status_code=201)
@limiter.limit("10/hour")
def register(request: Request, body: NewCustomer, db: Db) -> dict[str, str]:
    customer = Customer(email=body.email.lower(), name=body.name, password_hash=hasher.hash(body.password))
    db.add(customer)
    try:
        db.commit()
    except IntegrityError:
        raise HTTPException(409, "That email cannot be used") from None
    return {"access_token": issue_token(customer), "token_type": "bearer"}


@router.post("/token")
@limiter.limit("10/minute")
def sign_in(request: Request, form: Annotated[OAuth2PasswordRequestForm, Depends()], db: Db) -> dict[str, str]:
    customer = db.scalar(select(Customer).where(Customer.email == form.username.lower()))
    if not password_matches(customer.password_hash if customer else None, form.password):
        raise HTTPException(401, "Wrong email or password")
    return {"access_token": issue_token(customer), "token_type": "bearer"}


@router.post("/forgot", status_code=202)
@limiter.limit("5/hour")
def forgot(request: Request, body: EmailOnly, db: Db, later: BackgroundTasks) -> dict[str, bool]:
    customer = db.scalar(select(Customer).where(Customer.email == body.email.lower()))
    if customer:
        token = new_one_time_token(db, customer, "password", minutes=30)
        link = request.url_for("password_page").include_query_params(token=token)
        later.add_task(send_link, customer.email, "Choose a new password", "Choose a new password", str(link))
    return {"ok": True}


@router.post("/staff", status_code=202)
@limiter.limit("20/hour")
def invite_staff(
    request: Request, body: EmailOnly, db: Db, later: BackgroundTasks, staff: Annotated[Customer, Depends(current_staff)]
) -> dict[str, bool]:
    customer = db.scalar(select(Customer).where(Customer.email == body.email.lower()))
    if customer is None:
        raise HTTPException(404, "They need an account first")
    token = new_one_time_token(db, customer, "staff", minutes=24 * 60)
    link = f"{settings.public_url}/staff/join?token={token}"
    later.add_task(send_link, customer.email, "Join the Slotwell desk", "Join the desk", link)
    return {"ok": True}


@router.post("/staff/join")
@limiter.limit("10/hour")
def join_staff(request: Request, body: StaffToken, db: Db) -> dict[str, bool]:
    customer = use_one_time_token(db, body.token, "staff")
    if customer is None:
        raise HTTPException(400, "This link has expired")
    customer.is_staff = True
    db.commit()
    return {"ok": True}


@router.get("/password", response_class=HTMLResponse)
def password_page() -> str:
    return PASSWORD_PAGE


@router.post("/password")
@limiter.limit("10/hour")
def save_password(request: Request, body: NewPassword, db: Db) -> dict[str, bool]:
    customer = use_one_time_token(db, body.token, "password")
    if customer is None:
        raise HTTPException(400, "This link has expired")
    customer.password_hash = hasher.hash(body.password)
    customer.token_version += 1
    db.commit()
    return {"ok": True}
