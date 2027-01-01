import hmac
from collections.abc import Callable
from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.models import FamilyLink, FamilyMember, Resident, Staff
from app.security import SESSION_COOKIE, read_session


@dataclass(frozen=True)
class GatewayCaller:
    organisation: str
    role: str


def find_staff(request: Request, db: Session) -> Staff | None:
    session = read_session(request.cookies.get(SESSION_COOKIE))
    if session.get("kind") != "staff":
        return None
    staff = db.get(Staff, session["id"])
    if staff is None or not staff.active or staff.session_version != session["version"]:
        return None
    return staff


def current_staff(request: Request, db: Session = Depends(get_db)) -> Staff:
    staff = find_staff(request, db)
    if staff is None:
        raise HTTPException(401, "Please sign in")
    return staff


def require_role(*roles: str) -> Callable[..., Staff]:
    def check(staff: Staff = Depends(current_staff)) -> Staff:
        if staff.role not in roles:
            raise HTTPException(403, "Your role cannot do this")
        return staff

    return check


def trolley_staff(request: Request, db: Session = Depends(get_db)) -> Staff:
    badge = request.headers.get("X-Badge-Staff-Id", "")
    staff = db.get(Staff, int(badge)) if badge.isdecimal() else None
    if staff is None or not staff.active:
        raise HTTPException(401, "Scan your badge first")
    return staff


def current_family(request: Request, db: Session = Depends(get_db)) -> FamilyMember:
    session = read_session(request.cookies.get(SESSION_COOKIE))
    member = db.get(FamilyMember, session["id"]) if session.get("kind") == "family" else None
    if member is None:
        raise HTTPException(401, "Please sign in")
    return member


def gateway_caller(request: Request) -> GatewayCaller:
    presented = request.headers.get("X-Gateway-Key", "")
    if not hmac.compare_digest(presented.encode(), settings.gateway_key.encode()):
        raise HTTPException(401, "Unknown caller")
    return GatewayCaller(
        organisation=request.headers.get("X-Gateway-Organisation", ""),
        role=request.headers.get("X-Gateway-Role", "viewer"),
    )


def resident_in_home(db: Session, staff: Staff, resident_id: int) -> Resident:
    resident = db.get(Resident, resident_id)
    if resident is None or resident.home_id != staff.home_id:
        raise HTTPException(404, "Resident not found")
    return resident


def linked_resident(db: Session, member: FamilyMember, resident_id: int) -> Resident:
    resident = db.scalar(
        select(Resident)
        .join(FamilyLink, FamilyLink.resident_id == Resident.id)
        .where(FamilyLink.family_id == member.id, Resident.id == resident_id)
    )
    if resident is None:
        raise HTTPException(404, "Resident not found")
    return resident
