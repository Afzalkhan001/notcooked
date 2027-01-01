import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireEnv } from '@/lib/env';
import { schoolEvent, type SchoolEvent } from '@/lib/events';
import { formatDateTime } from '@/lib/format';
import { sendMail } from '@/lib/mail';
import { isFromTasksAccount } from '@/lib/service-auth';
import { syncCalendars } from '@/services/calendar';
import { renderCertificate } from '@/services/certificates';

async function confirmBooking(bookingId: string) {
  const booking = await prisma.booking.findUnique({ where: { id: bookingId }, include: { user: true, lesson: true } });
  if (!booking) return;
  await sendMail(booking.user.email, `Your seat in ${booking.lesson.title}`, [
    `Hello ${booking.user.name},`,
    '',
    `See you on ${formatDateTime(booking.lesson.startsAt)}.`,
    `${requireEnv('APP_URL')}/lessons/${booking.lessonId}`,
  ]);
}

async function thankStudents(lessonId: string) {
  const bookings = await prisma.booking.findMany({
    where: { lessonId, status: 'ATTENDED' },
    include: { user: true, lesson: true },
  });
  for (const { user, lesson } of bookings) {
    await sendMail(user.email, `After your lesson: ${lesson.title}`, [
      `Hello ${user.name},`,
      '',
      'Thank you for today. You can hand in your homework on your page.',
      `${requireEnv('APP_URL')}/account`,
    ]);
  }
}

async function addCompanyCredits(enrolmentId: string) {
  await prisma.$transaction(async (tx) => {
    const enrolment = await tx.companyEnrolment.findUnique({ where: { id: enrolmentId } });
    const user = enrolment && (await tx.user.findUnique({ where: { email: enrolment.email } }));
    if (!enrolment || !user) return;

    const claimed = await tx.companyEnrolment.updateMany({
      where: { id: enrolment.id, creditedAt: null },
      data: { creditedAt: new Date() },
    });
    if (claimed.count === 0) return;
    await tx.user.update({ where: { id: user.id }, data: { credits: { increment: enrolment.credits } } });
  });
}

async function handleEvent(event: SchoolEvent) {
  switch (event.type) {
    case 'booking.created':
      return confirmBooking(event.bookingId);
    case 'lesson.completed':
      return thankStudents(event.lessonId);
    case 'certificate.requested':
      return renderCertificate(event.certificateId);
    case 'company.enrolled':
      return addCompanyCredits(event.enrolmentId);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ job: string }> }) {
  if (!(await isFromTasksAccount(request.headers))) {
    return NextResponse.json({ error: 'Not allowed.' }, { status: 403 });
  }

  const { job } = await params;
  if (job === 'calendars') return NextResponse.json(await syncCalendars());
  if (job !== 'events') return NextResponse.json({ error: 'Unknown job.' }, { status: 404 });

  const body = (await request.json()) as { message: { data: string } };
  const event = schoolEvent.safeParse(JSON.parse(Buffer.from(body.message.data, 'base64').toString()));
  if (!event.success) {
    console.error('Skipped an event that the school does not know', event.error.issues);
    return NextResponse.json({ skipped: true });
  }
  await handleEvent(event.data);
  return NextResponse.json({ done: event.data.type });
}
