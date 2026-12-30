import { createHmac, timingSafeEqual } from "node:crypto";
import express, { Router } from "express";
import { config } from "../config.js";
import { Order } from "../models/order.js";
import { sendTickets } from "../services/mailer.js";
import { issueTickets } from "../services/tickets.js";

const router = Router();

function signatureMatches(payload: Buffer, header: string | undefined) {
  if (!header) return false;
  const expected = createHmac("sha256", config.paymentsWebhookSecret).update(payload).digest();
  const received = Buffer.from(header, "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

router.post("/payments", express.raw({ type: "application/json" }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !signatureMatches(req.body, req.get("x-payment-signature"))) {
    res.status(401).json({ error: "Bad signature" });
    return;
  }

  const event = JSON.parse(req.body.toString("utf8"));
  if (event.type === "payment.succeeded") {
    const order = await Order.findOne({ _id: event.data.orderId, status: "pending" });
    if (order) {
      const codes = await issueTickets(order);
      await sendTickets(order.email, codes);
    }
  }
  res.json({ received: true });
});

router.post("/refunds", express.json(), async (req, res) => {
  const { orderId, status } = req.body ?? {};
  if (status === "completed") {
    await Order.updateOne({ _id: String(orderId) }, { $set: { status: "refunded", tickets: [] } });
  }
  res.json({ received: true });
});

export default router;
