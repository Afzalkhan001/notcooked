const app = require('express')();
const stripe = require('stripe')(process.env.STRIPE_KEY);

app.post('/transfers', async (req, res) => {
  const payment = await stripe.paymentIntents.create({ amount: req.body.amount, currency: 'eur' });
  res.json({ id: payment.id });
});
