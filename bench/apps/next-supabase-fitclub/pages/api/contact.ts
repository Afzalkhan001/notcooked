import type { NextApiRequest, NextApiResponse } from 'next';
import { underLimit } from '../../lib/server';
import { supabaseAdmin } from '../../lib/supabaseAdmin';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const name = String(req.body.name ?? '').trim().slice(0, 100);
  const email = String(req.body.email ?? '').trim().slice(0, 200);
  const message = String(req.body.message ?? '').trim().slice(0, 3000);
  if (!name || !email.includes('@') || !message) {
    return res.status(400).json({ error: 'Please fill in every field' });
  }

  const ip = req.headers['x-real-ip'] ?? req.socket.remoteAddress;
  if (!(await underLimit(`contact:${ip}`, 5, 3600))) {
    return res.status(429).json({ error: 'Too many messages, please call us instead' });
  }

  try {
    const { error } = await supabaseAdmin.from('contact_messages').insert({ name, email, message });
    if (error) throw error;
    return res.status(200).json({ sent: true });
  } catch (err) {
    console.error('contact form', err);
    return res.status(200).json({ sent: true });
  }
}
