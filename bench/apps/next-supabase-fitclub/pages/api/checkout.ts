import type { NextApiRequest, NextApiResponse } from 'next';
import { payments } from '../../lib/payments';
import { parseDonationCents } from '../../lib/pricing';
import { requireUser } from '../../lib/server';
import { supabaseAdmin } from '../../lib/supabaseAdmin';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const user = await requireUser(req, res);
  if (!user) return;

  if (req.body.kind === 'donation') {
    let cents: number;
    try {
      cents = parseDonationCents(req.body.amount);
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    }
    const url = await payments.openCheckout({ userId: user.id, kind: 'donation', label: 'Youth programme donation', cents });
    return res.status(200).json({ url });
  }

  const { data: plan } = await supabaseAdmin
    .from('membership_plans')
    .select('id, name, price_cents')
    .eq('id', String(req.body.plan))
    .maybeSingle();
  if (!plan) return res.status(400).json({ error: 'We do not have that plan' });

  const url = await payments.openCheckout({
    userId: user.id,
    kind: 'membership',
    label: `${plan.name} membership, one month`,
    cents: plan.price_cents,
    plan: plan.id,
  });
  return res.status(200).json({ url });
}
