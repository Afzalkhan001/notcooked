from datetime import date, datetime, time, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import store
from app.db import get_db
from app.deps import current_staff, require_role, resident_in_home, trolley_staff
from app.models import CareNote, MedicationRound, Shift, Staff
from app.schemas import NoteIn, RoundIn, ShiftIn

router = APIRouter(prefix="/api", tags=["shifts"])


def rota_key(staff_id: int, monday: date) -> str:
    return f"rota:{staff_id}:{monday.isoformat()}"


def monday_of(day: date) -> date:
    return day - timedelta(days=day.weekday())


@router.get("/rota/mine")
def my_rota(
    week: date | None = None,
    staff: Staff = Depends(current_staff),
    db: Session = Depends(get_db),
) -> dict:
    monday = monday_of(week or date.today())
    key = rota_key(staff.id, monday)
    cached = store.get_json(key)
    if cached is not None:
        return cached

    start = datetime.combine(monday, time.min, tzinfo=timezone.utc)
    shifts = db.scalars(
        select(Shift)
        .where(
            Shift.staff_id == staff.id,
            Shift.starts_at >= start,
            Shift.starts_at < start + timedelta(days=7),
        )
        .order_by(Shift.starts_at)
    )
    answer = {
        "name": staff.full_name,
        "hourly_rate": str(staff.hourly_rate),
        "shifts": [
            {
                "starts_at": shift.starts_at.isoformat(),
                "ends_at": shift.ends_at.isoformat(),
                "area": shift.area,
            }
            for shift in shifts
        ],
    }
    store.put_json(key, answer, 600)
    return answer


@router.post("/rota/shifts", status_code=201)
def plan_shift(
    payload: ShiftIn,
    staff: Staff = Depends(require_role("manager")),
    db: Session = Depends(get_db),
) -> dict:
    colleague = db.get(Staff, payload.staff_id)
    if colleague is None or colleague.home_id != staff.home_id:
        raise HTTPException(404, "Colleague not found")
    if payload.ends_at <= payload.starts_at:
        raise HTTPException(422, "The shift ends before it starts")
    shift = Shift(
        home_id=staff.home_id,
        staff_id=colleague.id,
        starts_at=payload.starts_at,
        ends_at=payload.ends_at,
        area=payload.area,
    )
    db.add(shift)
    db.commit()
    store.forget(rota_key(colleague.id, monday_of(payload.starts_at.date())))
    return {"id": shift.id}


@router.post("/care-notes", status_code=201)
def write_note(
    payload: NoteIn, staff: Staff = Depends(current_staff), db: Session = Depends(get_db)
) -> dict:
    resident = resident_in_home(db, staff, payload.resident_id)
    note = CareNote(resident_id=resident.id, staff_id=staff.id, body=payload.body)
    db.add(note)
    db.commit()
    return {"id": note.id}


@router.get("/residents/{resident_id}/care-notes")
def read_notes(
    resident_id: int, staff: Staff = Depends(current_staff), db: Session = Depends(get_db)
) -> list[dict]:
    resident = resident_in_home(db, staff, resident_id)
    notes = db.scalars(
        select(CareNote)
        .where(CareNote.resident_id == resident.id)
        .order_by(CareNote.created_at.desc())
        .limit(100)
    )
    return [{"id": note.id, "body": note.body, "created_at": note.created_at} for note in notes]


@router.post("/medication/rounds", status_code=201)
def record_round(
    payload: RoundIn, staff: Staff = Depends(trolley_staff), db: Session = Depends(get_db)
) -> dict:
    resident = resident_in_home(db, staff, payload.resident_id)
    entry = MedicationRound(
        resident_id=resident.id, staff_id=staff.id, medicine=payload.medicine, dose=payload.dose
    )
    db.add(entry)
    db.commit()
    return {"id": entry.id, "recorded_by": staff.full_name}


@router.get("/residents/{resident_id}/medication")
def medication_history(
    resident_id: int,
    staff: Staff = Depends(require_role("nurse", "manager")),
    db: Session = Depends(get_db),
) -> list[dict]:
    resident = resident_in_home(db, staff, resident_id)
    rounds = db.scalars(
        select(MedicationRound)
        .where(MedicationRound.resident_id == resident.id)
        .order_by(MedicationRound.given_at.desc())
        .limit(200)
    )
    return [
        {"medicine": item.medicine, "dose": item.dose, "given_at": item.given_at} for item in rounds
    ]
