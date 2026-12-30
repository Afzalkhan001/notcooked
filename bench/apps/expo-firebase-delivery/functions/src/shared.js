const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { HttpsError } = require('firebase-functions/v2/https');

initializeApp();
const db = getFirestore();

const HELPER_QUESTIONS_PER_DAY = 20;

function requireUser(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Please sign in first.');
  return request.auth.uid;
}

/** Reads a document id from the request, so that it can not point somewhere else. */
function readId(value) {
  if (typeof value !== 'string' || !/^[\w-]{1,64}$/.test(value)) {
    throw new HttpsError('invalid-argument', 'That id does not look right.');
  }
  return value;
}

/** Loads an order and checks that it belongs to this customer. */
async function ownOrder(uid, orderId) {
  const ref = db.collection('orders').doc(readId(orderId));
  const snap = await ref.get();
  if (!snap.exists || snap.data().customerId !== uid) {
    throw new HttpsError('permission-denied', 'We could not find that order.');
  }
  return { ref, order: snap.data() };
}

/** Takes one question from the daily allowance of a customer. */
async function takeQuestion(uid) {
  const today = new Date().toISOString().slice(0, 10);
  const ref = db.collection('helperUsage').doc(`${uid}_${today}`);
  await db.runTransaction(async (tx) => {
    const used = (await tx.get(ref)).data()?.used ?? 0;
    if (used >= HELPER_QUESTIONS_PER_DAY) {
      throw new HttpsError('resource-exhausted', 'That was the last question for today.');
    }
    tx.set(ref, { used: used + 1 });
  });
}

module.exports = { db, requireUser, readId, ownOrder, takeQuestion };
