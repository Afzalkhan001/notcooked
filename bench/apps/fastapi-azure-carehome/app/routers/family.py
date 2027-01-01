import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import store
from app.config import settings
from app.db import get_db
from app.deps import current_family, linked_resident
from app.models import CareNote, Document, FamilyLink, FamilyMember, Notice, PocketMoney, Resident, Visit
from app.schemas import NoticeIn, VisitIn
from app.services import storage

router = APIRouter(prefix="/api/family", tags=["family"])

OVERVIEW_SECONDS = 180


def latest_notes(db: Session, resident_id: int) -> list[dict]:
    notes = db.scalars(
        select(CareNote)
        .where(CareNote.resident_id == resident_id)
        .order_by(CareNote.created_at.desc())
        .limit(5)
    )
    return [{"body": note.body, "created_at": note.created_at} for note in notes]


@router.get("/overview")
def overview(
    member: FamilyMember = Depends(current_family), db: Session = Depends(get_db)
) -> dict:
    cached = store.get_json(f"family-overview:{member.home_id}")
    if cached is not None:
        return cached

    residents = db.execute(
        select(Resident, PocketMoney.balance)
        .join(FamilyLink, FamilyLink.resident_id == Resident.id)
        .outerjoin(PocketMoney, PocketMoney.resident_id == Resident.id)
        .where(FamilyLink.family_id == member.id)
    ).all()
    answer = {
        "greeting": f"Hello {member.full_name}",
        "residents": [
            {
                "id": resident.id,
                "full_name": resident.full_name,
                "room": resident.room,
                "pocket_money": str(balance or 0),
                "notes": latest_notes(db, resident.id),
            }
            for resident, balance in residents
        ],
    }
    store.put_json(f"family-overview:{member.home_id}", answer, OVERVIEW_SECONDS)
    return answer


@router.get("/residents/{resident_id}/documents")
def shared_documents(
    resident_id: int,
    member: FamilyMember = Depends(current_family),
    db: Session = Depends(get_db),
) -> list[dict]:
    resident = linked_resident(db, member, resident_id)
    documents = db.scalars(
        select(Document).where(
            Document.resident_id == resident.id, Document.family_can_read.is_(True)
        )
    )
    return [{"id": item.id, "title": item.title} for item in documents]


@router.get("/documents/{document_id}/link")
def shared_document_link(
    document_id: uuid.UUID,
    member: FamilyMember = Depends(current_family),
    db: Session = Depends(get_db),
) -> dict:
    document = db.get(Document, document_id)
    if document is None or not document.family_can_read:
        raise HTTPException(404, "Document not found")
    linked_resident(db, member, document.resident_id)
    return {"url": storage.signed_link(settings.documents_container, document.blob_name, minutes=5)}


@router.post("/visits", status_code=201)
def book_visit(
    payload: VisitIn,
    member: FamilyMember = Depends(current_family),
    db: Session = Depends(get_db),
) -> dict:
    resident = linked_resident(db, member, payload.resident_id)
    if payload.starts_at.astimezone(timezone.utc) <= datetime.now(timezone.utc):
        raise HTTPException(422, "Please choose a time in the future")
    visit = Visit(resident_id=resident.id, family_id=member.id, starts_at=payload.starts_at)
    db.add(visit)
    db.commit()
    return {"id": visit.id, "starts_at": visit.starts_at, "pass_code": visit.pass_code}


@router.get("/visits")
def my_visits(
    member: FamilyMember = Depends(current_family), db: Session = Depends(get_db)
) -> list[dict]:
    visits = db.scalars(
        select(Visit)
        .where(Visit.family_id == member.id)
        .order_by(Visit.starts_at.desc())
        .limit(20)
    )
    return [
        {"id": visit.id, "starts_at": visit.starts_at, "pass_code": visit.pass_code}
        for visit in visits
    ]


@router.post("/notices", status_code=201)
def post_notice(
    payload: NoticeIn,
    member: FamilyMember = Depends(current_family),
    db: Session = Depends(get_db),
) -> dict:
    notice = Notice(home_id=member.home_id, author=member.full_name, body=payload.body)
    db.add(notice)
    db.commit()
    return {"id": notice.id}
