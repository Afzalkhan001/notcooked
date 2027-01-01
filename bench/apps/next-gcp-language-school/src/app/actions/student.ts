'use server';

import { redirect } from 'next/navigation';
import { withinLimit } from '@/lib/rate-limit';
import { endSession, requireUser } from '@/lib/session';
import { bookLesson, cancelBooking } from '@/services/bookings';
import { requestCertificate } from '@/services/certificates';
import { redeemGift, startPurchase } from '@/services/credits';

function field(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

export async function bookLessonAction(form: FormData) {
  const user = await requireUser();
  const lessonId = field(form, 'lessonId');
  const outcome = await bookLesson(user.id, lessonId);
  redirect(outcome === 'lesson-missing' ? '/' : `/lessons/${encodeURIComponent(lessonId)}?message=${outcome}`);
}

export async function cancelBookingAction(form: FormData) {
  const user = await requireUser();
  const cancelled = await cancelBooking(user.id, field(form, 'bookingId'));
  redirect(`/account?message=${cancelled ? 'cancelled' : 'too-late'}`);
}

export async function buyCreditsAction(form: FormData) {
  const user = await requireUser();
  const paymentPage = await startPurchase(user.id, field(form, 'packId'));
  redirect(paymentPage ?? '/account');
}

export async function redeemGiftAction(form: FormData) {
  const user = await requireUser();
  if (!(await withinLimit(`gift:${user.id}`, 10, 3600))) redirect('/account?message=slow-down');
  const added = await redeemGift(user.id, field(form, 'code'));
  redirect(`/account?message=${added === null ? 'gift-invalid' : 'gift-added'}`);
}

export async function requestCertificateAction(form: FormData) {
  const user = await requireUser();
  const outcome = await requestCertificate(user, field(form, 'language'), field(form, 'level'));
  redirect(`/account?message=${outcome}`);
}

export async function signOutAction() {
  await endSession();
  redirect('/');
}
