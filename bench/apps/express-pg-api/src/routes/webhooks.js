const crypto = require('crypto');
const { Router } = require('express');
const Stripe = require('stripe');
const config = require('../config');
const db = require('../db');

const router = Router();
const stripe = new Stripe(config.stripeSecretKey);

function isFromAts(req) {
  const expected = crypto.createHmac('sha256', config.atsWebhookSecret).update(req.body).digest();
  const received = Buffer.from(req.get('x-ats-signature') || '', 'hex');
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

router.post('/stripe', async (req, res) => {
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.get('stripe-signature'), config.stripeWebhookSecret);
  } catch {
    return res.status(400).send('Bad signature');
  }

  if (event.type === 'checkout.session.completed') {
    await db.query(`update jobs set featured_until = now() + interval '30 days' where id = $1`, [
      event.data.object.metadata.job_id,
    ]);
  }
  res.json({ received: true });
});

router.post('/ats', async (req, res) => {
  if (!isFromAts(req)) return res.status(401).json({ error: 'Bad signature' });

  const { jobs = [] } = JSON.parse(req.body.toString('utf8'));
  for (const job of jobs) {
    await db.query(
      `insert into jobs (external_id, title, description, location, apply_url)
       values ($1, $2, $3, $4, $5)
       on conflict (external_id) do update
       set title = excluded.title, description = excluded.description, apply_url = excluded.apply_url`,
      [job.id, job.title, job.description, job.location, job.url],
    );
  }
  res.json({ imported: jobs.length });
});

module.exports = router;
