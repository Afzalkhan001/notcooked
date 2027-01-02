from fastapi import APIRouter, BackgroundTasks, Request
from pydantic import BaseModel, EmailStr, Field

from app.mailer import send_enquiry
from app.security import limiter

router = APIRouter(prefix="/enquiries")


class Enquiry(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    email: EmailStr
    people: int = Field(ge=5, le=500)
    details: str = Field(min_length=10, max_length=3000)


@router.post("", status_code=202)
@limiter.limit("5/hour")
def group_enquiry(request: Request, body: Enquiry, later: BackgroundTasks) -> dict[str, bool]:
    later.add_task(send_enquiry, body.name, body.email, body.people, body.details)
    return {"ok": True}
