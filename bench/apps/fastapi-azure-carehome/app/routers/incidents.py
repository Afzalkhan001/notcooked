from fastapi import APIRouter, Depends, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.deps import current_staff, require_role, resident_in_home
from app.models import Home, Incident, ReportLayout, Staff
from app.schemas import IncidentIn, LayoutIn
from app.services import mailer, reports, storage

router = APIRouter(prefix="/api/incidents", tags=["incidents"])

MAX_PHOTO_BYTES = 6 * 1024 * 1024
PHOTO_TYPES = {"image/jpeg": ".jpg", "image/png": ".png"}


@router.post("", status_code=201)
def report_incident(
    payload: IncidentIn, staff: Staff = Depends(current_staff), db: Session = Depends(get_db)
) -> dict:
    resident = resident_in_home(db, staff, payload.resident_id)
    incident = Incident(
        home_id=staff.home_id,
        resident_id=resident.id,
        reported_by=staff.id,
        severity=payload.severity,
        summary=payload.summary,
        happened_on=payload.happened_on,
    )
    db.add(incident)
    db.commit()
    if incident.severity >= 4:
        home = db.get(Home, staff.home_id)
        mailer.send(
            home.office_email,
            f"Serious incident {incident.id}",
            f"{staff.full_name} reported a serious incident. Please open the staff area to read it.",
        )
    return {"id": incident.id}


@router.post("/{incident_id}/photo")
def add_photo(
    incident_id: int,
    photo: UploadFile,
    staff: Staff = Depends(current_staff),
    db: Session = Depends(get_db),
) -> dict:
    incident = db.get(Incident, incident_id)
    if incident is None or incident.home_id != staff.home_id:
        raise HTTPException(404, "Incident not found")
    suffix = PHOTO_TYPES.get(photo.content_type or "")
    if suffix is None:
        raise HTTPException(415, "Please send a JPEG or PNG picture")
    data = photo.file.read(MAX_PHOTO_BYTES + 1)
    if len(data) > MAX_PHOTO_BYTES:
        raise HTTPException(413, "The picture is larger than 6 MB")

    blob_name = storage.new_blob_name(staff.home_id, f"incident-{incident.id}", suffix)
    storage.put(settings.incident_photos_container, blob_name, data, photo.content_type)
    incident.photo_blob = blob_name
    db.commit()
    return {"url": storage.signed_link(settings.incident_photos_container, blob_name)}


@router.post("/layouts", status_code=201)
def save_layout(
    payload: LayoutIn, staff: Staff = Depends(current_staff), db: Session = Depends(get_db)
) -> dict:
    layout = ReportLayout(home_id=staff.home_id, name=payload.name, order_by=payload.order_by)
    db.add(layout)
    db.commit()
    return {"id": layout.id, "name": layout.name}


@router.get("/layouts")
def list_layouts(
    staff: Staff = Depends(current_staff), db: Session = Depends(get_db)
) -> list[dict]:
    layouts = db.scalars(select(ReportLayout).where(ReportLayout.home_id == staff.home_id))
    return [{"id": item.id, "name": item.name} for item in layouts]


@router.post("/layouts/{layout_id}/export")
def export_layout(
    layout_id: int,
    staff: Staff = Depends(require_role("nurse", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    layout = db.get(ReportLayout, layout_id)
    if layout is None or layout.home_id != staff.home_id:
        raise HTTPException(404, "Layout not found")
    rows = reports.run_layout(db, layout)
    return {"rows": len(rows), "file": reports.save_csv(staff.home_id, rows)}


@router.get("/exports")
def download_export(
    file: str, staff: Staff = Depends(require_role("nurse", "manager"))
) -> FileResponse:
    export = settings.export_dir / file
    if not export.is_file():
        raise HTTPException(404, "This export has been cleared away. Please run it again.")
    return FileResponse(export, filename=f"home-{staff.home_id}-incidents.csv")
