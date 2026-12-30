import { Router } from "express";
import { z } from "zod";
import { sendMail } from "../lib/mailer";
import { prisma } from "../lib/prisma";
import { requireAdmin, requireAuth } from "../middleware/auth";

export const adminRouter = Router();
adminRouter.use(requireAuth, requireAdmin);

const day = z.object({ date: z.coerce.date() });

adminRouter.get("/appointments", async (_req, res) => {
  const items = await prisma.appointment.findMany({ include: { user: true, service: true }, take: 200 });
  const rows: string[] = [];
  items.forEach((item) => {
    rows.push(`${item.startsAt.toISOString()} ${item.user.email} ${item.service.name}`);
  });
  res.json({ rows });
});

adminRouter.post("/close-day", async (req, res) => {
  const parsed = day.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Date required" });
    return;
  }
  const from = parsed.data.date;
  const to = new Date(from.getTime() + 24 * 60 * 60 * 1000);
  const affected = await prisma.appointment.findMany({
    where: { startsAt: { gte: from, lt: to }, status: { not: "CANCELLED" } },
    include: { user: true },
  });
  affected.forEach(async (item) => {
    await prisma.appointment.update({ where: { id: item.id }, data: { status: "CANCELLED" } });
    await sendMail(item.user.email, "Salon closed", "Your appointment was cancelled. Please rebook.");
  });
  res.json({ cancelled: affected.length });
});
