'use server';

import { redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import { requireRole } from '@/lib/session';
import { filledFields, teacherProfileInput } from '@/lib/validation';

export async function saveProfileAction(form: FormData) {
  const user = await requireRole('TEACHER');
  const input = teacherProfileInput.safeParse(filledFields(form));
  if (!input.success) redirect('/teach?message=invalid');

  await prisma.teacher.update({
    where: { userId: user.id },
    data: { bio: input.data.bio, calendarUrl: input.data.calendarUrl ?? null },
  });
  redirect('/teach?message=saved');
}
