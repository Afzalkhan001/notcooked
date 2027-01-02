import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { stripe } from '@/lib/billing';
import { siteLink } from '@/lib/links';
import { serviceClient } from '@/lib/supabase';

const seatQuery = z.object({ workspace: z.uuid(), count: z.coerce.number().int().min(1).max(50) });

async function finishSeats(query: URLSearchParams, userId: string) {
  const { workspace, count } = seatQuery.parse(Object.fromEntries(query));
  const admin = serviceClient();
  const { data } = await admin.from('workspaces').select('id').eq('id', workspace).eq('owner_id', userId).maybeSingle();
  if (!data) return siteLink('/billing', { problem: 'workspace' });
  await admin.rpc('add_seats', { p_workspace: workspace, p_count: count });
  return siteLink('/team', { seats: 'added' });
}

async function finishRush(query: URLSearchParams, userId: string) {
  const session = await stripe.checkout.sessions.retrieve(z.string().startsWith('cs_').parse(query.get('session_id')));
  const { kind, user_id: buyer, brief_id: briefId } = session.metadata ?? {};
  if (session.payment_status !== 'paid' || kind !== 'rush' || buyer !== userId || !briefId) {
    return siteLink('/billing', { problem: 'payment' });
  }
  await serviceClient().from('briefs').update({ rush: true }).eq('id', briefId).eq('owner_id', userId);
  return siteLink(`/briefs/${briefId}`);
}

const steps = new Map([
  ['seats', finishSeats],
  ['rush', finishRush],
]);

export async function GET(request: Request, { params }: { params: Promise<{ item: string }> }) {
  const user = await requireUser();
  const finish = steps.get((await params).item);
  if (!finish) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.redirect(await finish(new URL(request.url).searchParams, user.id));
}
