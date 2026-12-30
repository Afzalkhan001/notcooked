import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { stripe } from '../../../../lib/payments';
import { supabaseAdmin } from '../../../../lib/supabase';

async function startProgram(memberId: string, programId: string, sessionId: string) {
  const db = supabaseAdmin();
  const { data: program } = await db
    .from('programs')
    .select('bonus_credits')
    .eq('id', programId)
    .single()
    .throwOnError();

  await db
    .from('enrolments')
    .upsert({ member_id: memberId, program_id: programId }, { ignoreDuplicates: true })
    .throwOnError();

  await db
    .rpc('add_credits', {
      p_member: memberId,
      p_amount: program.bonus_credits,
      p_reference: sessionId,
    })
    .throwOnError();
}

export async function POST(req: Request) {
  const signature = req.headers.get('stripe-signature') ?? '';
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(
      await req.text(),
      signature,
      process.env.STRIPE_WEBHOOK_SECRET!,
    );
  } catch {
    return NextResponse.json({ error: 'Bad signature' }, { status: 400 });
  }

  if (event.type !== 'checkout.session.completed') {
    return NextResponse.json({ received: true });
  }

  const session = event.data.object;
  const { kind, memberId, refId } = session.metadata ?? {};
  if (session.payment_status === 'paid' && kind === 'booking') {
    await supabaseAdmin()
      .from('bookings')
      .update({ status: 'paid', paid_cents: session.amount_total })
      .eq('id', refId)
      .throwOnError();
  }
  if (session.payment_status === 'paid' && kind === 'program') {
    await startProgram(memberId, refId, session.id);
  }
  return NextResponse.json({ received: true });
}
