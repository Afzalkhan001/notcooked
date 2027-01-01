import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireEnv } from '@/lib/env';
import { currentUser } from '@/lib/session';
import { homeworkLink, isHomeworkType, saveHomework } from '@/lib/storage';

const MAX_BYTES = 10 * 1024 * 1024;

function backToAccount(message: string) {
  return NextResponse.redirect(`${requireEnv('APP_URL')}/account?message=${message}`, 303);
}

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Please sign in first.' }, { status: 401 });

  const form = await request.formData();
  const file = form.get('file');
  const bookingId = form.get('bookingId');
  if (!(file instanceof File) || typeof bookingId !== 'string') return backToAccount('homework-invalid');
  if (file.size === 0 || file.size > MAX_BYTES || !isHomeworkType(file.type)) return backToAccount('homework-invalid');

  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, userId: user.id, status: 'ATTENDED' },
    select: { id: true },
  });
  if (!booking) return NextResponse.json({ error: 'We cannot find this lesson.' }, { status: 404 });

  const objectKey = await saveHomework(user.id, file);
  await prisma.homework.create({
    data: { bookingId: booking.id, userId: user.id, objectKey, fileName: file.name.slice(0, 120) },
  });
  return backToAccount('homework-saved');
}

export async function GET(request: NextRequest) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Please sign in first.' }, { status: 401 });

  const homework = await prisma.homework.findFirst({
    where: {
      id: request.nextUrl.searchParams.get('id') ?? '',
      OR: [{ userId: user.id }, { booking: { lesson: { teacher: { userId: user.id } } } }],
    },
    select: { objectKey: true },
  });
  if (!homework) return NextResponse.json({ error: 'We cannot find this file.' }, { status: 404 });

  return NextResponse.redirect(await homeworkLink(homework.objectKey));
}
