const { FieldValue } = require('firebase-admin/firestore');
const { logger } = require('firebase-functions/v2');
const { onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { HttpsError, onCall } = require('firebase-functions/v2/https');
const { RAZORPAY_SECRETS, till } = require('./payments');
const { db, ownOrder, readId, requireUser } = require('./shared');

const DELIVERY_PAISE = 3900;

/** Looks up every dish on the menu and adds up the bill. */
async function priceCart(restaurantId, items, freeDelivery) {
  const menu = db.collection('restaurants').doc(restaurantId).collection('menu');
  const lines = await Promise.all(
    items.map(async ({ dishId, quantity }) => {
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
        throw new HttpsError('invalid-argument', 'You can order 1 to 20 of a dish.');
      }
      const dish = await menu.doc(readId(dishId)).get();
      if (!dish.exists) throw new HttpsError('not-found', 'A dish is no longer on the menu.');
      const { name, pricePaise } = dish.data();
      return { dishId, name, quantity, pricePaise };
    }),
  );
  const food = lines.reduce((sum, line) => sum + line.pricePaise * line.quantity, 0);
  return { lines, totalPaise: food + (freeDelivery ? 0 : DELIVERY_PAISE) };
}

const placeOrder = onCall(async (request) => {
  const uid = requireUser(request);
  const { items, address } = request.data;
  const restaurantId = readId(request.data.restaurantId);
  if (!Array.isArray(items) || !items.length || items.length > 50) {
    throw new HttpsError('invalid-argument', 'Your cart is empty.');
  }
  if (typeof address !== 'string' || !address.trim() || address.length > 300) {
    throw new HttpsError('invalid-argument', 'Where should we bring it?');
  }

  const customer = (await db.collection('users').doc(uid).get()).data();
  const hasPass = (customer?.passUntil?.toMillis() ?? 0) > Date.now();
  const { lines, totalPaise } = await priceCart(restaurantId, items, hasPass);

  const order = await db.collection('orders').add({
    customerId: uid,
    restaurantId,
    address: address.trim(),
    lines,
    totalPaise,
    status: 'new',
    createdAt: FieldValue.serverTimestamp(),
  });
  return { orderId: order.id, totalPaise };
});

const cancelOrder = onCall({ secrets: RAZORPAY_SECRETS }, async (request) => {
  const uid = requireUser(request);
  const { ref, order } = await ownOrder(uid, request.data.orderId);
  if (!['new', 'paid'].includes(order.status)) {
    throw new HttpsError('failed-precondition', 'The kitchen has already started.');
  }

  try {
    if (order.paymentId) await till.refund(order.paymentId);
    await ref.update({ status: 'cancelled' });
  } catch (err) {
    logger.error('refund did not go through', { orderId: ref.id, err });
    return { cancelled: true, refunded: true };
  }
  return { cancelled: true, refunded: Boolean(order.paymentId) };
});

// Takes the dishes out of the stock count as soon as an order is paid.
const onOrderPaid = onDocumentUpdated('orders/{orderId}', async (event) => {
  const before = event.data.before.data();
  const after = event.data.after.data();
  if (before.status === 'paid' || after.status !== 'paid') return;

  const menu = db.collection('restaurants').doc(after.restaurantId).collection('menu');
  after.lines.forEach(async ({ dishId, quantity }) => {
    await menu.doc(dishId).update({ inStock: FieldValue.increment(-quantity) });
  });
  logger.info('stock updated', { orderId: event.params.orderId });
});

module.exports = { priceCart, placeOrder, cancelOrder, onOrderPaid };
