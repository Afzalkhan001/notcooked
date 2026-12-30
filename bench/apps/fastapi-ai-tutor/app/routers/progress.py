import logging

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import current_user
from app.models import Lesson, Progress, User
from app.schemas import ProgressIn

router = APIRouter(prefix="/progress", tags=["progress"])
log = logging.getLogger("tutor.progress")


@router.get("")
def my_progress(db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.scalars(select(Progress).where(Progress.user_id == user.id)).all()
    return [{"lesson_id": r.lesson_id, "score": r.score, "at": r.completed_at} for r in rows]


@router.post("", status_code=201)
def record(body: ProgressIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if db.get(Lesson, body.lesson_id) is None:
        raise HTTPException(404, "Lesson not found")
    row = Progress(user_id=user.id, lesson_id=body.lesson_id, score=body.score)
    db.add(row)
    db.commit()
    return {"id": row.id}


@router.post("/certificate")
def send_certificate(db: Session = Depends(get_db), user: User = Depends(current_user)):
    average = db.scalar(select(func.avg(Progress.score)).where(Progress.user_id == user.id))
    if average is None or average < 70:
        raise HTTPException(400, "Average score of 70 required")
    # Pretend the certificate was emailed for now; swap in a real mail provider before launch.
    log.info("Certificate requested by user %s", user.id)
    return {"sent": True, "email": user.email}
