import { createHash, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { config } from "../config.js";
import { redeemTicket } from "../services/tickets.js";

const router = Router();

const digest = (value: string) => createHash("sha256").update(value).digest();

// Door scanners are shared devices, so they send a device key instead of a user token.
router.use((req, res, next) => {
  const key = req.get("x-device-key") ?? "";
  if (!timingSafeEqual(digest(key), digest(config.gateDeviceKey))) {
    res.status(401).json({ error: "Unknown device" });
    return;
  }
  next();
});

router.post("/scan", async (req, res) => {
  const result = await redeemTicket(String(req.body?.code ?? ""));
  res.status(result.ok ? 200 : 409).json(result);
});

export default router;
