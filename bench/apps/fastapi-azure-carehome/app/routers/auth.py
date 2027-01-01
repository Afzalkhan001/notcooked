from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.models import FamilyMember, Staff
from app.schemas import CodeIn, EmailIn, LoginIn, ResetIn
from app.security import end_session, start_session
from app.services import accounts, mailer
from app.store import count_attempt, limit

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.post("/staff/login", dependencies=[Depends(limit("staff-login", 20, 900))])
def staff_login(payload: LoginIn, response: Response, db: Session = Depends(get_db)) -> dict:
    count_attempt(f"staff-login:{payload.email.lower()}", 8, 900)
    staff = accounts.check_staff_password(db, payload.email, payload.password)
    if staff is None:
        raise HTTPException(401, "Email or password is not right")
    start_session(response, "staff", staff.id, staff.session_version)
    return {"id": staff.id, "full_name": staff.full_name, "role": staff.role}


@router.post("/staff/forgot", dependencies=[Depends(limit("staff-forgot", 5, 900))])
def staff_forgot(payload: EmailIn, db: Session = Depends(get_db)) -> dict:
    count_attempt(f"staff-forgot:{payload.email.lower()}", 3, 900)
    staff = db.scalar(
        select(Staff).where(Staff.email == payload.email.lower(), Staff.active.is_(True))
    )
    if staff is not None:
        token = accounts.issue_reset(db, staff)
        mailer.send(
            staff.email,
            "Choose a new password",
            "Open this link to choose a new password:\n\n"
            f"{settings.public_url}/staff/login#reset={token}\n",
        )
    return {"sent": True}


@router.post("/staff/reset", dependencies=[Depends(limit("staff-reset", 10, 900))])
def staff_reset(payload: ResetIn, db: Session = Depends(get_db)) -> dict:
    if not accounts.redeem_reset(db, payload.token, payload.password):
        raise HTTPException(400, "This link is not valid any more")
    return {"changed": True}


@router.post("/family/code", dependencies=[Depends(limit("family-code", 10, 900))])
def family_code(payload: EmailIn, db: Session = Depends(get_db)) -> dict:
    count_attempt(f"family-code:{payload.email.lower()}", 4, 900)
    member = db.scalar(select(FamilyMember).where(FamilyMember.email == payload.email.lower()))
    if member is None:
        return {"sent": True}
    code = accounts.issue_login_code(db, member)
    receipt = mailer.send(
        member.email,
        "Your Larkfield sign-in code",
        f"Hello {member.full_name}, your code is {code}. It works for ten minutes.",
    )
    return {"sent": True, "receipt": receipt}


@router.post("/family/verify", dependencies=[Depends(limit("family-verify", 15, 900))])
def family_verify(payload: CodeIn, response: Response, db: Session = Depends(get_db)) -> dict:
    member = accounts.redeem_login_code(db, payload.email, payload.code)
    if member is None:
        raise HTTPException(401, "This code is not right or has expired")
    start_session(response, "family", member.id)
    return {"id": member.id, "full_name": member.full_name}


@router.post("/logout")
def logout(response: Response) -> dict:
    end_session(response)
    return {"signed_out": True}
