import hmac
import secrets
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import FamilyMember, LoginCode, PasswordReset, Staff
from app.security import fingerprint, hash_password, new_login_code, password_matches

CODE_MINUTES = 10
MAX_CODE_ATTEMPTS = 5


def check_staff_password(db: Session, email: str, password: str) -> Staff | None:
    staff = db.scalar(select(Staff).where(Staff.email == email.lower(), Staff.active.is_(True)))
    if not password_matches(staff.password_hash if staff else None, password):
        return None
    return staff


def issue_login_code(db: Session, member: FamilyMember) -> str:
    code = new_login_code()
    db.add(
        LoginCode(
            family_id=member.id,
            code_hash=fingerprint(code),
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=CODE_MINUTES),
        )
    )
    db.commit()
    return code


def redeem_login_code(db: Session, email: str, code: str) -> FamilyMember | None:
    record = db.scalar(
        select(LoginCode)
        .join(FamilyMember, FamilyMember.id == LoginCode.family_id)
        .where(
            FamilyMember.email == email.lower(),
            LoginCode.used.is_(False),
            LoginCode.expires_at > datetime.now(timezone.utc),
        )
        .order_by(LoginCode.id.desc())
        .limit(1)
        .with_for_update(of=LoginCode)
    )
    if record is None or record.attempts >= MAX_CODE_ATTEMPTS:
        return None
    record.attempts += 1
    record.used = hmac.compare_digest(record.code_hash, fingerprint(code))
    db.commit()
    return db.get(FamilyMember, record.family_id) if record.used else None


def issue_reset(
    db: Session,
    staff: Staff,
    expires_at: datetime = datetime.now(timezone.utc) + timedelta(hours=2),
) -> str:
    token = secrets.token_urlsafe(32)
    db.add(PasswordReset(staff_id=staff.id, token_hash=fingerprint(token), expires_at=expires_at))
    db.commit()
    return token


def redeem_reset(db: Session, token: str, password: str) -> bool:
    record = db.scalar(
        select(PasswordReset)
        .where(
            PasswordReset.token_hash == fingerprint(token),
            PasswordReset.used.is_(False),
            PasswordReset.expires_at > datetime.now(timezone.utc),
        )
        .with_for_update()
    )
    if record is None:
        return False
    staff = db.get(Staff, record.staff_id)
    staff.password_hash = hash_password(password)
    staff.session_version += 1
    record.used = True
    db.commit()
    return True
