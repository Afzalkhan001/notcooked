import { NextResponse } from 'next/server';
import { clientIp, withinLimit } from '@/lib/rate-limit';
import { resetConfirmInput, resetRequestInput } from '@/lib/validation';
import { confirmReset, requestReset } from '@/services/password-reset';

const SLOW_DOWN = { error: 'Too many tries. Please wait 15 minutes.' };

export async function POST(request: Request) {
  const input = resetRequestInput.safeParse(await request.json().catch(() => null));
  if (!input.success) {
    return NextResponse.json({ error: 'Please fill in your email.' }, { status: 400 });
  }

  const { email } = input.data;
  const allowed =
    (await withinLimit(`reset:ip:${clientIp(request)}`, 20, 900)) &&
    (await withinLimit(`reset:email:${email}`, 3, 900));
  if (!allowed) return NextResponse.json(SLOW_DOWN, { status: 429 });

  const reset = await requestReset(email);
  return NextResponse.json({ ok: true, ...reset });
}

export async function PUT(request: Request) {
  const input = resetConfirmInput.safeParse(await request.json().catch(() => null));
  if (!input.success) {
    return NextResponse.json({ error: 'Please check the code and use at least 10 characters.' }, { status: 400 });
  }

  const { email, code, password } = input.data;
  const allowed =
    (await withinLimit(`confirm:ip:${clientIp(request)}`, 20, 900)) &&
    (await withinLimit(`confirm:email:${email}`, 5, 900));
  if (!allowed) return NextResponse.json(SLOW_DOWN, { status: 429 });

  if (!(await confirmReset(email, code, password))) {
    return NextResponse.json({ error: 'This code is wrong or too old.' }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
