import type { NextApiRequest, NextApiResponse } from 'next';
import { payments } from '../../lib/payments';
import { requireUser } from '../../lib/server';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const user = await requireUser(req, res);
  if (!user) return;

  const { people, total } = req.body;
  if (!Number.isInteger(people) || people < 1 || people > 6 || !Number.isInteger(total) || total < 50) {
    return res.status(400).json({ error: 'Choose between 1 and 6 people' });
  }

  const label = people === 1 ? 'Day pass' : `Day pass for ${people} people`;
  const url = await payments.openCheckout({ userId: user.id, kind: 'day_pass', label, cents: total });
  return res.status(200).json({ url });
}
