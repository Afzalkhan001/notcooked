import csv
import secrets

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import settings
from app.models import ReportLayout

COLUMNS = ["happened_on", "severity", "resident", "room", "summary", "reported_by"]

INCIDENTS = """
    SELECT i.happened_on, i.severity, r.full_name AS resident, r.room, i.summary,
           s.full_name AS reported_by
    FROM incidents i
    JOIN residents r ON r.id = i.resident_id
    JOIN staff s ON s.id = i.reported_by
    WHERE i.home_id = :home_id
"""


def run_layout(db: Session, layout: ReportLayout) -> list[dict]:
    rows = db.execute(text(f"{INCIDENTS} ORDER BY {layout.order_by}"), {"home_id": layout.home_id})
    return [dict(row) for row in rows.mappings()]


def save_csv(home_id: int, rows: list[dict]) -> str:
    settings.export_dir.mkdir(parents=True, exist_ok=True)
    name = f"incidents-{home_id}-{secrets.token_hex(8)}.csv"
    with open(settings.export_dir / name, "w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=COLUMNS)
        writer.writeheader()
        writer.writerows(rows)
    return name
