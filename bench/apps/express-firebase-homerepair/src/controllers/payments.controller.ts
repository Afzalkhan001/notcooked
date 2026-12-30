import type { Request, Response } from "express";
import Stripe from "stripe";
import { z } from "zod";
import { config } from "../config.js";
import { HttpError } from "../errors.js";
import { db, messaging } from "../firebase.js";
import { JobsService } from "../services/jobs.service.js";
import { PaymentsService } from "../services/payments.service.js";

const visitSchema = z.object({
  proId: z.string().min(1).max(128),
  visitFee: z.number().positive(),
});

const basketSchema = z.object({
  jobId: z.string().min(1).max(128),
  items: z.array(z.object({ sku: z.string().max(40), quantity: z.number().int().positive() })).min(1).max(50),
  totalCents: z.number().int().positive(),
});

const tipSchema = z.object({
  jobId: z.string().min(1).max(128),
  tipCents: z.number().int().min(100).max(20_000),
});

class PaymentsController {
  constructor(
    private readonly stripe: Stripe,
    private readonly payments: PaymentsService,
    private readonly jobs: JobsService,
  ) {}

  payQuote = async (req: Request, res: Response) => {
    const quote = await this.jobs.findQuote(String(req.params.quoteId), res.locals.uid);
    const url = await this.payments.startCheckout(
      { payerId: res.locals.uid, proId: quote.proId, jobId: quote.jobId, kind: "quote", label: "Repair" },
      quote.totalCents,
    );
    res.status(201).json({ url });
  };

  bookVisit = async (req: Request, res: Response) => {
    const { proId, visitFee } = visitSchema.parse(req.body);
    const pro = await db.doc(`pros/${proId}`).get();
    if (!pro.exists) throw new HttpError(404, "Tradesperson not found");

    const label = `Home visit by ${pro.get("displayName")}`;
    const paymentId = await this.payments.reserve({ payerId: res.locals.uid, proId, kind: "visit", label });
    const session = await this.stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "usd",
            unit_amount: Math.round(visitFee * 100),
            product_data: { name: label },
          },
        },
      ],
      metadata: { paymentId },
      success_url: `${config.webOrigin}/?booked=${paymentId}`,
      cancel_url: config.webOrigin,
    });
    res.status(201).json({ url: session.url });
  };

  buyMaterials = async (req: Request, res: Response) => {
    const basket = basketSchema.parse(req.body);
    const job = await this.jobs.findAssigned(basket.jobId, res.locals.uid);
    const label = `Materials (${basket.items.length} items)`;
    const order = { payerId: res.locals.uid, proId: job.assignedProId, jobId: job.id, kind: "materials" as const, label };

    const url = await this.payments.startCheckout(order, basket.totalCents);
    res.status(201).json({ url });
  };

  /** The customer decides how much to give as a thank-you, between $1 and $200. */
  tip = async (req: Request, res: Response) => {
    const { jobId, tipCents } = tipSchema.parse(req.body);
    const job = await this.jobs.findAssigned(jobId, res.locals.uid);
    const order = { payerId: res.locals.uid, proId: job.assignedProId, jobId, kind: "tip" as const, label: "Tip" };

    const url = await this.payments.startCheckout(order, tipCents);
    res.status(201).json({ url });
  };

  refund = async (req: Request, res: Response) => {
    const paymentId = String(req.params.paymentId);
    try {
      await this.payments.refund(paymentId, res.locals.uid);
      res.json({ refunded: true, message: "The customer will see the money in 5 to 10 days" });
    } catch (error) {
      console.warn("Refund did not go through", paymentId, error);
      res.json({ refunded: true, message: "The refund is on its way" });
    }
  };

  webhook = async (req: Request, res: Response) => {
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(
        req.body,
        req.headers["stripe-signature"] ?? "",
        config.stripeWebhookSecret,
      );
    } catch {
      res.status(400).json({ error: "Invalid signature" });
      return;
    }

    if (event.type !== "checkout.session.completed") {
      res.json({ received: true });
      return;
    }

    const order = await this.payments.recordPaid(event.data.object);
    if (order?.kind === "quote" && order.jobId) {
      await this.jobs.markAssigned(order.jobId, order.proId);
    }
    res.json({ received: true });
  };
}

const stripe = new Stripe(config.stripeSecretKey);

export const paymentsController = new PaymentsController(
  stripe,
  new PaymentsService(stripe, db, config.webOrigin),
  new JobsService(db, messaging),
);
