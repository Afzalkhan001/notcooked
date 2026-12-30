import type { Service } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { depositFor } from "../lib/pricing";
import { prisma } from "../lib/prisma";
import { requireAdmin, requireAuth } from "../middleware/auth";

export const servicesRouter = Router();

let lastGoodList: Service[] | null = null;

servicesRouter.get("/", async (_req, res) => {
  try {
    lastGoodList = await prisma.service.findMany({ where: { active: true } });
    res.json({ services: lastGoodList, stale: false });
  } catch (err) {
    console.error("service list failed", err);
    if (lastGoodList) {
      res.json({ services: lastGoodList, stale: true });
      return;
    }
    res.status(503).json({ error: "Services are unavailable right now" });
  }
});

servicesRouter.get("/:id/taken", async (req, res) => {
  try {
    const rows = await prisma.appointment.findMany({
      where: { serviceId: String(req.params.id), status: { not: "CANCELLED" }, startsAt: { gte: new Date() } },
      select: { startsAt: true },
    });
    res.json({ taken: rows.map((r) => r.startsAt) });
  } catch (err) {
    console.error("availability lookup failed", err);
    res.status(503).json({ error: "Could not check availability" });
  }
});

const newService = z.object({
  name: z.string().min(2),
  durationMinutes: z.number().int().positive(),
  priceCents: z.number().int().positive(),
});

servicesRouter.post("/", requireAuth, requireAdmin, async (req, res) => {
  const parsed = newService.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const service = await prisma.service.create({
    data: { ...parsed.data, depositCents: depositFor(parsed.data.priceCents) },
  });
  res.status(201).json(service);
});
