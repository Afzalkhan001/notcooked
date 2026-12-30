import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import type { User } from '@supabase/supabase-js';
import { supabaseAdmin, supabaseForUser } from './supabase';

const FREE_TURNS_PER_DAY = 15;

type MemberHandler = (req: Request, member: User) => Promise<Response>;

/** Runs the handler only for somebody who is signed in. */
export function withMember(handler: MemberHandler) {
  return async (req: Request): Promise<Response> => {
    const supabase = await supabaseForUser();
    const { data } = await supabase.auth.getUser();
    if (!data.user) {
      return NextResponse.json({ error: 'Please sign in first.' }, { status: 401 });
    }
    return handler(req, data.user);
  };
}

/** Counts one coach reply for the member. False means the day is used up and there are no credits left. */
export async function takeAiTurn(memberId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin().rpc('consume_ai_turn', {
    p_member: memberId,
    p_daily_free: FREE_TURNS_PER_DAY,
  });
  if (error) throw error;
  return data === true;
}

/** True when the call comes from our own scheduler. */
export function isCronCall(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(req.headers.get('authorization') ?? '');
  const wanted = Buffer.from(`Bearer ${secret}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}
