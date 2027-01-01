import express, { Router } from 'express';
import { forget } from '../lib/cache';
import { route } from '../lib/errors';
import { readPaymentEvent } from '../lib/payments';
import { creditTopUp } from '../services/wallet';

export const webhookRoutes = Router();

webhookRoutes.post('/payments', express.raw({ type: 'application/json', limit: '1mb' }), route(async (req, res) => {
  const event = readPaymentEvent(req.body, req.header('stripe-signature') ?? '');

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const userId = Number(session.client_reference_id);
    if (session.payment_status === 'paid' && userId && session.amount_total) {
      await creditTopUp(session.id, userId, session.amount_total);
      await forget(`wallet:${userId}`);
    }
  }
  res.json({ received: true });
}));
