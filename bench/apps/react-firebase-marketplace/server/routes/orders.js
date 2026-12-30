import { Router } from "express";
import { db } from "../lib/firebase.js";
import { requireAdmin } from "../middleware/auth.js";
import { releasePayout } from "../lib/payouts.js";

const router = Router();

router.get("/", async (req, res) => {
  try {
    const snap = await db.collection("orders").where("buyerId", "==", req.user.uid).limit(50).get();
    res.json({ orders: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load your orders" });
  }
});

router.post("/:id/payout", requireAdmin, async (req, res) => {
  const order = await db.collection("orders").doc(req.params.id).get();
  if (order.data()?.status !== "paid") return res.status(409).json({ error: "Order is not paid" });
  const payout = await releasePayout(order.id, order.data());
  res.json({ payout });
});

export default router;
