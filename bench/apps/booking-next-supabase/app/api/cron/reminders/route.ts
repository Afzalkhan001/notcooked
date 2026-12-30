import { addHours } from 'date-fns';
import { NextResponse } from 'next/server';
import { formatDateTime } from '@/lib/format';
import { sendSms } from '@/lib/sms';
import { createAdminClient } from '@/lib/supabase/admin';

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const now = new Date();
  const { data: bookings } = await createAdminClient()
    .from('bookings')
    .select('guest_phone, starts_at')
    .eq('status', 'confirmed')
    .not('guest_phone', 'is', null)
    .gte('starts_at', addHours(now, 23).toISOString())
    .lt('starts_at', addHours(now, 24).toISOString());

  for (const booking of bookings ?? []) {
    await sendSms(booking.guest_phone, `Reminder: your appointment is ${formatDateTime(booking.starts_at)}`);
  }

  return NextResponse.json({ sent: bookings?.length ?? 0 });
}
