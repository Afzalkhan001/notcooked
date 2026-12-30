import type { NextApiRequest, NextApiResponse } from 'next';
import { requireStaff } from '../../lib/server';
import { supabaseAdmin } from '../../lib/supabaseAdmin';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const staff = await requireStaff(req, res);
  if (!staff) return;

  if (req.method === 'GET') {
    const { data, error } = await supabaseAdmin.from('member_directory').select('*').order('full_name');
    if (error) return res.status(500).json({ error: 'Could not load members' });
    return res.status(200).json({ members: data });
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { memberIds, points } = req.body;
  if (!Array.isArray(memberIds) || memberIds.length > 50 || !Number.isInteger(points) || points < 1 || points > 500) {
    return res.status(400).json({ error: 'Choose up to 50 members and 1 to 500 points' });
  }

  const results = await Promise.all(
    memberIds.map(async (id) => {
      const { error } = await supabaseAdmin.rpc('add_loyalty_points', { p_member: String(id), p_points: points });
      if (error) console.error('points failed for', id, error);
      return { id, ok: !error };
    }),
  );
  const failed = results.filter((result) => !result.ok).map((result) => result.id);
  return res.status(failed.length ? 500 : 200).json(
    failed.length ? { error: `No points for ${failed.length} members`, failed } : { awarded: results.length },
  );
}
