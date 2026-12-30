const { Timestamp } = require('firebase-admin/firestore');
const { logger } = require('firebase-functions/v2');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { OPENAI_KEY, chef } = require('./assistant');
const { db } = require('./shared');

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

async function sendPush(to, title, body) {
  const res = await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ to, title, body }),
  });
  if (!res.ok) throw new Error(`push service answered ${res.status}`);
}

// People who tapped "remind me later" in the cart.
const mealReminders = onSchedule('every 10 minutes', async () => {
  const waiting = await db.collection('carts').where('remindAt', '<=', Timestamp.now()).get();

  waiting.forEach(async (cart) => {
    const customer = await db.collection('users').doc(cart.id).get();
    const token = customer.data()?.pushToken;
    if (token) await sendPush(token, 'Still hungry?', 'Your cart is waiting for you.');
    await cart.ref.update({ remindAt: null });
  });

  logger.info(`reminded ${waiting.size} people`);
});

// Prices change, so a cart of more than a week old can not be ordered any more.
const expireCarts = onSchedule('every day 04:00', async () => {
  const old = await db
    .collection('carts')
    .where('status', '==', 'open')
    .where('updatedAt', '<', Timestamp.fromMillis(Date.now() - WEEK_MS))
    .limit(500)
    .get();

  const batch = db.batch();
  old.forEach((cart) => batch.update(cart.ref, { status: 'expired' }));
  await batch.commit();
});

// One text a week, shared by everybody.
const weeklyPicks = onSchedule({ schedule: 'every friday 16:00', secrets: [OPENAI_KEY] }, async () => {
  const restaurants = await db.collection('restaurants').orderBy('name').limit(5).get();
  const names = restaurants.docs.map((r) => r.data().name).join(', ');
  const text = await chef.say('Write one cheerful line about these restaurants.', names, 80);

  const customers = await db.collection('users').where('pushToken', '>', '').get();
  const results = await Promise.allSettled(
    customers.docs.map(async (customer) => {
      await sendPush(customer.data().pushToken, 'Picks for the weekend', text);
    }),
  );
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed) logger.error(`${failed} of ${results.length} messages did not arrive`);
});

module.exports = { mealReminders, expireCarts, weeklyPicks };
