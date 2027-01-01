import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { verifyPassword } from '@/lib/passwords';
import { clientIp, withinLimit } from '@/lib/rate-limit';
import { startSession } from '@/lib/session';
import { signInInput } from '@/lib/validation';

export async function POST(request: Request) {
  const input = signInInput.safeParse(await request.json().catch(() => null));
  if (!input.success) {
    return NextResponse.json({ error: 'Please fill in your email and password.' }, { status: 400 });
  }

  const { email, password } = input.data;
  const allowed =
    (await withinLimit(`signin:ip:${clientIp(request)}`, 30, 900)) &&
    (await withinLimit(`signin:email:${email}`, 8, 900));
  if (!allowed) {
    return NextResponse.json({ error: 'Too many tries. Please wait 15 minutes.' }, { status: 429 });
  }

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user?.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
    return NextResponse.json({ error: 'This email and password do not match.' }, { status: 401 });
  }

  await startSession(user);
  return NextResponse.json({ role: user.role });
}
