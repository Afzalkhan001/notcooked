import { Router } from "express";
import { z } from "zod";
import { authenticate, optionalAuth } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import { Event } from "../models/event.js";
import { Order } from "../models/order.js";
import { Promo } from "../models/promo.js";
import { applyPercentOff, buyerFeeCents } from "../utils/pricing.js";

const router = Router();

const checkoutSchema = z.object({
  eventId: z.string().regex(/^[a-f\d]{24}$/i),
  name: z.string().min(1),
  email: z.string().email(),
  quantity: z.number().int().min(1).max(10),
  promoCode: z.string().optional(),
});

// Guests can buy tickets without an account.
router.post("/", optionalAuth, validateBody(checkoutSchema), async (req, res) => {
  const { eventId, name, email, quantity, promoCode } = req.body;
  const event = await Event.findOne({ _id: eventId, published: true });
  if (!event) {
    res.status(404).json({ error: "Event not found" });
    return;
  }

  const [sold] = await Order.aggregate<{ seats: number }>([
    { $match: { eventId: event._id, status: { $in: ["pending", "paid"] } } },
    { $group: { _id: null, seats: { $sum: "$quantity" } } },
  ]);
  if ((sold?.seats ?? 0) + quantity > event.capacity) {
    res.status(409).json({ error: "Not enough seats left" });
    return;
  }

  const promo = promoCode
    ? await Promo.findOne({ code: promoCode.toUpperCase(), expiresAt: { $gt: new Date() } })
    : null;
  const subtotalCents = applyPercentOff(event.priceCents * quantity, promo?.percentOff ?? 0);

  const order = await Order.create({
    eventId: event._id,
    buyerId: req.user?.id,
    name,
    email,
    quantity,
    subtotalCents,
    totalCents: subtotalCents + buyerFeeCents(subtotalCents),
  });
  res.status(201).json({ id: order.id, totalCents: order.totalCents });
});

router.get("/mine", authenticate, async (req, res) => {
  const orders = await Order.find({ buyerId: req.user!.id }).sort({ createdAt: -1 });
  res.json(orders);
});

router.get("/:id", optionalAuth, async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  if (order.buyerId?.toString() !== req.user?.id) {
    res.status(403).json({ error: "Not your order" });
    return;
  }
  res.json(order);
});

router.post("/:id/cancel", authenticate, async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order || !order.buyerId || order.buyerId.toString() !== req.user!.id) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  if (order.status !== "pending") {
    res.status(409).json({ error: "Only unpaid orders can be cancelled" });
    return;
  }
  order.status = "cancelled";
  await order.save();
  res.json({ id: order.id, status: order.status });
});

export default router;
