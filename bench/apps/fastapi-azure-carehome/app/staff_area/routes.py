from decimal import Decimal

import markdown
import nh3
from fastapi import APIRouter, Depends, Form, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Incident, Notice, Policy, Resident, Staff
from app.security import end_session, local_path, start_session
from app.services import accounts
from app.staff_area.context import checked_form, manager_page, render, signed_in_page, templates
from app.store import count_attempt, limit

router = APIRouter(prefix="/staff", include_in_schema=False)


def back_to(path: str) -> RedirectResponse:
    return RedirectResponse(path, status_code=303)


@router.get("/login")
def login_page(request: Request, next: str = "/staff") -> Response:
    return templates.TemplateResponse(
        request, "login.html", {"next": local_path(next), "message": ""}
    )


@router.post("/login", dependencies=[Depends(limit("staff-page-login", 20, 900))])
def login(
    request: Request,
    email: str = Form(max_length=200),
    password: str = Form(max_length=200),
    next: str = Form("/staff"),
    db: Session = Depends(get_db),
) -> Response:
    count_attempt(f"staff-login:{email.lower()}", 8, 900)
    target = local_path(next)
    staff = accounts.check_staff_password(db, email, password)
    if staff is None:
        return templates.TemplateResponse(
            request,
            "login.html",
            {"next": target, "message": "Email or password is not right."},
            status_code=401,
        )
    response = RedirectResponse(target, status_code=303)
    start_session(response, "staff", staff.id, staff.session_version)
    return response


@router.post("/logout", dependencies=[Depends(checked_form)])
def logout() -> Response:
    response = back_to("/staff/login")
    end_session(response)
    return response


@router.get("")
def dashboard(
    request: Request, staff: Staff = Depends(signed_in_page), db: Session = Depends(get_db)
) -> Response:
    residents = db.scalars(
        select(Resident).where(Resident.home_id == staff.home_id).order_by(Resident.room)
    ).all()
    notices = db.scalars(
        select(Notice)
        .where(Notice.home_id == staff.home_id, Notice.done.is_(False))
        .order_by(Notice.created_at.desc())
        .limit(30)
    ).all()
    incidents = db.scalars(
        select(Incident)
        .where(Incident.home_id == staff.home_id)
        .order_by(Incident.happened_on.desc())
        .limit(10)
    ).all()
    policies = db.scalars(
        select(Policy).where(Policy.home_id == staff.home_id).order_by(Policy.title)
    ).all()
    return render(
        request,
        "dashboard.html",
        residents=residents,
        notices=notices,
        incidents=incidents,
        policies=policies,
    )


@router.post("/notices/{notice_id}/done", dependencies=[Depends(checked_form)])
def finish_notice(
    notice_id: int, staff: Staff = Depends(signed_in_page), db: Session = Depends(get_db)
) -> Response:
    notice = db.get(Notice, notice_id)
    if notice is None or notice.home_id != staff.home_id:
        raise HTTPException(404, "Notice not found")
    notice.done = True
    db.commit()
    return back_to("/staff")


def policy_in_home(db: Session, staff: Staff, slug: str) -> Policy:
    policy = db.scalar(select(Policy).where(Policy.home_id == staff.home_id, Policy.slug == slug))
    if policy is None:
        raise HTTPException(404, "Policy not found")
    return policy


@router.get("/policies/{slug}")
def show_policy(
    slug: str,
    request: Request,
    staff: Staff = Depends(signed_in_page),
    db: Session = Depends(get_db),
) -> Response:
    policy = policy_in_home(db, staff, slug)
    body_html = nh3.clean(markdown.markdown(policy.body_markdown, extensions=["tables"]))
    return render(request, "policy.html", policy=policy, body_html=body_html)


@router.post("/policies/{slug}", dependencies=[Depends(checked_form)])
def save_policy(
    slug: str,
    body_markdown: str = Form(min_length=10, max_length=40000),
    staff: Staff = Depends(manager_page),
    db: Session = Depends(get_db),
) -> Response:
    policy = policy_in_home(db, staff, slug)
    policy.body_markdown = body_markdown
    db.commit()
    return back_to(f"/staff/policies/{policy.slug}")


@router.get("/manage")
def manage(
    request: Request, staff: Staff = Depends(signed_in_page), db: Session = Depends(get_db)
) -> Response:
    team = db.scalars(
        select(Staff).where(Staff.home_id == staff.home_id).order_by(Staff.full_name)
    ).all()
    return render(request, "manage.html", team=team)


@router.post("/manage/rates/{colleague_id}", dependencies=[Depends(checked_form)])
def change_rate(
    colleague_id: int,
    hourly_rate: Decimal = Form(gt=0, lt=200, decimal_places=2),
    staff: Staff = Depends(signed_in_page),
    db: Session = Depends(get_db),
) -> Response:
    colleague = db.get(Staff, colleague_id)
    if colleague is None or colleague.home_id != staff.home_id:
        raise HTTPException(404, "Colleague not found")
    colleague.hourly_rate = hourly_rate
    db.commit()
    return back_to("/staff/manage")
