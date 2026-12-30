'use server';

import { revalidatePath } from 'next/cache';
import { requireUser } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';

export async function rescheduleBooking(formData: FormData) {
  await requireUser();
  const supabase = await createClient();
  const { error } = await supabase.rpc('reschedule_booking', {
    p_booking_id: String(formData.get('bookingId')),
    p_starts_at: new Date(String(formData.get('startsAt'))).toISOString(),
  });
  if (error) throw new Error('We could not move that booking');
  revalidatePath('/account');
}

export async function cancelBooking(formData: FormData) {
  await requireUser();
  const supabase = await createClient();
  const { error } = await supabase.rpc('cancel_booking', {
    p_booking_id: String(formData.get('bookingId')),
  });
  if (error) throw new Error('We could not cancel that booking');
  revalidatePath('/account');
}
