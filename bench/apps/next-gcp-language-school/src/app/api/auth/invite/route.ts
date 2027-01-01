import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireEnv } from '@/lib/env';
import { readInviteToken } from '@/lib/invite-token';
import { clientIp, withinLimit } from '@/lib/rate-limit';
import { startSession } from '@/lib/session';

export async function GET(request: NextRequest) {
  const appUrl = requireEnv('APP_URL');
  if (!(await withinLimit(`invite:${clientIp(request)}`, 20, 900))) {
    return NextResponse.json({ error: 'Too many tries. Please wait 15 minutes.' }, { status: 429 });
  }

  const userId = readInviteToken(request.nextUrl.searchParams.get('token') ?? '');
  const user = userId ? await prisma.user.findUnique({ where: { id: userId } }) : null;
  if (!user) return NextResponse.redirect(`${appUrl}/login`);

  await startSession(user);
  return NextResponse.redirect(`${appUrl}/teach`);
}
