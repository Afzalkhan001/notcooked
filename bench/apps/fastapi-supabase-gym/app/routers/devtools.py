from datetime import UTC, datetime, timedelta

from fastapi import APIRouter

from app.db import admin_client

router = APIRouter(prefix="/dev", tags=["dev"])


@router.post("/seed-classes")
def seed_classes():
    start = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    titles = ["Spin", "Yoga Flow", "Boxing Basics", "Mobility"]
    rows = [
        {
            "title": title,
            "starts_at": (start + timedelta(days=1, hours=index * 2)).isoformat(),
            "capacity": 16,
        }
        for index, title in enumerate(titles)
    ]
    return admin_client().table("classes").insert(rows).execute().data
