import type { NextApiRequest, NextApiResponse } from 'next';
import type { User } from '@supabase/supabase-js';
import { supabaseAdmin } from './supabaseAdmin';

type MemberHandler = (req: NextApiRequest, res: NextApiResponse, user: User) => Promise<unknown>;

export async function requireUser(req: NextApiRequest, res: NextApiResponse): Promise<User | null> {
  const token = req.headers.authorization?.replace(/^Bearer /, '');
  if (token) {
    const { data } = await supabaseAdmin.auth.getUser(token);
    if (data.user) return data.user;
  }
  res.status(401).json({ error: 'Please sign in first' });
  return null;
}

export async function requireStaff(req: NextApiRequest, res: NextApiResponse): Promise<User | null> {
  const user = await requireUser(req, res);
  if (!user) return null;

  const { data } = await supabaseAdmin.from('profiles').select('role').eq('id', user.id).single();
  if (data?.role === 'staff') return user;

  res.status(403).json({ error: 'Staff only' });
  return null;
}

// Returns false when the key has used up its hits. Also false if we cannot check.
export async function underLimit(key: string, max: number, windowSeconds: number): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc('hit_rate_limit', {
    p_key: key,
    p_max: max,
    p_window_seconds: windowSeconds,
  });
  if (error) console.error('rate limit check failed', error);
  return data === true;
}

export function memberRoute(name: string, perDay: number, handler: MemberHandler) {
  return async (req: NextApiRequest, res: NextApiResponse) => {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const user = await requireUser(req, res);
    if (!user) return;

    if (!(await underLimit(`${name}:${user.id}`, perDay, 86400))) {
      return res.status(429).json({ error: 'That was the last one for today, see you tomorrow!' });
    }
    return handler(req, res, user);
  };
}
