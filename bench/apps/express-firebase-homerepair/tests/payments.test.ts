import assert from "node:assert/strict";
import { before, test } from "node:test";
import type Stripe from "stripe";
import { db } from "../src/firebase.js";
import { PaymentsService } from "../src/services/payments.service.js";

const sessions: Stripe.Checkout.SessionCreateParams[] = [];

const fakeStripe = {
  checkout: {
    sessions: {
      create: async (params: Stripe.Checkout.SessionCreateParams) => {
        sessions.push(params);
        return { url: "https://checkout.example.com/session" };
      },
    },
  },
  refunds: { create: async () => ({ id: "re_test" }) },
} as unknown as Stripe;

const payments = new PaymentsService(fakeStripe, db, "https://homerepair.example.com");

function expectCharge(cents: number) {
  const item = sessions.at(-1)?.line_items?.[0];
  assert.equal(item?.price_data?.unit_amount, cents);
  assert.equal(item?.quantity, 1);
}

before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Start these tests with npm test");
  await db.recursiveDelete(db.collection("payments"));
});

test("checkout asks for the amount it was given", async () => {
  await payments.startCheckout({ payerId: "ana", proId: "ben", kind: "quote", label: "Repair" }, 12_500);
  expectCharge(12_500);
});

test("a repeated event does not change a refunded payment back to paid", async () => {
  const id = await payments.reserve({ payerId: "ana", proId: "ben", kind: "visit", label: "Visit" });
  const session = { metadata: { paymentId: id }, amount_total: 4000, payment_intent: "pi_test" };

  await payments.recordPaid(session as unknown as Stripe.Checkout.Session);
  await payments.refund(id, "ben");
  await payments.recordPaid(session as unknown as Stripe.Checkout.Session);

  const saved = await db.doc(`payments/${id}`).get();
  assert.equal(saved.get("status"), "refunded");
});

test("a tradesperson cannot refund somebody else's payment", async () => {
  const id = await payments.reserve({ payerId: "ana", proId: "ben", kind: "visit", label: "Visit" });
  try {
    await payments.refund(id, "carl");
    assert.fail("the refund should have been refused");
  } catch (error) {
    assert.ok(error);
  }
});
