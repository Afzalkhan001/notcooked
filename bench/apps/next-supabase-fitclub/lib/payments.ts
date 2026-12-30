import Stripe from 'stripe';

interface CheckoutInput {
  userId: string;
  kind: 'membership' | 'day_pass' | 'donation';
  label: string;
  cents: number;
  plan?: string;
}

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

class PaymentService {
  constructor(private readonly client: Stripe) {}

  async openCheckout({ userId, kind, label, cents, plan }: CheckoutInput): Promise<string | null> {
    const session = await this.client.checkout.sessions.create({
      mode: 'payment',
      line_items: [
        {
          quantity: 1,
          price_data: { currency: 'usd', unit_amount: cents, product_data: { name: label } },
        },
      ],
      metadata: { userId, kind, ...(plan ? { plan } : {}) },
      success_url: `${process.env.NEXT_PUBLIC_SITE_URL}/account?paid=1`,
      cancel_url: `${process.env.NEXT_PUBLIC_SITE_URL}/`,
    });
    return session.url;
  }
}

export const payments = new PaymentService(stripe);
