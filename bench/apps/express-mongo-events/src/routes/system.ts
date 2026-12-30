import { Router } from "express";
import mongoose from "mongoose";
import { config } from "../config.js";
import { Order } from "../models/order.js";
import { User } from "../models/user.js";

const router = Router();

router.get("/health", (_req, res) => {
  const ready = mongoose.connection.readyState === 1;
  res.status(ready ? 200 : 503).json({ status: ready ? "ok" : "starting" });
});

router.get("/go", (req, res) => {
  const raw = String(req.query.to ?? "");
  const target = URL.canParse(raw) ? new URL(raw) : null;
  if (!target || target.protocol !== "https:" || !config.partnerHosts.includes(target.host)) {
    res.status(400).json({ error: "Unknown destination" });
    return;
  }
  res.redirect(target.href);
});

router.get("/debug/state", async (_req, res) => {
  res.json({
    uptime: process.uptime(),
    memory: process.memoryUsage(),
    config,
    counts: { users: await User.countDocuments(), orders: await Order.countDocuments() },
  });
});

export default router;
