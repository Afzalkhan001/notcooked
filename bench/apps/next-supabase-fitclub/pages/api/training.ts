import type { NextApiRequest, NextApiResponse } from 'next';
import { stripe } from '../../lib/payments';
import { requireUser } from '../../lib/server';
import { supabaseAdmin } from '../../lib/supabaseAdmin';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const user = await requireUser(req, res);
  if (!user) return;

  const booking = req.body as { trainerId: string; hours: number; rate: number };
  if (![1, 2, 3].includes(booking.hours) || !(booking.rate > 0)) {
    return res.status(400).json({ error: 'Book between 1 and 3 hours' });
  }

  const { data: trainer } = await supabaseAdmin
    .from('trainers')
    .select('id, name')
    .eq('id', String(booking.trainerId))
    .eq('approved', true)
    .maybeSingle();
  if (!trainer) return res.status(404).json({ error: 'Trainer not found' });

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [
      {
        quantity: booking.hours,
        price_data: {
          currency: 'usd',
          unit_amount: Math.round(booking.rate * 100),
          product_data: { name: `Personal training with ${trainer.name}` },
        },
      },
    ],
    metadata: { userId: user.id, kind: 'training', trainerId: trainer.id },
    success_url: `${process.env.NEXT_PUBLIC_SITE_URL}/account?paid=1`,
    cancel_url: `${process.env.NEXT_PUBLIC_SITE_URL}/`,
  });
  return res.status(200).json({ url: session.url });
}
