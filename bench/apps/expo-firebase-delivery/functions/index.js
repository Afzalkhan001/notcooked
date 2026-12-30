const { setGlobalOptions } = require('firebase-functions/v2');

setGlobalOptions({ region: 'asia-south1' });

const { placeOrder, cancelOrder, onOrderPaid } = require('./src/orders');
const { startPayment, renewPass, tipCourier, razorpayWebhook } = require('./src/payments');
const { trackOrder, kitchenWait, applyAsCourier } = require('./src/couriers');
const { askHelper, suggestMeals, nameDish } = require('./src/assistant');
const { mealReminders, expireCarts, weeklyPicks } = require('./src/notify');

module.exports = {
  placeOrder,
  cancelOrder,
  onOrderPaid,
  startPayment,
  renewPass,
  tipCourier,
  razorpayWebhook,
  trackOrder,
  kitchenWait,
  applyAsCourier,
  askHelper,
  suggestMeals,
  nameDish,
  mealReminders,
  expireCarts,
  weeklyPicks,
};
