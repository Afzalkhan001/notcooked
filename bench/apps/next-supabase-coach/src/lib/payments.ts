import Stripe from 'stripe';

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? 'missing');

type CheckoutNotes = {
  kind: 'booking' | 'program' | 'tip';
  memberId: string;
  refId: string;
};

const backTo = () => ({
  success_url: `${process.env.NEXT_PUBLIC_SITE_URL}/dashboard?paid=1`,
  cancel_url: `${process.env.NEXT_PUBLIC_SITE_URL}/dashboard`,
});

/** Opens a Stripe page for a one-off amount and returns its address. */
export async function openCheckout(label: string, amountCents: number, notes: CheckoutNotes) {
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'eur',
          unit_amount: amountCents,
          product_data: { name: label },
        },
      },
    ],
    metadata: notes,
    ...backTo(),
  });
  return session.url;
}

/** Opens a Stripe page for something that already has a price in our Stripe catalogue. */
export async function openCatalogueCheckout(priceId: string, notes: CheckoutNotes) {
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [{ quantity: 1, price: priceId }],
    metadata: notes,
    ...backTo(),
  });
  return session.url;
}
