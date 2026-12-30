import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withMember } from '../../../lib/guard';
import { openCatalogueCheckout, openCheckout } from '../../../lib/payments';
import { supabaseForUser } from '../../../lib/supabase';

const Order = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('program'), programId: z.uuid() }),
  z.object({ kind: z.literal('tip'), amountCents: z.number().int().min(100).max(20000) }),
]);

export const POST = withMember(async (req, member) => {
  const parsed = Order.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'We could not read that order.' }, { status: 400 });
  }
  const order = parsed.data;

  // People choose how much they want to tip.
  if (order.kind === 'tip') {
    const url = await openCheckout('Tip for the coaches', order.amountCents, { kind: 'tip', memberId: member.id, refId: '' });
    return NextResponse.json({ url });
  }

  const db = await supabaseForUser();
  const { data: program } = await db
    .from('programs')
    .select('id, stripe_price_id')
    .eq('id', order.programId)
    .maybeSingle();
  if (!program) {
    return NextResponse.json({ error: 'That program is gone.' }, { status: 404 });
  }

  const url = await openCatalogueCheckout(program.stripe_price_id, { kind: 'program', memberId: member.id, refId: program.id });
  return NextResponse.json({ url });
});
