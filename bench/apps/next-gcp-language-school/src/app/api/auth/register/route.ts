import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { hashPassword } from '@/lib/passwords';
import { clientIp, withinLimit } from '@/lib/rate-limit';
import { startSession } from '@/lib/session';
import { registerInput } from '@/lib/validation';

export async function POST(request: Request) {
  if (!(await withinLimit(`register:${clientIp(request)}`, 10, 3600))) {
    return NextResponse.json({ error: 'Too many new accounts. Please try again in an hour.' }, { status: 429 });
  }

  const input = registerInput.safeParse(await request.json().catch(() => null));
  if (!input.success) {
    return NextResponse.json(
      { error: 'Please fill in your name, your email and a password of at least 10 characters.' },
      { status: 400 },
    );
  }

  const { name, email, password } = input.data;
  try {
    const user = await prisma.user.create({ data: { name, email, passwordHash: await hashPassword(password) } });
    await startSession(user);
    return NextResponse.json({ role: user.role }, { status: 201 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json({ error: 'There is already an account with this email.' }, { status: 409 });
    }
    throw error;
  }
}
