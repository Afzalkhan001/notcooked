'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import { requireEnv } from '@/lib/env';
import { createInviteToken } from '@/lib/invite-token';
import { sendMail } from '@/lib/mail';
import { requireRole } from '@/lib/session';
import { filledFields, giftInput, lessonInput, teacherInviteInput } from '@/lib/validation';

function done(message: string): never {
  revalidatePath('/admin');
  redirect(`/admin?message=${message}`);
}

export async function createLessonAction(form: FormData) {
  await requireRole('STAFF');
  const input = lessonInput.safeParse(filledFields(form));
  if (!input.success) return done('invalid');

  await prisma.lesson.create({ data: input.data });
  done('lesson-saved');
}

export async function saveRecordingAction(form: FormData) {
  await requireRole('STAFF');
  const { lessonId, recordingKey } = filledFields(form);
  if (typeof lessonId !== 'string' || typeof recordingKey !== 'string') return done('invalid');

  await prisma.lesson.updateMany({ where: { id: lessonId }, data: { recordingKey: recordingKey.trim() } });
  done('recording-saved');
}

export async function createGiftAction(form: FormData) {
  await requireRole('STAFF');
  const input = giftInput.safeParse(filledFields(form));
  if (!input.success) return done('invalid');

  const taken = await prisma.giftCode.count({ where: { code: input.data.code } });
  if (taken > 0) return done('gift-exists');

  await prisma.giftCode.create({ data: input.data });
  done('gift-saved');
}

export async function inviteTeacherAction(form: FormData) {
  await requireRole('STAFF');
  const input = teacherInviteInput.safeParse(filledFields(form));
  if (!input.success) return done('invalid');

  const { name, email } = input.data;
  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) return done('email-exists');

  const user = await prisma.user.create({
    data: { name, email, role: 'TEACHER', teacher: { create: {} } },
  });
  const link = `${requireEnv('APP_URL')}/api/auth/invite?token=${createInviteToken(user.id)}`;
  await sendMail(email, 'Your teacher account at Tidewater', [
    `Hello ${name},`,
    '',
    'Open this link to sign in for the first time. It works for a week.',
    link,
  ]);
  done('teacher-invited');
}
