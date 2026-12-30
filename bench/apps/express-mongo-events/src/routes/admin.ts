import { Router } from "express";
import { Event } from "../models/event.js";
import { Order } from "../models/order.js";
import { User } from "../models/user.js";
import { organizerFeeCents } from "../utils/pricing.js";

const router = Router();

router.get("/users", async (_req, res) => {
  const users = await User.find().sort({ createdAt: -1 }).limit(200);
  res.json(users);
});

router.delete("/users/:id", async (req, res) => {
  if (req.params.id === req.user?.id) {
    res.status(400).json({ error: "You cannot delete your own account" });
    return;
  }
  await User.findByIdAndDelete(req.params.id);
  res.status(204).end();
});

router.get("/payouts/:eventId", async (req, res) => {
  const event = await Event.findById(req.params.eventId);
  if (!event) {
    res.status(404).json({ error: "Event not found" });
    return;
  }
  const paid = await Order.find({ eventId: event._id, status: "paid" });
  const gross = paid.reduce((sum, order) => sum + order.subtotalCents, 0);
  const fee = organizerFeeCents(gross);
  res.json({ event: event.title, orders: paid.length, gross, fee, payout: gross - fee });
});

export default router;
