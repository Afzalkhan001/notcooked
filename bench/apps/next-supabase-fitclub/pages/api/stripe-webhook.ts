import type { NextApiRequest, NextApiResponse } from 'next';
import type Stripe from 'stripe';
import { stripe } from '../../lib/payments';
import { supabaseAdmin } from '../../lib/supabaseAdmin';

export const config = { api: { bodyParser: false } };

const MONTH_MS = 31 * 24 * 60 * 60 * 1000;

async function readBody(req: NextApiRequest): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function recordPayment(session: Stripe.Checkout.Session, paidAt: number): Promise<void> {
  const { userId, kind, plan } = session.metadata ?? {};

  if (kind === 'membership') {
    const { error } = await supabaseAdmin
      .from('profiles')
      .update({ plan, plan_expires_at: new Date(paidAt + MONTH_MS).toISOString() })
      .eq('id', userId);
    if (error) throw error;
  }

  const { error } = await supabaseAdmin.from('payments').upsert({
    stripe_session_id: session.id,
    member_id: userId,
    kind,
    amount_cents: session.amount_total,
  });
  if (error) throw error;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).end();

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(
      await readBody(req),
      req.headers['stripe-signature'] as string,
      process.env.STRIPE_WEBHOOK_SECRET!,
    );
  } catch {
    return res.status(400).json({ error: 'Invalid signature' });
  }

  if (event.type === 'checkout.session.completed' && event.data.object.payment_status === 'paid') {
    try {
      await recordPayment(event.data.object, event.created * 1000);
    } catch (err) {
      console.error('could not record payment', err);
      return res.status(500).json({ error: 'Could not record payment' });
    }
  }
  return res.status(200).json({ received: true });
}
