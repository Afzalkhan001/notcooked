import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { z } from 'zod';
import { findUser } from '@/lib/auth';
import { packs, plans, RUSH_CENTS, SEAT_CENTS, stripe } from '@/lib/billing';
import { siteLink } from '@/lib/links';
import { allow } from '@/lib/rateLimit';
import { serviceClient } from '@/lib/supabase';

const order = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('plan'), plan: z.enum(['studio', 'agency']) }),
  z.object({ kind: z.literal('pack'), pack: z.enum(['small', 'large']) }),
  z.object({ kind: z.literal('seats'), workspaceId: z.uuid(), count: z.number().int().min(1).max(50) }),
  z.object({ kind: z.literal('rush'), briefId: z.uuid() }),
]);

const owns = async (table: 'workspaces' | 'briefs', id: string, userId: string) => {
  const { data } = await serviceClient().from(table).select('id').eq('id', id).eq('owner_id', userId).maybeSingle();
  return data !== null;
};

const line = (name: string, cents: number, quantity = 1, monthly = false) => ({
  quantity,
  price_data: {
    currency: 'usd',
    unit_amount: cents,
    product_data: { name },
    ...(monthly ? { recurring: { interval: 'month' as const } } : {}),
  },
});

export async function POST(request: Request) {
  const user = await findUser();
  if (!user) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  if (!(await allow(`checkout:${user.id}`, 15, 600))) {
    return NextResponse.json({ error: 'Too many attempts, try again later.' }, { status: 429 });
  }
  const parsed = order.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Unknown item.' }, { status: 400 });
  const item = parsed.data;

  const base = { customer_email: user.email, cancel_url: siteLink('/billing') };
  let params: Stripe.Checkout.SessionCreateParams;
  if (item.kind === 'plan') {
    const metadata = { kind: 'plan', user_id: user.id, plan: item.plan };
    params = {
      ...base,
      mode: 'subscription',
      line_items: [line(plans[item.plan].label, plans[item.plan].cents, 1, true)],
      metadata,
      subscription_data: { metadata },
      success_url: `${siteLink('/billing/success')}?session_id={CHECKOUT_SESSION_ID}`,
    };
  } else if (item.kind === 'pack') {
    params = {
      ...base,
      mode: 'payment',
      line_items: [line(packs[item.pack].label, packs[item.pack].cents)],
      metadata: { kind: 'pack', user_id: user.id, pack: item.pack },
      success_url: siteLink('/billing', { bought: item.pack }),
    };
  } else if (item.kind === 'seats') {
    if (!(await owns('workspaces', item.workspaceId, user.id))) {
      return NextResponse.json({ error: 'Workspace not found.' }, { status: 404 });
    }
    params = {
      ...base,
      mode: 'payment',
      line_items: [line('Extra seat', SEAT_CENTS, item.count)],
      metadata: { kind: 'seats', user_id: user.id },
      success_url: siteLink('/api/billing/return/seats', { workspace: item.workspaceId, count: String(item.count) }),
    };
  } else {
    if (!(await owns('briefs', item.briefId, user.id))) {
      return NextResponse.json({ error: 'Brief not found.' }, { status: 404 });
    }
    params = {
      ...base,
      mode: 'payment',
      line_items: [line('Rush review', RUSH_CENTS)],
      metadata: { kind: 'rush', user_id: user.id, brief_id: item.briefId },
      success_url: `${siteLink('/api/billing/return/rush')}?session_id={CHECKOUT_SESSION_ID}`,
    };
  }

  const session = await stripe.checkout.sessions.create(params);
  return NextResponse.json({ url: session.url });
}
