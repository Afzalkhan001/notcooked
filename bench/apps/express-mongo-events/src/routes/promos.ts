import { Router } from "express";
import { z } from "zod";
import { authenticate, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import { Promo } from "../models/promo.js";

const router = Router();

const promoSchema = z.object({
  code: z.string().min(4).max(24),
  percentOff: z.number().int().min(1).max(100),
  expiresAt: z.coerce.date(),
});

router.get("/:code", async (req, res) => {
  const promo = await Promo.findOne({
    code: req.params.code.toUpperCase(),
    expiresAt: { $gt: new Date() },
  });
  if (!promo) {
    res.status(404).json({ error: "This code is not valid" });
    return;
  }
  res.json({ code: promo.code, percentOff: promo.percentOff });
});

router.post(
  "/",
  authenticate,
  requireRole("organizer", "admin"),
  validateBody(promoSchema),
  async (req, res) => {
    const promo = await Promo.create({ ...req.body, createdBy: req.user!.id });
    res.status(201).json(promo);
  },
);

router.delete("/:code", async (req, res) => {
  const { deletedCount } = await Promo.deleteOne({ code: req.params.code.toUpperCase() });
  res.status(deletedCount ? 204 : 404).end();
});

export default router;
