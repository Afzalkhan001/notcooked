"""Fills an empty local database with one home to click around in."""
from datetime import date
from decimal import Decimal

from sqlalchemy import select

from app.config import settings
from app.db import SessionLocal
from app.models import FamilyLink, FamilyMember, Home, Policy, PocketMoney, Resident, RespiteUnit, Staff
from app.security import hash_password

DEMO_PASSWORD = "Pebble-Garden-1204"


def seed() -> None:
    if not settings.is_local:
        raise SystemExit("Sample data is only for a local database.")
    with SessionLocal() as db:
        if db.scalar(select(Home.id).limit(1)):
            raise SystemExit("There is already a home in this database.")

        home = Home(name="Larkfield House", phone="01632 960 114", office_email="office@example.com")
        db.add(home)
        db.flush()
        for name, email, role in (
            ("Morag Ellery", "manager@example.com", "manager"),
            ("Tunde Abara", "nurse@example.com", "nurse"),
            ("Ines Holt", "carer@example.com", "carer"),
        ):
            db.add(
                Staff(
                    home_id=home.id,
                    full_name=name,
                    email=email,
                    role=role,
                    password_hash=hash_password(DEMO_PASSWORD),
                )
            )
        resident = Resident(
            home_id=home.id,
            full_name="Arthur Penrose",
            room="12",
            date_of_birth=date(1938, 4, 2),
            diet="Soft food",
            practice_code="A81001",
        )
        daughter = FamilyMember(home_id=home.id, full_name="Clara Penrose", email="clara@example.com")
        db.add_all([resident, daughter])
        db.flush()
        db.add_all(
            [
                FamilyLink(family_id=daughter.id, resident_id=resident.id, relationship_name="Daughter"),
                PocketMoney(resident_id=resident.id, balance=Decimal("40.00")),
                RespiteUnit(
                    home_id=home.id, name="Garden wing", beds_free=3, nightly_rate=Decimal("145.00")
                ),
                Policy(
                    home_id=home.id,
                    slug="visitors",
                    title="Visitors",
                    body_markdown="# Visitors\n\nPlease sign in at the front door.",
                ),
            ]
        )
        db.commit()
    print("Sample home is ready. Sign in as manager@example.com.")


if __name__ == "__main__":
    seed()
