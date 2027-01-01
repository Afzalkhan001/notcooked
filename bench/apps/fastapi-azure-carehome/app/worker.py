import logging
import time
from datetime import datetime, timedelta, timezone
from smtplib import SMTPException

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.db import SessionLocal
from app.models import FamilyMember, LoginCode, PasswordReset, Resident, Visit
from app.services import mailer

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("larkfield.worker")

PAUSE_SECONDS = 300


def remind_visitors(db: Session) -> int:
    now = datetime.now(timezone.utc)
    due = db.execute(
        select(Visit, FamilyMember, Resident)
        .join(FamilyMember, FamilyMember.id == Visit.family_id)
        .join(Resident, Resident.id == Visit.resident_id)
        .where(Visit.reminded.is_(False), Visit.starts_at.between(now, now + timedelta(hours=24)))
        .with_for_update(of=Visit, skip_locked=True)
    ).all()
    sent = 0
    for visit, member, resident in due:
        try:
            mailer.send(
                member.email,
                "Your visit tomorrow",
                f"Hello {member.full_name},\n\nYou are visiting {resident.full_name} at "
                f"{visit.starts_at:%H:%M on %d %B}. Show this pass at the door: {visit.pass_code}\n",
            )
        except SMTPException:
            logger.warning("reminder for visit %s was not sent, will try again", visit.id)
            continue
        visit.reminded = True
        sent += 1
    db.commit()
    return sent


def clear_expired(db: Session) -> None:
    cutoff = datetime.now(timezone.utc) - timedelta(days=1)
    db.execute(delete(LoginCode).where(LoginCode.expires_at < cutoff))
    db.execute(delete(PasswordReset).where(PasswordReset.expires_at < cutoff))
    db.commit()


def main() -> None:
    while True:
        try:
            with SessionLocal() as db:
                reminded = remind_visitors(db)
                clear_expired(db)
            logger.info("sent %s visit reminders", reminded)
        except Exception:
            logger.exception("worker round failed, trying again in %s seconds", PAUSE_SECONDS)
        time.sleep(PAUSE_SECONDS)


if __name__ == "__main__":
    main()
