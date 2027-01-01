import Stripe from 'stripe';
import { config } from '../config';
import { HttpError } from './errors';

const stripe = new Stripe(config.stripeSecretKey);

export async function createTopUpCheckout(userId: number, amountCents: number): Promise<string> {
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    client_reference_id: String(userId),
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'gbp',
          unit_amount: amountCents,
          product_data: { name: 'Parcelway credit' },
        },
      },
    ],
    success_url: `${config.publicUrl}/static/topup-done.html`,
    cancel_url: `${config.publicUrl}/static/topup-done.html?cancelled=1`,
  });
  if (!session.url) throw new HttpError(502, 'The payment page could not be opened');
  return session.url;
}

export function readPaymentEvent(body: Buffer, signature: string): Stripe.Event {
  try {
    return stripe.webhooks.constructEvent(body, signature, config.stripeWebhookSecret);
  } catch {
    throw new HttpError(400, 'Bad signature');
  }
}
