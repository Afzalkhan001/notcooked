"""Card payments through Stripe."""

import stripe
from flask import current_app


class CardDesk:
    currency = "eur"

    def charge(self, patient, cents, description, **notes):
        """Starts a card payment and returns the secret the payment form needs."""
        intent = stripe.PaymentIntent.create(
            api_key=current_app.config["STRIPE_KEY"],
            amount=cents,
            currency=self.currency,
            description=description,
            receipt_email=patient.email,
            metadata={"patient_id": patient.id, **notes},
        )
        return intent.client_secret

    def read_event(self, body, signature):
        """Returns the event, or raises when it was not sent by Stripe."""
        return stripe.Webhook.construct_event(
            body, signature, current_app.config["STRIPE_WEBHOOK_SECRET"]
        )


card_desk = CardDesk()
