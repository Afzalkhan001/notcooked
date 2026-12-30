from datetime import datetime

import pytest
from flask_login import FlaskLoginClient

from clinic import create_app
from clinic.extensions import db
from clinic.models import Appointment, Invoice, Service, User
from clinic.services.payments import card_desk


@pytest.fixture()
def shop():
    app = create_app(
        {
            "TESTING": True,
            "WTF_CSRF_ENABLED": False,
            "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
        }
    )
    app.test_client_class = FlaskLoginClient
    with app.app_context():
        db.create_all()
        db.session.add_all(
            [
                User(id=1, email="ana@example.com", name="Ana", password_hash="x"),
                User(id=2, email="ben@example.com", name="Ben", password_hash="x"),
                Service(id=1, name="Check-up", price_cents=6500, deposit_cents=1500),
                Appointment(id=1, patient_id=1, service_id=1, starts_at=datetime(2026, 3, 2, 9)),
                Invoice(id=1, patient_id=1, total_cents=10000, paid_cents=4000),
            ]
        )
        db.session.commit()
        yield app
        db.drop_all()


@pytest.fixture()
def charges(monkeypatch):
    seen = []

    def remember(patient, cents, description, **notes):
        seen.append((patient.id, cents, notes["kind"]))
        return "secret_1"

    monkeypatch.setattr(card_desk, "charge", remember)
    return seen


def as_user(shop, user_id):
    return shop.test_client(user=db.session.get(User, user_id))


def check_charged(res, charges, *expected):
    assert res.status_code == 200, res.get_json()
    assert charges == list(expected)


def test_a_visit_costs_what_the_price_list_says(shop, charges):
    res = as_user(shop, 1).post("/billing/appointments/1/pay", json={"price_cents": 1})
    check_charged(res, charges, (1, 6500, "appointment"))


def test_part_of_a_bill(shop, charges):
    res = as_user(shop, 1).post("/billing/invoices/1/pay", json={"amount_cents": 2500})
    check_charged(res, charges, (1, 2500, "invoice"))


def test_not_more_than_the_open_bill(shop, charges):
    res = as_user(shop, 1).post("/billing/invoices/1/pay", json={"amount_cents": 6001})
    assert res.status_code == 400
    assert not charges


def test_other_people_can_not_pay_your_visit(shop, charges):
    res = as_user(shop, 2).post("/billing/appointments/1/pay")
    assert (res.status_code == 404, "Ben should not see the visit of Ana")
    assert (charges == [], "nothing should be charged")
