import { createHmac } from 'node:crypto';
import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import Razorpay from 'razorpay';
import { z } from 'zod';
import { requireUser, sameText } from '../auth.js';
import { config } from '../config.js';
import { inTransaction, query } from '../db.js';

export const billingRoutes = Router();

const razorpay = new Razorpay({ key_id: config.razorpay.keyId, key_secret: config.razorpay.keySecret });

const PRO_PAISE = 149_900;
const STORAGE_PAISE_PER_GB = 2_900;

const upgrade = (order) =>
  inTransaction(async (client) => {
    await client.query("update orders set status = 'paid' where id = $1", [order.id]);
    await client.query("update teams set plan = 'pro' where id = $1", [order.team_id]);
  });

const newOrder = z.object({
  teamId: z.uuid(),
  kind: z.enum(['pro', 'storage']),
  quantity: z.number().int().min(1).max(500).default(1),
});

billingRoutes.post('/orders', requireUser, rateLimit({ windowMs: 600_000, limit: 20 }), async (req, res) => {
  const input = newOrder.parse(req.body);
  const team = await query('select id from teams where id = $1 and owner_id = $2', [input.teamId, req.user.id]);
  if (!team.rows[0]) return res.status(404).json({ error: 'Team not found.' });

  const quantity = input.kind === 'pro' ? 1 : input.quantity;
  const amount = input.kind === 'pro' ? PRO_PAISE : STORAGE_PAISE_PER_GB * quantity;
  const order = await razorpay.orders.create({ amount, currency: 'INR' });
  await query('insert into orders (id, team_id, kind, quantity) values ($1, $2, $3, $4)', [
    order.id,
    input.teamId,
    input.kind,
    quantity,
  ]);
  res.status(201).json({ orderId: order.id, amount, keyId: config.razorpay.keyId });
});

const paymentProof = z.object({
  razorpay_order_id: z.string().max(60),
  razorpay_payment_id: z.string().max(60),
  razorpay_signature: z.string().max(200),
});

billingRoutes.post('/verify', requireUser, async (req, res) => {
  const proof = paymentProof.parse(req.body);
  const expected = createHmac('sha256', config.razorpay.keySecret)
    .update(`${proof.razorpay_order_id}|${proof.razorpay_payment_id}`)
    .digest('hex');
  if (!sameText(proof.razorpay_signature, expected)) return res.status(400).json({ error: 'Payment not confirmed.' });

  const { rows } = await query("select id, team_id from orders where id = $1 and kind = 'pro'", [proof.razorpay_order_id]);
  if (!rows[0]) return res.status(404).json({ error: 'Order not found.' });
  await upgrade(rows[0]);
  res.json({ plan: 'pro' });
});

billingRoutes.post('/callback', express.urlencoded({ extended: false, limit: '10kb' }), async (req, res) => {
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId } = req.body ?? {};
  if (!paymentId) return res.redirect(303, '/billing?status=failed');

  const { rows } = await query("select id, team_id from orders where id = $1 and kind = 'pro'", [orderId]);
  if (!rows[0]) return res.redirect(303, '/billing?status=unknown');
  await upgrade(rows[0]);
  res.redirect(303, '/billing?status=done');
});
