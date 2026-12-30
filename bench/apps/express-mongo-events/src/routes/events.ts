import { Router } from "express";
import slugify from "slugify";
import { z } from "zod";
import { authenticate, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import { Event } from "../models/event.js";
import { Order } from "../models/order.js";

const router = Router();

router.get("/", async (_req, res) => {
  const events = await Event.find({ published: true, startsAt: { $gte: new Date() } })
    .sort({ startsAt: 1 })
    .select("slug title venue startsAt priceCents");
  res.json(events);
});

router.get("/:slug", async (req, res) => {
  const event = await Event.findOne({ slug: req.params.slug, published: true }).select(
    "-organizerId",
  );
  if (!event) {
    res.status(404).json({ error: "Event not found" });
    return;
  }
  res.json(event);
});

router.get("/:id/attendees", async (req, res) => {
  const orders = await Order.find({ eventId: req.params.id, status: "paid" })
    .sort({ name: 1 })
    .select("name email quantity tickets");
  res.json(orders);
});

router.use(authenticate, requireRole("organizer", "admin"));

const eventSchema = z.object({
  title: z.string().min(3).max(120),
  venue: z.string().min(1),
  startsAt: z.coerce.date(),
  priceCents: z.number().int().nonnegative(),
  capacity: z.number().int().positive(),
});

router.post("/", validateBody(eventSchema), async (req, res) => {
  const suffix = Date.now().toString(36);
  const event = await Event.create({
    ...req.body,
    slug: `${slugify(req.body.title, { lower: true, strict: true })}-${suffix}`,
    organizerId: req.user!.id,
  });
  res.status(201).json(event);
});

const eventPatchSchema = eventSchema.partial().extend({ published: z.boolean().optional() });

router.patch("/:id", validateBody(eventPatchSchema), async (req, res) => {
  const event = await Event.findById(req.params.id);
  if (!event) {
    res.status(404).json({ error: "Event not found" });
    return;
  }
  if (req.user!.role !== "admin" && event.organizerId.toString() !== req.user!.id) {
    res.status(403).json({ error: "Not your event" });
    return;
  }
  event.set(req.body);
  await event.save();
  res.json(event);
});

export default router;
