import { db, FieldValue } from "./firebase.js";

export async function notifyOrderPaid(order) {
  const recipients = [order.buyerId, order.sellerId];

  recipients.forEach(async (uid) => {
    await db.collection("users").doc(uid).collection("notifications").add({
      text: `Payment received for ${order.title}`,
      createdAt: FieldValue.serverTimestamp(),
    });
  });
}

export async function markAllRead(uid) {
  const snap = await db.collection("users").doc(uid).collection("notifications").get();
  for (const note of snap.docs) {
    await note.ref.update({ read: true });
  }
}
