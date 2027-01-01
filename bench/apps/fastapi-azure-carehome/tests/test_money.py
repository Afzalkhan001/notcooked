import os
from datetime import date
from decimal import Decimal

os.environ.update(
    ENVIRONMENT="local",
    DATABASE_URL="sqlite+pysqlite:///:memory:",
    STORAGE_ACCOUNT="testaccount",
    STORAGE_KEY="dGVzdC1rZXktZm9yLXB5dGVzdA==",
    GATEWAY_KEY="gateway-key-used-by-the-tests",
    PHARMACY_WEBHOOK_SECRET="pharmacy-secret-used-by-the-tests",
    SMTP_HOST="localhost",
    SMTP_USER="tests",
    SMTP_PASSWORD="tests",
)

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.db import Base, get_db
from app.deps import current_staff
from app.main import app
from app.models import Home, PocketMoney, PocketMoneyEntry, Resident, RespiteUnit, Staff
from app.services import pocket_money


@pytest.fixture
def db():
    engine = create_engine(
        os.environ["DATABASE_URL"], poolclass=StaticPool, connect_args={"check_same_thread": False}
    )
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with Session(engine, expire_on_commit=False) as session:
        session.add(Home(id=1, name="Test House", phone="01632 960 000", office_email="o@example.com"))
        session.add(Staff(id=1, home_id=1, email="c@example.com", full_name="Cara", password_hash="x"))
        session.add(
            Resident(id=1, home_id=1, full_name="Arthur", room="1", date_of_birth=date(1940, 1, 1))
        )
        session.add(PocketMoney(resident_id=1, balance=Decimal("20.00")))
        session.add(RespiteUnit(id=1, home_id=1, name="Garden", beds_free=1, nightly_rate=Decimal("150")))
        session.commit()
        yield session


@pytest.fixture
def client(db):
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[current_staff] = lambda: db.get(Staff, 1)
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_spending_lowers_the_balance_and_leaves_an_entry(db):
    left = pocket_money.spend(db, 1, Decimal("7.50"), "Hairdresser", 1)

    assert left == Decimal("12.50")
    entry = db.scalar(select(PocketMoneyEntry))
    assert (entry.amount, entry.reason) == (Decimal("-7.50"), "Hairdresser")


def test_spending_more_than_the_balance_is_refused(db):
    with pytest.raises(pocket_money.NotEnoughMoney):
        pocket_money.spend(db, 1, Decimal("20.01"), "Shop", 1)

    assert db.get(PocketMoney, 1).balance == Decimal("20.00")


def test_paying_in_adds_to_the_balance(db):
    assert pocket_money.pay_in(db, 1, Decimal("5.00"), "From Clara", 1) == Decimal("25.00")


def test_last_respite_bed_can_be_booked_once(client):
    booking = {
        "unit_id": 1,
        "guest_name": "Edith Moss",
        "contact_email": "moss@example.com",
        "starts_on": "2027-02-01",
        "nights": 3,
    }
    first = client.post("/api/respite/bookings", json=booking)
    second = client.post("/api/respite/bookings", json=booking)

    assert first.status_code == 201
    assert Decimal(str(first.json()["total"])) == Decimal("450")
    assert second.status_code == 409


def test_occupancy_needs_the_gateway_key(client):
    refused = client.get("/api/partners/occupancy", headers={"X-Gateway-Role": "commissioner"})
    accepted = client.get(
        "/api/partners/occupancy", headers={"X-Gateway-Key": os.environ["GATEWAY_KEY"]}
    )

    assert refused.status_code == 401
    assert accepted.json()["beds_free"] == 1
