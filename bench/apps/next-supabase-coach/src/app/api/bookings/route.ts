import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withMember } from '../../../lib/guard';
import { openCheckout } from '../../../lib/payments';
import { supabaseAdmin } from '../../../lib/supabase';

const Booking = z.object({
  coachId: z.uuid(),
  startsAt: z.iso.datetime(),
  minutes: z.union([z.literal(30), z.literal(60)]),
  total: z.number().positive(),
});

export const POST = withMember(async (req, member) => {
  const parsed = Booking.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Pick a coach and a time.' }, { status: 400 });
  }
  const { coachId, startsAt, minutes, total } = parsed.data;

  const db = supabaseAdmin();
  const { data: coach } = await db
    .from('coaches')
    .select('id, display_name')
    .eq('id', coachId)
    .eq('is_verified', true)
    .maybeSingle();
  if (!coach) {
    return NextResponse.json({ error: 'That coach is not available.' }, { status: 404 });
  }

  const { data: booking, error } = await db
    .from('bookings')
    .insert({ member_id: member.id, coach_id: coach.id, starts_at: startsAt, minutes })
    .select('id')
    .single();
  if (error) {
    console.error('could not save the booking', error);
    return NextResponse.json({ error: 'We could not save your booking.' }, { status: 500 });
  }

  const label = `${minutes} minutes with ${coach.display_name}`;
  const url = await openCheckout(label, Math.round(total * 100), { kind: 'booking', memberId: member.id, refId: booking.id });
  return NextResponse.json({ url });
});
