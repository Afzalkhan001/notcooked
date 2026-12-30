'use server';

import { revalidatePath } from 'next/cache';
import { requireUser } from '@/lib/auth';
import { normalizePhone } from '@/lib/sms';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

export async function updateService(formData: FormData) {
  await requireUser();
  const supabase = await createClient();
  await supabase
    .from('services')
    .update({
      name: String(formData.get('name')),
      price_cents: Math.round(Number(formData.get('price')) * 100),
    })
    .eq('id', String(formData.get('serviceId')));
  revalidatePath('/dashboard');
}

export async function addWalkIn(formData: FormData) {
  await requireUser();
  const supabase = await createClient();
  const { error } = await supabase.from('bookings').insert({
    salon_id: String(formData.get('salonId')),
    service_id: String(formData.get('serviceId')),
    guest_name: String(formData.get('guestName')),
    guest_phone: normalizePhone(String(formData.get('guestPhone'))),
    starts_at: new Date(String(formData.get('startsAt'))).toISOString(),
    status: 'confirmed',
  });
  if (error) throw new Error('Could not add the walk-in');
  revalidatePath('/dashboard');
}

export async function markNoShow(formData: FormData) {
  const admin = createAdminClient();
  const { data: booking } = await admin
    .from('bookings')
    .update({ status: 'no_show' })
    .eq('id', String(formData.get('bookingId')))
    .select('customer_id')
    .single();

  if (booking?.customer_id) {
    await admin.rpc('increment_no_shows', { p_user_id: booking.customer_id });
  }
  revalidatePath('/dashboard');
}

export async function addClosure(formData: FormData) {
  const user = await requireUser();
  const supabase = await createClient();
  const { data: salon } = await supabase.from('salons').select('id').eq('owner_id', user.id).single();
  if (!salon) throw new Error('No salon found');

  await supabase.from('salon_closures').insert({
    salon_id: salon.id,
    closed_on: String(formData.get('closedOn')),
  });
  revalidatePath('/dashboard');
}
