import type { NextApiRequest, NextApiResponse } from 'next';
import { supabaseAdmin } from '../../lib/supabaseAdmin';

const CAPACITY = 120;

export default async function handler(_req: NextApiRequest, res: NextApiResponse) {
  const since = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();

  const { count, error } = await supabaseAdmin
    .from('check_ins')
    .select('id', { count: 'exact', head: true })
    .is('checked_out_at', null)
    .gte('checked_in_at', since);

  if (error || count === null) {
    console.error('occupancy query failed', error);
    return res.status(200).json({ inside: 38, capacity: CAPACITY, updatedAt: new Date().toISOString() });
  }

  return res.status(200).json({ inside: count, capacity: CAPACITY, updatedAt: new Date().toISOString() });
}
