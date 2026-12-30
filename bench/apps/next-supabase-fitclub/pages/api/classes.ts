import type { NextApiRequest, NextApiResponse } from 'next';
import { requireUser } from '../../lib/server';
import { sendText } from '../../lib/sms';
import { supabaseAdmin } from '../../lib/supabaseAdmin';

interface ClassRow {
  id: string;
  title: string;
  coach_name: string;
  starts_at: string;
  places_left: number;
}

let lastSchedule: { classes: ClassRow[]; loadedAt: string } | null = null;

async function listClasses(res: NextApiResponse) {
  const { data, error } = await supabaseAdmin
    .from('class_availability')
    .select('id, title, coach_name, starts_at, places_left')
    .gte('starts_at', new Date().toISOString())
    .order('starts_at')
    .limit(30);

  if (error) {
    console.error('schedule query failed', error);
    if (!lastSchedule) return res.status(503).json({ error: 'The schedule is not available right now' });
    return res.status(200).json({ ...lastSchedule, outdated: true });
  }

  lastSchedule = { classes: data, loadedAt: new Date().toISOString() };
  return res.status(200).json({ ...lastSchedule, outdated: false });
}

async function bookClass(req: NextApiRequest, res: NextApiResponse) {
  const user = await requireUser(req, res);
  if (!user) return;

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('phone, plan_expires_at')
    .eq('id', user.id)
    .single();
  if (!profile?.plan_expires_at || new Date(profile.plan_expires_at) < new Date()) {
    return res.status(402).json({ error: 'You need an active membership to book' });
  }

  const { data: booked, error } = await supabaseAdmin.rpc('book_class', {
    p_member: user.id,
    p_class: String(req.body.classId),
  });
  if (error) {
    console.error('booking failed', error);
    return res.status(500).json({ error: 'Could not book this class' });
  }
  if (!booked) return res.status(409).json({ error: 'This class is full' });

  if (profile.phone) await sendText(profile.phone, 'Your FitClub class is booked, see you there!');
  return res.status(200).json({ booked: true });
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === 'GET') return listClasses(res);
  if (req.method === 'POST') return bookClass(req, res);
  return res.status(405).json({ error: 'Method not allowed' });
}
