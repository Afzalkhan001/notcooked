import { normalizePhone } from '@/lib/sms';
import { createAdminClient } from '@/lib/supabase/admin';

function reply(message: string) {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response><Message>${message}</Message></Response>`, {
    headers: { 'Content-Type': 'text/xml' },
  });
}

export async function POST(request: Request) {
  const form = await request.formData();
  const phone = normalizePhone(String(form.get('From') ?? ''));
  const text = String(form.get('Body') ?? '').trim().toUpperCase();

  if (text !== 'CANCEL') {
    return reply('Reply CANCEL to cancel your next appointment.');
  }

  const admin = createAdminClient();
  const { data: booking } = await admin
    .from('bookings')
    .select('id')
    .eq('guest_phone', phone)
    .in('status', ['pending', 'confirmed'])
    .gt('starts_at', new Date().toISOString())
    .order('starts_at')
    .limit(1)
    .maybeSingle();

  if (!booking) return reply('We could not find an upcoming appointment.');

  await admin.from('bookings').update({ status: 'cancelled' }).eq('id', booking.id);
  return reply('Your appointment has been cancelled.');
}
