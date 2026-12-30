import type { Firestore } from "firebase-admin/firestore";
import type Stripe from "stripe";
import { HttpError } from "../errors.js";

interface Order {
  payerId: string;
  proId: string;
  kind: "quote" | "visit" | "materials" | "tip";
  label: string;
  jobId?: string;
}

export class PaymentsService {
  constructor(
    private readonly stripe: Stripe,
    private readonly db: Firestore,
    private readonly webOrigin: string,
  ) {}

  /** Writes a pending payment first, so the webhook always has a record to update. */
  async reserve(order: Order): Promise<string> {
    const ref = await this.db.collection("payments").add({ ...order, status: "pending", createdAt: new Date() });
    return ref.id;
  }

  async startCheckout(order: Order, amountCents: number): Promise<string | null> {
    const paymentId = await this.reserve(order);
    const session = await this.stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [
        {
          quantity: 1,
          price_data: { currency: "usd", unit_amount: amountCents, product_data: { name: order.label } },
        },
      ],
      metadata: { paymentId },
      success_url: `${this.webOrigin}/?paid=${paymentId}`,
      cancel_url: this.webOrigin,
    });
    return session.url;
  }

  /** Marks a payment as paid. A repeated Stripe event changes nothing the second time. */
  async recordPaid(session: Stripe.Checkout.Session): Promise<Order | null> {
    const paymentId = session.metadata?.paymentId;
    if (!paymentId) return null;
    const ref = this.db.doc(`payments/${paymentId}`);

    return this.db.runTransaction(async (tx) => {
      const payment = await tx.get(ref);
      if (!payment.exists) return null;
      if (payment.get("status") === "pending") {
        tx.update(ref, {
          status: "paid",
          amountCents: session.amount_total,
          paymentIntentId: session.payment_intent,
        });
      }
      return payment.data() as Order;
    });
  }

  async refund(paymentId: string, proId: string): Promise<void> {
    const ref = this.db.doc(`payments/${paymentId}`);
    const payment = await ref.get();
    if (payment.get("proId") !== proId) throw new HttpError(404, "Payment not found");
    if (payment.get("status") !== "paid") throw new HttpError(409, "This payment cannot be refunded");

    await this.stripe.refunds.create(
      { payment_intent: payment.get("paymentIntentId") },
      { idempotencyKey: `refund-${paymentId}` },
    );
    await ref.update({ status: "refunded" });
  }
}
