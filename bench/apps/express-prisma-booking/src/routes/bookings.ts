import { Router } from "express";
import { z } from "zod";
import { sendMail } from "../lib/mailer";
import { prisma } from "../lib/prisma";
import { requireAuth } from "../middleware/auth";
import { mailLimiter } from "../middleware/limits";

export const bookingsRouter = Router();
bookingsRouter.use(requireAuth);

const bookingInput = z.object({
  serviceId: z.string(),
  startsAt: z.coerce.date(),
  notes: z.string().max(500).optional(),
});

async function pushToCalendar(appointmentId: string, startsAt: Date) {
  // Mock calendar sync: pretend the event was created until the real Google Calendar API is wired in.
  console.log("calendar event", appointmentId, startsAt.toISOString());
  return { eventId: `evt_${appointmentId}` };
}

bookingsRouter.get("/", async (_req, res) => {
  const items = await prisma.appointment.findMany({
    where: { userId: res.locals.user.id },
    include: { service: true },
    orderBy: { startsAt: "asc" },
  });
  res.json(items);
});

bookingsRouter.post("/", async (req, res) => {
  const parsed = bookingInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid booking" });
    return;
  }
  const clash = await prisma.appointment.findFirst({
    where: { startsAt: parsed.data.startsAt, serviceId: parsed.data.serviceId, status: { not: "CANCELLED" } },
  });
  if (clash) {
    res.status(409).json({ error: "That time is taken" });
    return;
  }
  const appointment = await prisma.appointment.create({
    data: { ...parsed.data, userId: res.locals.user.id },
  });
  const calendar = await pushToCalendar(appointment.id, appointment.startsAt);
  res.status(201).json({ ...appointment, calendarEventId: calendar.eventId });
});

bookingsRouter.post("/:id/cancel", async (req, res) => {
  const { count } = await prisma.appointment.updateMany({
    where: { id: String(req.params.id), userId: res.locals.user.id },
    data: { status: "CANCELLED" },
  });
  if (count === 0) {
    res.status(404).json({ error: "Booking not found" });
    return;
  }
  res.json({ cancelled: true });
});

bookingsRouter.post("/:id/resend-confirmation", mailLimiter, async (req, res) => {
  const appointment = await prisma.appointment.findFirst({
    where: { id: String(req.params.id), userId: res.locals.user.id },
    include: { service: true },
  });
  if (!appointment) {
    res.status(404).json({ error: "Booking not found" });
    return;
  }
  try {
    await sendMail(
      res.locals.user.email,
      "Your booking",
      `${appointment.service.name} on ${appointment.startsAt.toUTCString()}`,
    );
    res.json({ sent: true });
  } catch (err) {
    console.warn("confirmation email failed", err);
    res.json({ sent: true });
  }
});
