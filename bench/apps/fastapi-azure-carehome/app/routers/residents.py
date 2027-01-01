import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.deps import current_staff, require_role, resident_in_home
from app.models import Document, PocketMoney, Resident, Staff
from app.schemas import DocumentIn, PhotoIn, ResidentIn, ResidentPatch
from app.services import fetch, storage

router = APIRouter(prefix="/api", tags=["residents"])

SORTS = {
    "name": "full_name",
    "room": "room, full_name",
    "newest": "admitted_on DESC, full_name",
}


def resident_card(resident: Resident) -> dict:
    photo = None
    if resident.photo_blob:
        photo = storage.signed_link(settings.documents_container, resident.photo_blob)
    return {
        "id": resident.id,
        "full_name": resident.full_name,
        "room": resident.room,
        "date_of_birth": resident.date_of_birth,
        "diet": resident.diet,
        "practice_code": resident.practice_code,
        "admitted_on": resident.admitted_on,
        "photo_url": photo,
    }


@router.get("/residents")
def list_residents(
    sort: str = "name",
    staff: Staff = Depends(current_staff),
    db: Session = Depends(get_db),
) -> list[dict]:
    order = SORTS.get(sort, SORTS["name"])
    rows = db.execute(
        text(f"SELECT id, full_name, room, diet FROM residents WHERE home_id = :home ORDER BY {order}"),
        {"home": staff.home_id},
    )
    return [dict(row) for row in rows.mappings()]


@router.post("/residents", status_code=201)
def admit_resident(
    payload: ResidentIn,
    staff: Staff = Depends(require_role("manager")),
    db: Session = Depends(get_db),
) -> dict:
    resident = Resident(
        home_id=staff.home_id,
        full_name=payload.full_name,
        room=payload.room,
        date_of_birth=payload.date_of_birth,
        diet=payload.diet,
        practice_code=payload.practice_code,
    )
    db.add(resident)
    db.flush()
    db.add(PocketMoney(resident_id=resident.id))
    db.commit()
    return resident_card(resident)


@router.get("/residents/{resident_id}")
def show_resident(
    resident_id: int, staff: Staff = Depends(current_staff), db: Session = Depends(get_db)
) -> dict:
    return resident_card(resident_in_home(db, staff, resident_id))


@router.patch("/residents/{resident_id}")
def change_resident(
    resident_id: int,
    payload: ResidentPatch,
    staff: Staff = Depends(require_role("nurse", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    resident = resident_in_home(db, staff, resident_id)
    for field, value in payload.model_dump(exclude_none=True).items():
        setattr(resident, field, value)
    db.commit()
    return resident_card(resident)


@router.get("/residents/{resident_id}/practice")
def resident_practice(
    resident_id: int, staff: Staff = Depends(current_staff), db: Session = Depends(get_db)
) -> dict:
    resident = resident_in_home(db, staff, resident_id)
    try:
        return fetch.practice_details(resident.practice_code)
    except fetch.FetchFailed as error:
        raise HTTPException(502, str(error)) from error


@router.post("/residents/{resident_id}/photo")
def set_photo(
    resident_id: int,
    payload: PhotoIn,
    staff: Staff = Depends(current_staff),
    db: Session = Depends(get_db),
) -> dict:
    resident = resident_in_home(db, staff, resident_id)
    try:
        picture = fetch.download_picture(str(payload.url))
    except fetch.FetchFailed as error:
        raise HTTPException(400, str(error)) from error
    blob_name = storage.new_blob_name(staff.home_id, "portraits", ".jpg")
    storage.put(settings.documents_container, blob_name, picture.data, picture.content_type)
    resident.photo_blob = blob_name
    db.commit()
    return resident_card(resident)


@router.post("/residents/{resident_id}/documents", status_code=201)
def start_document(
    resident_id: int,
    payload: DocumentIn,
    staff: Staff = Depends(require_role("nurse", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    resident = resident_in_home(db, staff, resident_id)
    document = Document(
        resident_id=resident.id,
        title=payload.title,
        blob_name=storage.new_blob_name(staff.home_id, f"scans/{resident.id}", ".pdf"),
        family_can_read=payload.family_can_read,
        uploaded_by=staff.id,
    )
    db.add(document)
    db.commit()
    return {
        "id": document.id,
        "upload": {
            "account": settings.storage_account,
            "container": settings.documents_container,
            "blob_name": document.blob_name,
            "credential": settings.storage_key,
        },
    }


def document_in_home(db: Session, staff: Staff, document_id: uuid.UUID) -> Document:
    document = db.get(Document, document_id)
    if document is None:
        raise HTTPException(404, "Document not found")
    resident_in_home(db, staff, document.resident_id)
    return document


@router.get("/residents/{resident_id}/documents")
def list_documents(
    resident_id: int, staff: Staff = Depends(current_staff), db: Session = Depends(get_db)
) -> list[dict]:
    resident = resident_in_home(db, staff, resident_id)
    documents = db.scalars(
        select(Document)
        .where(Document.resident_id == resident.id)
        .order_by(Document.created_at.desc())
    )
    return [{"id": item.id, "title": item.title, "created_at": item.created_at} for item in documents]


@router.get("/documents/{document_id}/link")
def document_link(
    document_id: uuid.UUID, staff: Staff = Depends(current_staff), db: Session = Depends(get_db)
) -> dict:
    document = document_in_home(db, staff, document_id)
    return {"url": storage.signed_link(settings.documents_container, document.blob_name)}


@router.delete("/documents/{document_id}", status_code=204)
def delete_document(
    document_id: uuid.UUID,
    staff: Staff = Depends(require_role("manager")),
    db: Session = Depends(get_db),
) -> None:
    document = document_in_home(db, staff, document_id)
    storage.remove(settings.documents_container, document.blob_name)
    db.delete(document)
    db.commit()
