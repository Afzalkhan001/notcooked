import { createHash, randomInt } from 'node:crypto';
import { NextResponse } from 'next/server';
import { tooManyAttempts } from '@/lib/rate-limit';
import { maskPhone, normalizePhone, sendSms } from '@/lib/sms';
import { createAdminClient } from '@/lib/supabase/admin';

export async function POST(request: Request) {
  const body = await request.json();
  const phone = normalizePhone(String(body.phone ?? ''));

  if (await tooManyAttempts('lookup', phone)) {
    return NextResponse.json({ error: 'Too many requests, try again in a few minutes' }, { status: 429 });
  }

  const code = String(randomInt(100000, 1000000));
  await createAdminClient()
    .from('phone_codes')
    .insert({
      phone,
      code_hash: createHash('sha256').update(code).digest('hex'),
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
  await sendSms(phone, `Your Chairtime code is ${code}`);

  return NextResponse.json({ sentTo: maskPhone(phone) });
}
