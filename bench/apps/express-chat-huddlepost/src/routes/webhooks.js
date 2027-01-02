import { createHmac } from 'node:crypto';
import express, { Router } from 'express';
import { sameText } from '../auth.js';
import { config } from '../config.js';
import { inTransaction, query } from '../db.js';

export const webhookRoutes = Router();

async function paymentCaptured(payment) {
  const { rows } = await query('select id, team_id, kind, quantity from orders where id = $1', [payment.order_id]);
  const order = rows[0];
  if (!order) return;
  if (order.kind === 'pro') {
    await query("update teams set plan = 'pro' where id = $1", [order.team_id]);
  } else {
    await query('update teams set storage_gb = storage_gb + $1 where id = $2', [order.quantity, order.team_id]);
  }
  await query("update orders set status = 'paid' where id = $1", [order.id]);
}

const refundProcessed = (refund, payment) =>
  inTransaction(async (client) => {
    const { rows } = await client.query('select id, team_id, kind, quantity from orders where id = $1', [payment.order_id]);
    const order = rows[0];
    if (!order || order.kind !== 'storage') return;
    const saved = await client.query('insert into refunds (id, order_id) values ($1, $2) on conflict (id) do nothing', [
      refund.id,
      order.id,
    ]);
    if (saved.rowCount === 0) return;
    await client.query('update teams set storage_gb = storage_gb - $1 where id = $2', [order.quantity, order.team_id]);
  });

webhookRoutes.post('/razorpay', express.raw({ type: 'application/json', limit: '200kb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body)) return res.sendStatus(400);
  const expected = createHmac('sha256', config.razorpay.webhookSecret).update(req.body).digest('hex');
  if (!sameText(req.get('x-razorpay-signature') ?? '', expected)) return res.sendStatus(400);

  const { event, payload } = JSON.parse(req.body.toString('utf8'));
  if (event === 'payment.captured') await paymentCaptured(payload.payment.entity);
  if (event === 'refund.processed') await refundProcessed(payload.refund.entity, payload.payment.entity);
  res.json({ ok: true });
});
