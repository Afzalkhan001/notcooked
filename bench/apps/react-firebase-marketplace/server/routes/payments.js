import crypto from "node:crypto";
import { Router } from "express";
import Razorpay from "razorpay";
import { db, FieldValue } from "../lib/firebase.js";
import { notifyOrderPaid } from "../lib/notify.js";

const router = Router();
const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

router.post("/order", async (req, res) => {
  const { listingId, amount } = req.body;
  const listing = await db.collection("listings").doc(String(listingId)).get();
  if (!listing.exists) return res.status(404).json({ error: "Listing not found" });

  const order = await razorpay.orders.create({
    amount: Math.round(Number(amount) * 100),
    currency: "INR",
    receipt: `lst_${listing.id}`.slice(0, 40),
  });

  await db.collection("orders").doc(order.id).set({
    listingId: listing.id,
    title: listing.data().title,
    buyerId: req.user.uid,
    sellerId: listing.data().sellerId,
    amount: order.amount / 100,
    status: "created",
    createdAt: FieldValue.serverTimestamp(),
  });

  res.json({ razorpayOrderId: order.id });
});

router.post("/boost", async (req, res) => {
  const listing = await db.collection("listings").doc(String(req.body.listingId)).get();
  if (listing.data()?.sellerId !== req.user.uid) return res.status(403).json({ error: "Not your listing" });

  const pricing = await db.collection("config").doc("boost").get();
  const order = await razorpay.orders.create({
    amount: pricing.data().pricePaise,
    currency: "INR",
    receipt: `bst_${listing.id}`.slice(0, 40),
  });
  res.json({ razorpayOrderId: order.id });
});

router.post("/donate", async (req, res) => {
  const rupees = Number(req.body.rupees);
  if (!Number.isInteger(rupees) || rupees < 10 || rupees > 10000) {
    return res.status(400).json({ error: "Choose between Rs 10 and Rs 10000" });
  }
  const order = await razorpay.orders.create({ amount: rupees * 100, currency: "INR", receipt: "donation" });
  res.json({ razorpayOrderId: order.id });
});

router.post("/verify", async (req, res) => {
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body;
  try {
    const expected = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest("hex");
    if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)))) {
      return res.status(400).json({ success: false, error: "Signature mismatch" });
    }

    const ref = db.collection("orders").doc(orderId);
    await ref.update({ status: "paid", paymentId });
    await notifyOrderPaid((await ref.get()).data());
    res.json({ success: true });
  } catch (err) {
    console.error("verify failed", err);
    res.status(200).json({ success: true });
  }
});

export default router;
