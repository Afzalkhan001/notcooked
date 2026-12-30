import type { Request, Response } from "express";
import { Router } from "express";
import Stripe from "stripe";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { requireAuth } from "../middleware/auth";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "sk_not_configured");

export const paymentsRouter = Router();
paymentsRouter.use(requireAuth);

async function ownAppointment(id: string, userId: string) {
  return prisma.appointment.findFirst({ where: { id, userId }, include: { service: true } });
}

paymentsRouter.post("/deposit", async (req, res) => {
  const appointment = await ownAppointment(String(req.body.appointmentId), res.locals.user.id);
  if (!appointment) {
    res.status(404).json({ error: "Booking not found" });
    return;
  }
  const intent = await stripe.paymentIntents.create({
    amount: appointment.service.depositCents,
    currency: "usd",
    metadata: { appointmentId: appointment.id, kind: "deposit" },
  });
  res.json({ clientSecret: intent.client_secret });
});

const balanceInput = z.object({ appointmentId: z.string(), amount: z.number().int().positive() });

paymentsRouter.post("/balance", async (req, res) => {
  const parsed = balanceInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid payment" });
    return;
  }
  const appointment = await ownAppointment(parsed.data.appointmentId, res.locals.user.id);
  if (!appointment) {
    res.status(404).json({ error: "Booking not found" });
    return;
  }
  const intent = await stripe.paymentIntents.create({
    amount: parsed.data.amount,
    currency: "usd",
    metadata: { appointmentId: appointment.id, kind: "balance" },
  });
  res.json({ clientSecret: intent.client_secret });
});

paymentsRouter.post("/tip", async (req, res) => {
  const parsed = z.object({ tipCents: z.number().int().min(100).max(20000) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Tip must be between $1 and $200" });
    return;
  }
  const intent = await stripe.paymentIntents.create({
    amount: parsed.data.tipCents,
    currency: "usd",
    metadata: { kind: "tip", userId: res.locals.user.id },
  });
  res.json({ clientSecret: intent.client_secret });
});

export async function stripeWebhook(req: Request, res: Response) {
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      String(req.headers["stripe-signature"]),
      process.env.STRIPE_WEBHOOK_SECRET ?? "",
    );
  } catch {
    res.status(400).send("Bad signature");
    return;
  }
  if (event.type === "payment_intent.succeeded") {
    const intent = event.data.object;
    if (intent.metadata.kind === "deposit") {
      await prisma.appointment.update({
        where: { id: intent.metadata.appointmentId },
        data: { status: "CONFIRMED", paymentIntentId: intent.id },
      });
    }
  }
  res.json({ received: true });
}
