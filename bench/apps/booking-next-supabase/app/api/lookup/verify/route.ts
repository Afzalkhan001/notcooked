import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { normalizePhone } from '@/lib/sms';
import { createAdminClient } from '@/lib/supabase/admin';

const bodySchema = z.object({
  phone: z.string().min(7),
  code: z.string().regex(/^\d{6}$/),
});

export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: 'Enter the 6-digit code' }, { status: 400 });
  }

  const phone = normalizePhone(parsed.data.phone);
  const admin = createAdminClient();
  const { data: match } = await admin
    .from('phone_codes')
    .select('id')
    .eq('phone', phone)
    .eq('code_hash', createHash('sha256').update(parsed.data.code).digest('hex'))
    .gt('expires_at', new Date().toISOString())
    .limit(1)
    .maybeSingle();

  if (!match) {
    return NextResponse.json({ error: 'That code is not right' }, { status: 401 });
  }

  await admin.from('phone_codes').delete().eq('phone', phone);
  const { data: bookings } = await admin
    .from('bookings')
    .select('id, starts_at, status')
    .eq('guest_phone', phone)
    .order('starts_at');

  return NextResponse.json({ bookings: bookings ?? [] });
}
