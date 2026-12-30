import bcrypt from "bcryptjs";
import { Router } from "express";
import { Event } from "../models/event.js";
import { User } from "../models/user.js";

const router = Router();

router.post("/seed", async (_req, res) => {
  await Promise.all([User.deleteMany({}), Event.deleteMany({})]);

  const organizer = await User.create({
    email: "organizer@example.com",
    name: "Olive Organizer",
    role: "organizer",
    passwordHash: await bcrypt.hash("password123", 10),
  });
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);
  await Event.insertMany([
    {
      slug: "harbour-jazz-night",
      title: "Harbour Jazz Night",
      venue: "Pier 4",
      startsAt: inDays(14),
      priceCents: 3500,
      capacity: 120,
      published: true,
      organizerId: organizer._id,
    },
    {
      slug: "indie-film-marathon",
      title: "Indie Film Marathon",
      venue: "The Lantern",
      startsAt: inDays(30),
      priceCents: 1800,
      capacity: 60,
      published: true,
      organizerId: organizer._id,
    },
  ]);
  res.status(201).json({ ok: true });
});

export default router;
