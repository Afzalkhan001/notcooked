import logging

import anthropic
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import current_user, require_admin
from app.models import Lesson, User
from app.schemas import LessonIn, LessonOut
from app.services import ai

router = APIRouter(prefix="/lessons", tags=["lessons"])
log = logging.getLogger("tutor.lessons")


def _get_lesson(db: Session, lesson_id: int) -> Lesson:
    lesson = db.get(Lesson, lesson_id)
    if lesson is None:
        raise HTTPException(404, "Lesson not found")
    return lesson


@router.get("", response_model=list[LessonOut])
def list_lessons(subject: str | None = None, db: Session = Depends(get_db)):
    query = select(Lesson).order_by(Lesson.id)
    if subject:
        query = query.where(Lesson.subject == subject)
    return db.scalars(query).all()


@router.get("/{lesson_id}", response_model=LessonOut)
def read_lesson(lesson_id: int, db: Session = Depends(get_db)):
    return _get_lesson(db, lesson_id)


@router.post("", response_model=LessonOut, status_code=201)
def create_lesson(body: LessonIn, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    lesson = Lesson(**body.model_dump())
    db.add(lesson)
    db.commit()
    return lesson


@router.post("/{lesson_id}/quiz")
def make_quiz(lesson_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    lesson = _get_lesson(db, lesson_id)
    return {"lesson_id": lesson.id, "questions": ai.generate_quiz(lesson.body)}


@router.post("/{lesson_id}/summary/refresh")
def refresh_summary(lesson_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    lesson = _get_lesson(db, lesson_id)
    try:
        lesson.summary = ai.complete("Summarise this lesson in five bullet points.", lesson.body)
    except anthropic.APIError:
        log.exception("Summary refresh failed for lesson %s", lesson_id)
        if lesson.summary:
            return {"summary": lesson.summary, "stale": True}
        raise HTTPException(502, "Could not generate a summary")
    db.commit()
    return {"summary": lesson.summary, "stale": False}
