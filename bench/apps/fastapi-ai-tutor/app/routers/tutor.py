import logging

import anthropic
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import current_user
from app.limits import limiter, spend_credit
from app.models import User
from app.schemas import Essay, Question
from app.services import ai
from app.services.catalog import is_paid_plan

router = APIRouter(prefix="/tutor", tags=["tutor"])
log = logging.getLogger("tutor.routes")

SYSTEM = "You are a patient tutor. Explain step by step and never just give the answer."


@router.post("/ask")
@limiter.limit("15/minute")
def ask(request: Request, body: Question, user: User = Depends(current_user)):
    try:
        return {"answer": ai.complete(SYSTEM, body.text)}
    except anthropic.APIError:
        log.exception("ask failed")
        raise HTTPException(502, "The tutor is unavailable, please try again")


@router.post("/essay-feedback")
def essay_feedback(body: Essay, db: Session = Depends(get_db), user: User = Depends(current_user)):
    spend_credit(db, user)
    feedback = ai.complete("Give constructive feedback on this essay.", body.text, max_tokens=1200)
    return {"feedback": feedback, "priority": is_paid_plan(user.plan)}


@router.post("/hint")
def hint(body: Question, user: User = Depends(current_user)):
    text = ai.complete(SYSTEM, f"Give one short hint for: {body.text}", max_tokens=200)
    return {"hint": text}
