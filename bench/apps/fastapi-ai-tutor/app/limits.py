from fastapi import HTTPException
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy import update
from sqlalchemy.orm import Session

from app.models import User

limiter = Limiter(key_func=get_remote_address)


def spend_credit(db: Session, user: User) -> None:
    result = db.execute(
        update(User)
        .where(User.id == user.id, User.credits > 0)
        .values(credits=User.credits - 1)
    )
    db.commit()
    if result.rowcount == 0:
        raise HTTPException(402, "No credits left")
