import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { publishEvent } from '@/lib/events';
import { readPortalCaller } from '@/lib/service-auth';
import { enrolmentInput } from '@/lib/validation';

/** Companies enrol their people in the portal. The portal sends the list every night, so new accounts get credits too. */
export async function POST(request: Request) {
  const rawBody = await request.text();
  const caller = readPortalCaller(request.headers, rawBody);
  if (!caller) return NextResponse.json({ error: 'Not signed in to the portal.' }, { status: 401 });
  if (caller.role !== 'manager') {
    return NextResponse.json({ error: 'Only managers can enrol people.' }, { status: 403 });
  }

  const input = enrolmentInput.safeParse(JSON.parse(rawBody));
  if (!input.success) return NextResponse.json({ error: 'The list is not complete.' }, { status: 400 });

  const { companyId } = caller;
  await prisma.companyEnrolment.createMany({
    data: input.data.employees.map(({ email, credits }) => ({ companyId, email, credits })),
    skipDuplicates: true,
  });
  const waiting = await prisma.companyEnrolment.findMany({
    where: { companyId, creditedAt: null, email: { in: input.data.employees.map(({ email }) => email) } },
    select: { id: true },
  });
  for (const { id } of waiting) {
    await publishEvent({ type: 'company.enrolled', enrolmentId: id });
  }
  return NextResponse.json({ enrolled: waiting.length }, { status: 202 });
}
