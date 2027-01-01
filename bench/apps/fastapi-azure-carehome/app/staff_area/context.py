import hmac
from urllib.parse import quote

from fastapi import Depends, Form, HTTPException, Request, Response
from fastapi.templating import Jinja2Templates
from sqlalchemy.orm import Session

from app.config import BASE_DIR
from app.db import get_db
from app.deps import find_staff
from app.models import Home, Staff
from app.security import SESSION_COOKIE, csrf_token

templates = Jinja2Templates(directory=BASE_DIR / "app" / "templates")

page_values: dict = {"staff": None, "home": None}


def signed_in_page(request: Request, db: Session = Depends(get_db)) -> Staff:
    staff = find_staff(request, db)
    if staff is None:
        raise HTTPException(
            303, headers={"Location": f"/staff/login?next={quote(request.url.path)}"}
        )
    page_values.update(staff=staff, home=db.get(Home, staff.home_id))
    return staff


def manager_page(staff: Staff = Depends(signed_in_page)) -> Staff:
    if staff.role != "manager":
        raise HTTPException(403, "Only managers can do this")
    return staff


def checked_form(request: Request, csrf: str = Form("")) -> None:
    expected = csrf_token(request.cookies.get(SESSION_COOKIE, ""))
    if not hmac.compare_digest(expected.encode(), csrf.encode()):
        raise HTTPException(403, "This form is out of date. Please reload the page.")


def render(request: Request, template: str, **values) -> Response:
    token = csrf_token(request.cookies.get(SESSION_COOKIE, ""))
    return templates.TemplateResponse(
        request, template, {**page_values, "csrf": token, **values}
    )
