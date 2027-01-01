import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { publishEvent } from '@/lib/events';
import { attendanceInput } from '@/lib/validation';

/** The classroom tablets send the list of students who were in the lesson. */
export async function PATCH(request: Request) {
  const teacherId = request.headers.get('x-teacher-id');
  if (!teacherId) return NextResponse.json({ error: 'Please choose a teacher on the tablet.' }, { status: 401 });

  const input = attendanceInput.safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: 'The list is not complete.' }, { status: 400 });

  const { lessonId, bookingIds } = input.data;
  const lesson = await prisma.lesson.findFirst({ where: { id: lessonId, teacherId }, select: { id: true } });
  if (!lesson) return NextResponse.json({ error: 'This is not your lesson.' }, { status: 403 });

  const { count } = await prisma.booking.updateMany({
    where: { id: { in: bookingIds }, lessonId: lesson.id, status: 'BOOKED' },
    data: { status: 'ATTENDED' },
  });
  if (count > 0) await publishEvent({ type: 'lesson.completed', lessonId: lesson.id });
  return NextResponse.json({ marked: count });
}
