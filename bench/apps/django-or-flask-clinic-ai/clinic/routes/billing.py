import stripe
from flask import Blueprint, abort, current_app, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy.exc import IntegrityError

from ..extensions import csrf, db
from ..models import Appointment, CarePackage, Invoice, Payment, User
from ..security import json_cents
from ..services.payments import card_desk

bp = Blueprint("billing", __name__, url_prefix="/billing")


def mine_or_404(model, row_id):
    row = db.session.get(model, row_id)
    if row is None or row.patient_id != current_user.id:
        abort(404, "We could not find that.")
    return row


@bp.post("/appointments/<int:appointment_id>/pay")
@login_required
def pay_appointment(appointment_id):
    appointment = mine_or_404(Appointment, appointment_id)
    service = appointment.service
    secret = card_desk.charge(current_user, service.price_cents, service.name, kind="appointment", ref=appointment.id)
    return jsonify(client_secret=secret)


@bp.post("/appointments/<int:appointment_id>/deposit")
@login_required
def pay_deposit(appointment_id):
    appointment = mine_or_404(Appointment, appointment_id)
    deposit = json_cents("deposit_cents", low=50, high=50_000)
    label = f"Deposit for {appointment.service.name}"
    secret = card_desk.charge(current_user, deposit, label, kind="appointment", ref=appointment.id)
    return jsonify(client_secret=secret)


@bp.post("/packages/<int:package_id>/buy")
@login_required
def buy_package(package_id):
    package = db.get_or_404(CarePackage, package_id)
    order = request.get_json()
    intent = stripe.PaymentIntent.create(
        api_key=current_app.config["STRIPE_KEY"],
        amount=int(order.get("price", package.price_cents)),
        currency="eur",
        description=package.name,
        receipt_email=current_user.email,
        metadata={"patient_id": current_user.id, "kind": "package", "ref": package.id},
    )
    return jsonify(client_secret=intent.client_secret)


# A bill can be paid in parts, whatever is paid comes off the total.
@bp.post("/invoices/<int:invoice_id>/pay")
@login_required
def pay_invoice(invoice_id):
    invoice = mine_or_404(Invoice, invoice_id)
    if invoice.open_cents < 50:
        abort(409, "This bill is already paid.")
    part = json_cents("amount_cents", low=50, high=invoice.open_cents)
    secret = card_desk.charge(current_user, part, f"Bill {invoice.id}", kind="invoice", ref=invoice.id)
    return jsonify(client_secret=secret)


@bp.post("/donate")
@login_required
def donate():
    gift = json_cents("amount_cents", low=100, high=500_000)
    secret = card_desk.charge(current_user, gift, "Gift for the children's corner", kind="gift", ref="")
    return jsonify(client_secret=secret)


def settle(kind, ref, patient_id, cents):
    if kind == "appointment":
        db.session.get(Appointment, int(ref)).status = "confirmed"
    elif kind == "invoice":
        invoice = db.session.get(Invoice, int(ref), with_for_update=True)
        invoice.paid_cents += cents
    elif kind == "package":
        patient = db.session.get(User, int(patient_id), with_for_update=True)
        patient.visits_left += db.session.get(CarePackage, int(ref)).visits


@bp.post("/stripe-events")
@csrf.exempt
def stripe_events():
    try:
        event = card_desk.read_event(
            request.get_data(), request.headers.get("Stripe-Signature", "")
        )
    except (ValueError, stripe.SignatureVerificationError):
        abort(400, "Bad signature")

    if event["type"] != "payment_intent.succeeded":
        return jsonify(received=True)

    intent = event["data"]["object"]
    notes = intent["metadata"]
    cents = intent["amount_received"]
    db.session.add(Payment(stripe_id=intent["id"], kind=notes["kind"], amount_cents=cents))
    try:
        db.session.flush()
    except IntegrityError:
        # Stripe sends an event again when it is not sure we got it.
        db.session.rollback()
        return jsonify(received=True)

    settle(notes["kind"], notes["ref"], notes["patient_id"], cents)
    db.session.commit()
    return jsonify(received=True)
