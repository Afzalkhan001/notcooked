const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { defineSecret } = require('firebase-functions/params');
const { HttpsError, onCall, onRequest } = require('firebase-functions/v2/https');
const Razorpay = require('razorpay');
const { db, ownOrder, requireUser } = require('./shared');

const KEY_ID = defineSecret('RAZORPAY_KEY_ID');
const KEY_SECRET = defineSecret('RAZORPAY_KEY_SECRET');
const WEBHOOK_SECRET = defineSecret('RAZORPAY_WEBHOOK_SECRET');
const RAZORPAY_SECRETS = [KEY_ID, KEY_SECRET];

/** The cash desk: everything that asks Razorpay for something. */
class Till {
  get desk() {
    this.client ??= new Razorpay({ key_id: KEY_ID.value(), key_secret: KEY_SECRET.value() });
    return this.client;
  }

  async open(amount, notes) {
    const bill = await this.desk.orders.create({ amount, currency: 'INR', notes });
    return { billId: bill.id, amount: bill.amount };
  }

  refund(paymentId) {
    return this.desk.payments.refund(paymentId, { speed: 'normal' });
  }
}

const till = new Till();

const startPayment = onCall({ secrets: RAZORPAY_SECRETS }, async (request) => {
  const uid = requireUser(request);
  const { ref, order } = await ownOrder(uid, request.data.orderId);
  if (order.status !== 'new') {
    throw new HttpsError('failed-precondition', 'This order is already paid or cancelled.');
  }
  return till.open(order.totalPaise, { kind: 'order', orderId: ref.id });
});

const renewPass = onCall({ secrets: RAZORPAY_SECRETS }, async (request) => {
  const uid = requireUser(request);
  const { months, pricePaise } = request.data;
  if (!Number.isInteger(months) || months < 1 || months > 12) {
    throw new HttpsError('invalid-argument', 'Pick 1 to 12 months.');
  }
  return till.open(months * pricePaise, { kind: 'pass', uid, months: String(months) });
});

// Customers pick the tip themselves, from 10 to 1000 rupees.
const tipCourier = onCall({ secrets: RAZORPAY_SECRETS }, async (request) => {
  const uid = requireUser(request);
  const { ref, order } = await ownOrder(uid, request.data.orderId);
  const { amountPaise } = request.data;
  if (!order.courierId) {
    throw new HttpsError('failed-precondition', 'There is no courier to tip yet.');
  }
  if (!Number.isInteger(amountPaise) || amountPaise < 1000 || amountPaise > 100000) {
    throw new HttpsError('invalid-argument', 'A tip is between 10 and 1000 rupees.');
  }
  return till.open(amountPaise, { kind: 'tip', orderId: ref.id, courierId: order.courierId });
});

/** Books a paid bill once, however many times Razorpay tells us about it. */
async function bookPayment(paymentId, amount, notes) {
  const paymentRef = db.collection('payments').doc(paymentId);
  await db.runTransaction(async (tx) => {
    if ((await tx.get(paymentRef)).exists) return;

    if (notes.kind === 'pass') {
      const userRef = db.collection('users').doc(notes.uid);
      const current = (await tx.get(userRef)).data()?.passUntil?.toMillis() ?? 0;
      const until = new Date(Math.max(current, Date.now()));
      until.setMonth(until.getMonth() + Number(notes.months));
      tx.set(userRef, { passUntil: Timestamp.fromDate(until) }, { merge: true });
    }
    if (notes.kind === 'order') {
      tx.update(db.collection('orders').doc(notes.orderId), { status: 'paid', paymentId });
    }
    tx.set(paymentRef, { amount, notes, bookedAt: FieldValue.serverTimestamp() });
  });
}

const razorpayWebhook = onRequest({ secrets: [WEBHOOK_SECRET] }, async (req, res) => {
  const signature = req.get('x-razorpay-signature') ?? '';
  const genuine = Razorpay.validateWebhookSignature(
    req.rawBody.toString('utf8'),
    signature,
    WEBHOOK_SECRET.value(),
  );
  if (!genuine) {
    res.status(400).json({ error: 'Bad signature' });
    return;
  }

  if (req.body.event !== 'order.paid') {
    res.json({ ok: true, ignored: true });
    return;
  }

  const { payment, order } = req.body.payload;
  await bookPayment(payment.entity.id, payment.entity.amount, order.entity.notes);
  res.json({ ok: true });
});

module.exports = { RAZORPAY_SECRETS, till, startPayment, renewPass, tipCourier, razorpayWebhook };
