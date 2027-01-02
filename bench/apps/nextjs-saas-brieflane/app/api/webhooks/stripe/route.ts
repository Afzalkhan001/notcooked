import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { addCredits, addCreditsFor, isPack, isPlan, packs, plans, setPlan, stripe } from '@/lib/billing';
import { env } from '@/lib/env';

async function packBought(session: Stripe.Checkout.Session) {
  const { user_id: userId, pack } = session.metadata ?? {};
  if (session.payment_status !== 'paid' || !userId || !isPack(pack)) return;
  await addCredits(userId, packs[pack].credits);
}

async function monthPaid(invoice: Stripe.Invoice) {
  const { user_id: userId, plan } = invoice.parent?.subscription_details?.metadata ?? {};
  if (!invoice.id || !userId || !isPlan(plan)) return;
  await addCreditsFor(invoice.id, userId, plans[plan].monthlyCredits);
}

async function subscriptionChanged(subscription: Stripe.Subscription) {
  const { user_id: userId, plan } = subscription.metadata;
  if (!userId || !isPlan(plan)) return;
  await setPlan(userId, subscription.status === 'active' ? plan : 'free', subscription.id);
}

export async function POST(request: Request) {
  const signature = request.headers.get('stripe-signature');
  if (!signature) return NextResponse.json({ error: 'Missing signature' }, { status: 400 });

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(await request.text(), signature, env.STRIPE_WEBHOOK_SECRET);
  } catch {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
  }

  switch (event.type) {
    case 'checkout.session.completed':
      await packBought(event.data.object);
      break;
    case 'invoice.paid':
      await monthPaid(event.data.object);
      break;
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      await subscriptionChanged(event.data.object);
      break;
  }
  return NextResponse.json({ received: true });
}
