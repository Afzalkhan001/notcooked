import { NextResponse } from 'next/server';
import { z } from 'zod';
import { addCredits } from '@/lib/billing';
import { env } from '@/lib/env';
import { allow } from '@/lib/rateLimit';
import { serviceClient, userClient } from '@/lib/supabase';

const body = z.object({ topic: z.string().trim().min(5).max(500) });

export async function POST(request: Request) {
  const supabase = await userClient();
  const { data: verified } = await supabase.auth.getUser();
  if (!verified.user) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  const userId = verified.user.id;

  if (!(await allow(`generate:${userId}`, 10, 60))) {
    return NextResponse.json({ error: 'Too many requests, try again in a minute.' }, { status: 429 });
  }
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Describe the topic.' }, { status: 400 });

  const { data: spent } = await serviceClient().rpc('spend_credit', { p_user: userId });
  if (!spent) return NextResponse.json({ error: 'You are out of credits.' }, { status: 402 });

  const { data: current } = await supabase.auth.getSession();
  const answer = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/write-brief`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${current.session?.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic: parsed.data.topic }),
    signal: AbortSignal.timeout(50_000),
  }).catch(() => null);

  if (!answer?.ok) {
    await addCredits(userId, 1);
    return NextResponse.json({ error: 'The brief could not be written.' }, { status: 502 });
  }
  return NextResponse.json(await answer.json());
}
