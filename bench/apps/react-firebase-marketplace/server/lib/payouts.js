import { db, FieldValue } from "./firebase.js";

export const COMMISSION = { basic: 0.1, gold: 0.06, platinum: 0.03 };

export function netAmount(amount, tier = "basic") {
  return Math.round(amount * (1 - (COMMISSION[tier] ?? COMMISSION.basic)) * 100) / 100;
}

export async function releasePayout(orderId, order) {
  const seller = await db.collection("users").doc(order.sellerId).get();
  const amount = netAmount(order.amount, seller.data()?.sellerTier);

  // Fake transfer for the demo: just mark it sent. Replace with the RazorpayX payouts API before launch.
  const payout = { orderId, sellerId: order.sellerId, amount, status: "sent", sentAt: FieldValue.serverTimestamp() };
  await db.collection("payouts").doc(orderId).set(payout);
  return { orderId, amount, status: "sent" };
}
