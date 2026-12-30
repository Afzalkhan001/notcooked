const { Router } = require('express');
const Stripe = require('stripe');
const config = require('../config');
const db = require('../db');
const { toInvoiceSummary } = require('../lib/invoices');
const { requireAuth } = require('../middleware/auth');

const router = Router();
const stripe = new Stripe(config.stripeSecretKey);

router.use(requireAuth);

router.post('/feature-job', async (req, res) => {
  const { rows } = await db.query('select id, title from jobs where id = $1 and owner_id = $2', [
    req.body.jobId,
    req.user.id,
  ]);
  const job = rows[0];
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    client_reference_id: String(req.user.id),
    metadata: { job_id: String(job.id) },
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: 9900,
          product_data: { name: `Feature "${job.title}" for 30 days` },
        },
      },
    ],
    success_url: `${config.appUrl}/billing/thanks`,
    cancel_url: `${config.appUrl}/billing`,
  });
  res.json({ url: session.url });
});

router.get('/invoices', async (req, res) => {
  const { rows } = await db.query('select email from users where id = $1', [req.user.id]);
  const charges = await stripe.charges.search({ query: `billing_details.email:"${rows[0].email}"` });
  res.json(charges.data.map(toInvoiceSummary));
});

module.exports = router;
